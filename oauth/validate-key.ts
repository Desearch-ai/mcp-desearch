import { createHash } from "node:crypto";
import { hasNoStoreCacheControl, parseRetentionPolicy } from "../retention-policy.js";

export interface KeyCheckOk {
    ok: true;
}

export interface KeyCheckFail {
    ok: false;
    reason: "rejected" | "unavailable";
    message: string;
}

export type KeyCheck = KeyCheckOk | KeyCheckFail;

const REJECTED: KeyCheckFail = {
    ok: false,
    reason: "rejected",
    message: "That API key was rejected. Use an account-wide key from the Desearch console.",
};
const ZERO_RETENTION_REJECTED: KeyCheckFail = {
    ok: false,
    reason: "rejected",
    message: "Zero-retention API keys cannot be used with OAuth sign-in. Pass your key directly in the Authorization: Bearer <key> header.",
};
const UNAVAILABLE: KeyCheckFail = {
    ok: false,
    reason: "unavailable",
    message: "Could not verify the API key. Try again in a moment.",
};

const SCOPE_CACHE_TTL_MS = 30_000;
const MAX_CACHED_SCOPES = 4096;
const accountWideScopes = new Map<string, number>();
const activeChecks = new Map<string, Promise<KeyCheck>>();
const digest = (key: string): string => createHash("sha256").update(key).digest("hex");

export function invalidateKeyScope(apiKey: string): void {
    const key = digest(apiKey.trim());
    accountWideScopes.delete(key);
    activeChecks.delete(key);
}

let checkerOverride: ((apiKey: string) => Promise<KeyCheck>) | null = null;

export function setApiKeyCheckerForTests(checker: ((apiKey: string) => Promise<KeyCheck>) | null): void {
    if (process.env.NODE_ENV === "production") {
        throw new Error("API key check overrides are disabled");
    }
    checkerOverride = checker;
}

/**
 * Pasted-key setup creates a durable OAuth or HubSpot credential. Require a
 * verified account-wide decision from the Public API, and refuse zero-retention
 * keys so they are never persisted in OAuth storage.
 */
export async function validateDesearchApiKey(
    apiKey: string,
    fetchImpl: typeof fetch = fetch
): Promise<KeyCheck> {
    const trimmed = apiKey.trim();
    if (!trimmed || /\s/.test(trimmed) || trimmed.length > 200) {
        return REJECTED;
    }

    const base = (process.env.DESEARCH_API_BASE?.trim() || "https://api.desearch.ai").replace(/\/+$/, "");
    const proof = process.env.KEY_SCOPE_MCP_TOKEN;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
        const response = await fetchImpl(`${base}/desearch/auth/key-scope`, {
            method: "GET",
            headers: {
                Authorization: trimmed,
                Accept: "application/json",
                ...(proof ? { "X-Key-Scope-MCP-Token": proof } : {}),
            },
            cache: "no-store",
            redirect: "error",
            signal: controller.signal,
        });
        if (response.status === 404 && process.env.RETENTION_AUTHORITY_REQUIRED !== "1") {
            await response.body?.cancel().catch(() => undefined);
            // Use the pre-authority validation contract. A 404 alone never verifies a key.
            const legacy = await fetchImpl(`${base}/twitter/trends?woeid=1&count=1`, {
                method: "GET",
                headers: { Authorization: trimmed, Accept: "application/json" },
                cache: "no-store",
                redirect: "error",
                signal: controller.signal,
            });
            await legacy.body?.cancel().catch(() => undefined);
            if (legacy.status === 401 || legacy.status === 403) return REJECTED;
            return legacy.status === 422 ? { ok: true } : UNAVAILABLE;
        }
        if (response.status !== 200) {
            await response.body?.cancel().catch(() => undefined);
            if (response.status === 401 || response.status === 403) return REJECTED;
            console.warn(`Desearch API key check returned unexpected HTTP ${response.status}`);
            return UNAVAILABLE;
        }
        const identity: { key_scope?: unknown } | null = await response.json();
        if (identity?.key_scope === "isolated") return REJECTED;
        if (identity?.key_scope !== "account_wide") return UNAVAILABLE;

        const policyResponse = await fetchImpl(`${base}/desearch/auth/retention-policy`, {
            method: "GET",
            headers: {
                Authorization: trimmed,
                Accept: "application/json",
                "Cache-Control": "no-store",
            },
            cache: "no-store",
            redirect: "error",
            signal: controller.signal,
        });
        if (policyResponse.status === 404 && process.env.RETENTION_AUTHORITY_REQUIRED !== "1") {
            await policyResponse.body?.cancel().catch(() => undefined);
            return { ok: true };
        }
        if (policyResponse.status !== 200) {
            await policyResponse.body?.cancel().catch(() => undefined);
            if (policyResponse.status === 401 || policyResponse.status === 403) return REJECTED;
            console.warn(`Desearch retention policy check returned unexpected HTTP ${policyResponse.status}`);
            return UNAVAILABLE;
        }
        if (!hasNoStoreCacheControl(policyResponse.headers)) {
            await policyResponse.body?.cancel().catch(() => undefined);
            return UNAVAILABLE;
        }
        const policy = parseRetentionPolicy(await policyResponse.json());
        if (policy.kind === "zero-retention") return ZERO_RETENTION_REJECTED;
        return policy.kind === "standard" ? { ok: true } : UNAVAILABLE;
    } catch {
        return UNAVAILABLE;
    } finally {
        clearTimeout(timer);
    }
}

export async function checkDesearchApiKey(apiKey: string): Promise<KeyCheck> {
    if (checkerOverride) {
        return checkerOverride(apiKey);
    }
    const key = digest(apiKey.trim());
    const now = Date.now();
    const expires = accountWideScopes.get(key);
    if (expires !== undefined && expires > now) return { ok: true };
    accountWideScopes.delete(key);
    const active = activeChecks.get(key);
    if (active) return active;

    const check = validateDesearchApiKey(apiKey).then(result => {
        // A 401 on a parallel request may already have invalidated this lookup.
        if (activeChecks.get(key) === check && result.ok && now + SCOPE_CACHE_TTL_MS > Date.now()) {
            if (accountWideScopes.size >= MAX_CACHED_SCOPES) {
                const currentTime = Date.now();
                for (const [cachedKey, expiresAt] of accountWideScopes) {
                    if (expiresAt <= currentTime) accountWideScopes.delete(cachedKey);
                }
            }
            if (accountWideScopes.size >= MAX_CACHED_SCOPES) {
                const oldest = accountWideScopes.keys().next().value;
                if (oldest !== undefined) accountWideScopes.delete(oldest);
            }
            accountWideScopes.set(key, now + SCOPE_CACHE_TTL_MS);
        }
        return result;
    }).finally(() => {
        if (activeChecks.get(key) === check) activeChecks.delete(key);
    });
    activeChecks.set(key, check);
    return check;
}
