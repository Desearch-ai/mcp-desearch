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
const UNAVAILABLE: KeyCheckFail = {
    ok: false,
    reason: "unavailable",
    message: "Could not verify the API key. Try again in a moment.",
};

let checkerOverride: ((apiKey: string) => Promise<KeyCheck>) | null = null;

export function setApiKeyCheckerForTests(checker: ((apiKey: string) => Promise<KeyCheck>) | null): void {
    if (process.env.NODE_ENV === "production") {
        throw new Error("API key check overrides are disabled");
    }
    checkerOverride = checker;
}

/**
 * Pasted-key setup creates a durable OAuth or HubSpot credential. Require a
 * fresh account-wide decision from the Public API's unbilled key authority.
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
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
        const response = await fetchImpl(`${base}/desearch/auth/key-scope`, {
            method: "GET",
            headers: {
                Authorization: trimmed,
                Accept: "application/json",
            },
            cache: "no-store",
            redirect: "error",
            signal: controller.signal,
        });
        if (response.status !== 200) {
            await response.arrayBuffer().catch(() => undefined);
            if (response.status === 401 || response.status === 403) return REJECTED;
            console.warn(`Desearch API key check returned unexpected HTTP ${response.status}`);
            return UNAVAILABLE;
        }
        const identity: { key_scope?: unknown } | null = await response.json();
        if (identity?.key_scope === "account_wide") return { ok: true };
        if (identity?.key_scope === "isolated") return REJECTED;
        return UNAVAILABLE;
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
    return validateDesearchApiKey(apiKey);
}
