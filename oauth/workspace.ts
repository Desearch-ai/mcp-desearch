/**
 * Google Workspace add-on sign-in (contract v0.3, T-2987 / T-2988).
 *
 *   1. The add-on signs the person in with Google once (scopes
 *      script.external_request, openid and userinfo.email; without
 *      userinfo.email the id token carries no email claims and is refused)
 *      and, on its own server side, sends ScriptApp.getIdentityToken() to
 *      POST /token as an RFC 8693 token exchange.
 *   2. This server is the only place that verifies that Google id token:
 *      signature (Google JWKS), issuer, expiry, age, the exact configured
 *      audience (never derived from a Marketplace ID), azp, email_verified.
 *      Each id token is accepted once.
 *   3. It asks the Desearch console, server to server with
 *      WORKSPACE_BIND_SECRET, to bind the Google account to a Desearch account
 *      and company and make a connection-only key for one new token family.
 *      The console decides the account and company; this server never does.
 *   4. The key is sealed into that family's tokens and never leaves the server.
 *
 * Revoking any token of a Workspace family revokes the family (as for every
 * client) and then asks the console to retire that family's key. When the
 * console cannot confirm it, /revoke answers 503 revocation_incomplete and a
 * later /revoke with the same token retries.
 *
 * Off unless WORKSPACE_CLIENT_ID, WORKSPACE_ID_TOKEN_AUDIENCE,
 * WORKSPACE_BIND_URL and WORKSPACE_BIND_SECRET are all set. The generic
 * /authorize consent, PKCE and refresh flows do not change.
 *
 * Logs carry only an outcome and an error code: never the id token, a
 * Google sub, an email, a token or a key.
 */
import { createPublicKey, verify as verifySignature, type KeyObject } from "node:crypto";
import { isProductionHost } from "./errors.js";

export const TOKEN_EXCHANGE_GRANT = "urn:ietf:params:oauth:grant-type:token-exchange";
export const ID_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:id_token";

const GOOGLE_ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const MIN_SECRET_CHARS = 32;
const CLOCK_SKEW_SEC = 60;
const MAX_ID_TOKEN_AGE_SEC = 600;
const MAX_ID_TOKEN_CHARS = 8192;
const CONSOLE_TIMEOUT_MS = 8000;
const JWKS_TIMEOUT_MS = 5000;
const JWKS_MIN_REFETCH_MS = 60_000;
const JWKS_DEFAULT_TTL_MS = 60 * 60 * 1000;
const JWKS_MAX_TTL_MS = 24 * 60 * 60 * 1000;
const GOOGLE_SUB_RE = /^[0-9]{1,64}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const API_KEY_RE = /^[A-Za-z0-9_\-.]{20,200}$/;

export interface WorkspaceConfig {
    clientId: string;
    audience: string;
    bindUrl: string;
    secret: string;
    jwksUrl: string;
}

function isLoopback(hostname: string): boolean {
    const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

function serverUrl(raw: string | undefined): string | null {
    const value = raw?.trim();
    if (!value) {
        return null;
    }
    try {
        const url = new URL(value);
        if (url.protocol === "https:" || (url.protocol === "http:" && isLoopback(url.hostname))) {
            return url.toString();
        }
    } catch {
        // fall through
    }
    return null;
}

/**
 * The JWKS address is Google's. Isolated local QA may point it at a loopback
 * fixture, and only off a hosted runtime: a hosted server always uses Google.
 */
function jwksUrl(): string {
    const override = process.env.WORKSPACE_GOOGLE_JWKS_URL?.trim();
    if (!override || isProductionHost()) {
        return GOOGLE_JWKS_URL;
    }
    try {
        const url = new URL(override);
        if ((url.protocol === "http:" || url.protocol === "https:") && isLoopback(url.hostname)) {
            return url.toString();
        }
    } catch {
        // fall through
    }
    console.error("WORKSPACE_GOOGLE_JWKS_URL must be a loopback URL. Using Google's.");
    return GOOGLE_JWKS_URL;
}

export function workspaceConfig(): WorkspaceConfig | null {
    const clientId = process.env.WORKSPACE_CLIENT_ID?.trim() ?? "";
    const audience = process.env.WORKSPACE_ID_TOKEN_AUDIENCE?.trim() ?? "";
    const secret = process.env.WORKSPACE_BIND_SECRET?.trim() ?? "";
    const rawBindUrl = process.env.WORKSPACE_BIND_URL;
    if (!clientId && !audience && !secret && !rawBindUrl) {
        return null;
    }
    if (!clientId || !audience) {
        console.error("WORKSPACE_CLIENT_ID and WORKSPACE_ID_TOKEN_AUDIENCE are both required. Workspace sign-in is off.");
        return null;
    }
    if (secret.length < MIN_SECRET_CHARS) {
        console.error(`WORKSPACE_BIND_SECRET must be at least ${MIN_SECRET_CHARS} characters. Workspace sign-in is off.`);
        return null;
    }
    if (secret === process.env.DESEARCH_CONNECT_SECRET?.trim()) {
        console.error("WORKSPACE_BIND_SECRET must differ from DESEARCH_CONNECT_SECRET. Workspace sign-in is off.");
        return null;
    }
    const bindUrl = serverUrl(rawBindUrl);
    if (!bindUrl) {
        console.error("WORKSPACE_BIND_URL must be an https URL. Workspace sign-in is off.");
        return null;
    }
    return { clientId, audience, bindUrl, secret, jwksUrl: jwksUrl() };
}

// ---------------------------------------------------------------- Google id token

interface JwksCache {
    url: string;
    keys: Map<string, KeyObject>;
    expiresAt: number;
    fetchedAt: number;
}

let jwksCache: JwksCache | null = null;

function maxAgeMs(cacheControl: string | null): number {
    const match = /max-age=(\d+)/i.exec(cacheControl ?? "");
    if (!match) {
        return JWKS_DEFAULT_TTL_MS;
    }
    return Math.min(Number(match[1]) * 1000, JWKS_MAX_TTL_MS);
}

async function fetchJwks(url: string): Promise<JwksCache | null> {
    try {
        const response = await fetch(url, {
            redirect: "error",
            signal: AbortSignal.timeout(JWKS_TIMEOUT_MS),
        });
        if (!response.ok) {
            return null;
        }
        const body = (await response.json()) as { keys?: unknown };
        const keys = new Map<string, KeyObject>();
        for (const entry of Array.isArray(body.keys) ? body.keys : []) {
            const jwk = entry as Record<string, unknown>;
            if (jwk.kty !== "RSA" || typeof jwk.kid !== "string" || (jwk.alg !== undefined && jwk.alg !== "RS256")) {
                continue;
            }
            if (jwk.use !== undefined && jwk.use !== "sig") {
                continue;
            }
            try {
                keys.set(
                    jwk.kid,
                    createPublicKey({ key: { kty: "RSA", n: jwk.n as string, e: jwk.e as string }, format: "jwk" })
                );
            } catch {
                // skip a malformed key
            }
        }
        const now = Date.now();
        return { url, keys, fetchedAt: now, expiresAt: now + maxAgeMs(response.headers.get("cache-control")) };
    } catch {
        return null;
    }
}

async function signingKey(url: string, kid: string): Promise<KeyObject | null | "unavailable"> {
    const now = Date.now();
    const cached = jwksCache && jwksCache.url === url ? jwksCache : null;
    if (cached && cached.expiresAt > now && cached.keys.has(kid)) {
        return cached.keys.get(kid) ?? null;
    }
    // Unknown kid: refetch (Google rotates keys), at most once a minute so a
    // flood of made-up kids cannot turn into a flood of JWKS requests.
    if (cached && cached.expiresAt > now && now - cached.fetchedAt < JWKS_MIN_REFETCH_MS) {
        return null;
    }
    const fresh = await fetchJwks(url);
    if (!fresh) {
        if (cached && cached.keys.has(kid)) {
            return cached.keys.get(kid) ?? null;
        }
        return "unavailable";
    }
    jwksCache = fresh;
    return fresh.keys.get(kid) ?? null;
}

export interface GoogleIdentity {
    sub: string;
    email: string;
    hd: string | null;
    exp: number;
}

export type IdTokenResult =
    | { ok: true; identity: GoogleIdentity }
    | { ok: false; reason: string; unavailable?: boolean };

function decodePart(part: string): Record<string, unknown> | null {
    try {
        const value = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
        return value && typeof value === "object" && !Array.isArray(value) ? value : null;
    } catch {
        return null;
    }
}

export async function verifyGoogleIdToken(
    token: string,
    config: Pick<WorkspaceConfig, "audience" | "jwksUrl">,
    nowMs = Date.now()
): Promise<IdTokenResult> {
    if (!token || token.length > MAX_ID_TOKEN_CHARS) {
        return { ok: false, reason: "malformed" };
    }
    const parts = token.split(".");
    if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) {
        return { ok: false, reason: "malformed" };
    }
    const header = decodePart(parts[0]);
    const claims = decodePart(parts[1]);
    if (!header || !claims) {
        return { ok: false, reason: "malformed" };
    }
    if (header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid) {
        return { ok: false, reason: "alg" };
    }
    const key = await signingKey(config.jwksUrl, header.kid);
    if (key === "unavailable") {
        return { ok: false, reason: "jwks_unavailable", unavailable: true };
    }
    if (!key) {
        return { ok: false, reason: "signature" };
    }
    const signed = Buffer.from(`${parts[0]}.${parts[1]}`);
    const signature = Buffer.from(parts[2], "base64url");
    if (!verifySignature("RSA-SHA256", signed, key, signature)) {
        return { ok: false, reason: "signature" };
    }
    if (typeof claims.iss !== "string" || !GOOGLE_ISSUERS.has(claims.iss)) {
        return { ok: false, reason: "issuer" };
    }
    // Exactly the configured audience. A list, even one holding it, is refused.
    if (typeof claims.aud !== "string" || claims.aud !== config.audience) {
        return { ok: false, reason: "audience" };
    }
    if (claims.azp !== undefined && claims.azp !== claims.aud) {
        return { ok: false, reason: "azp" };
    }
    const now = Math.floor(nowMs / 1000);
    if (typeof claims.exp !== "number" || claims.exp + CLOCK_SKEW_SEC <= now) {
        return { ok: false, reason: "expired" };
    }
    if (typeof claims.iat !== "number" || claims.iat > now + CLOCK_SKEW_SEC || claims.iat < now - MAX_ID_TOKEN_AGE_SEC) {
        return { ok: false, reason: "iat" };
    }
    if (typeof claims.sub !== "string" || !GOOGLE_SUB_RE.test(claims.sub)) {
        return { ok: false, reason: "sub" };
    }
    if (claims.email_verified !== true || typeof claims.email !== "string" || !claims.email.includes("@")) {
        return { ok: false, reason: "email" };
    }
    return {
        ok: true,
        identity: {
            sub: claims.sub,
            email: claims.email,
            hd: typeof claims.hd === "string" && claims.hd ? claims.hd : null,
            exp: claims.exp,
        },
    };
}

// ---------------------------------------------------------------- Console calls

export type BindResult =
    | { kind: "bound"; keyId: string; apiKey: string | null }
    | { kind: "denied"; code: "no_authority" | "account_mismatch" | "ambiguous_company" }
    | { kind: "unavailable"; code: string };

const DENIAL_CODES = new Set(["no_authority", "account_mismatch", "ambiguous_company"]);

async function postConsole(
    config: Pick<WorkspaceConfig, "bindUrl" | "secret">,
    body: Record<string, unknown>
): Promise<{ status: number; json: Record<string, unknown> } | null> {
    try {
        const response = await fetch(config.bindUrl, {
            method: "POST",
            redirect: "error",
            signal: AbortSignal.timeout(CONSOLE_TIMEOUT_MS),
            headers: {
                Authorization: `Bearer ${config.secret}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({ v: 1, ...body }),
        });
        const text = await response.text();
        let json: Record<string, unknown> = {};
        try {
            const parsed = JSON.parse(text.slice(0, 16_000));
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                json = parsed;
            }
        } catch {
            // a non-JSON answer counts as no answer below
        }
        return { status: response.status, json };
    } catch {
        return null;
    }
}

export async function bindWorkspace(
    config: WorkspaceConfig,
    identity: GoogleIdentity,
    familyId: string
): Promise<BindResult> {
    const answer = await postConsole(config, {
        action: "bind",
        google_sub: identity.sub,
        email: identity.email,
        email_verified: true,
        hd: identity.hd,
        client_id: config.clientId,
        family_id: familyId,
    });
    if (!answer) {
        return { kind: "unavailable", code: "network" };
    }
    const { status, json } = answer;
    if (status === 200 && json.v === 1 && json.status === "bound" && typeof json.key_id === "string" && UUID_RE.test(json.key_id)) {
        if (json.api_key === null && json.replay === true) {
            return { kind: "bound", keyId: json.key_id, apiKey: null };
        }
        if (typeof json.api_key === "string" && API_KEY_RE.test(json.api_key)) {
            return { kind: "bound", keyId: json.key_id, apiKey: json.api_key };
        }
        return { kind: "unavailable", code: "bad_answer" };
    }
    if ((status === 403 || status === 409) && typeof json.error === "string" && DENIAL_CODES.has(json.error)) {
        return { kind: "denied", code: json.error as "no_authority" | "account_mismatch" | "ambiguous_company" };
    }
    return { kind: "unavailable", code: typeof json.error === "string" ? json.error.slice(0, 40) : `http_${status}` };
}

/** True only when the console confirms the key is gone (retired now or already). */
export async function retireWorkspaceKey(
    config: Pick<WorkspaceConfig, "bindUrl" | "secret">,
    familyId: string,
    keyId: string
): Promise<boolean> {
    const answer = await postConsole(config, { action: "retire", family_id: familyId, key_id: keyId });
    if (!answer || answer.status !== 200 || answer.json.v !== 1) {
        return false;
    }
    return answer.json.retired === true || (answer.json.retired === false && answer.json.reason === "already_gone");
}

export function logWorkspace(event: string, outcome: string): void {
    // Outcome codes only. Never a token, sub, email or key.
    console.error(`workspace-${event} ${outcome}`);
}
