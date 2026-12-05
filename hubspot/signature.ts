import { createHmac, timingSafeEqual } from "node:crypto";

/** HubSpot rejects (and so do we) a v3 signature whose timestamp is more than 5 minutes off. */
export const MAX_SIGNATURE_AGE_MS = 5 * 60 * 1000;

const QUERY_DECODE: Record<string, string> = {
    "%3A": ":",
    "%2F": "/",
    "%3F": "?",
    "%40": "@",
    "%21": "!",
    "%24": "$",
    "%27": "'",
    "%28": "(",
    "%29": ")",
    "%2A": "*",
    "%2C": ",",
    "%3B": ";",
};

/**
 * The URI as HubSpot hashes it: fragment dropped, and in the query string only
 * the characters HubSpot lists are decoded (case-insensitive percent codes).
 */
export function canonicalSignatureUri(uri: string): string {
    const withoutFragment = uri.split("#")[0];
    const queryPos = withoutFragment.indexOf("?");
    if (queryPos === -1) {
        return withoutFragment;
    }
    const head = withoutFragment.slice(0, queryPos + 1);
    const query = withoutFragment
        .slice(queryPos + 1)
        .replace(/%3A|%2F|%3F|%40|%21|%24|%27|%28|%29|%2A|%2C|%3B/gi, (match) => QUERY_DECODE[match.toUpperCase()]);
    return head + query;
}

export function signV3(secret: string, method: string, uri: string, body: string, timestamp: string): string {
    return createHmac("sha256", secret)
        .update(`${method.toUpperCase()}${canonicalSignatureUri(uri)}${body}${timestamp}`, "utf8")
        .digest("base64");
}

function sameString(left: string, right: string): boolean {
    const a = Buffer.from(left);
    const b = Buffer.from(right);
    return a.length === b.length && timingSafeEqual(a, b);
}

export type SignatureCheck =
    | { ok: true }
    | { ok: false; reason: "missing" | "stale" | "mismatch" };

/**
 * Validate `X-HubSpot-Signature-v3`. `uris` are the URLs this request may have
 * been signed for (the public URL and the URL as the runtime received it); one
 * must match. Both are our own URLs, so accepting either does not widen trust:
 * a valid signature still needs the client secret.
 */
export function verifyV3(input: {
    secret: string;
    method: string;
    uris: string[];
    body: string;
    signature: string | null;
    timestamp: string | null;
    now?: number;
}): SignatureCheck {
    const { secret, signature, timestamp } = input;
    if (!secret || !signature || !timestamp || !/^\d{10,16}$/.test(timestamp)) {
        return { ok: false, reason: "missing" };
    }
    const now = input.now ?? Date.now();
    if (Math.abs(now - Number(timestamp)) > MAX_SIGNATURE_AGE_MS) {
        return { ok: false, reason: "stale" };
    }
    for (const uri of new Set(input.uris)) {
        if (sameString(signV3(secret, input.method, uri, input.body, timestamp), signature)) {
            return { ok: true };
        }
    }
    return { ok: false, reason: "mismatch" };
}
