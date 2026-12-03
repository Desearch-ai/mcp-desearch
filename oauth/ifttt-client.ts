import { createHash, timingSafeEqual } from "node:crypto";
import { positiveInt } from "./crypto.js";
import type { ClientRecord } from "./store.js";

/**
 * The one pre-registered confidential OAuth client for IFTTT.
 *
 * IFTTT connects each user with a static client ID and secret, sends no PKCE
 * and no `resource`, and calls back to `https://ifttt.com/channels/<slug>/authorize`.
 * The client exists only when IFTTT_CLIENT_ID, IFTTT_CLIENT_SECRET and
 * IFTTT_SERVICE_SLUG are all set. Its callback is never added to the shared
 * redirect allow-list, so a dynamically registered client cannot use it.
 */

const SLUG_PATTERN = /^[a-z0-9_]{1,64}$/;
const CLIENT_ID_PATTERN = /^[A-Za-z0-9._~-]{8,128}$/;

export interface IftttClientConfig {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
}

export function iftttClientConfig(): IftttClientConfig | null {
    const clientId = process.env.IFTTT_CLIENT_ID?.trim() ?? "";
    const clientSecret = process.env.IFTTT_CLIENT_SECRET?.trim() ?? "";
    const slug = process.env.IFTTT_SERVICE_SLUG?.trim() ?? "";
    if (!clientId || !clientSecret || !slug) {
        return null;
    }
    if (!CLIENT_ID_PATTERN.test(clientId) || !SLUG_PATTERN.test(slug) || clientSecret.length < 16) {
        console.error("IFTTT OAuth client is disabled: IFTTT_CLIENT_ID, IFTTT_CLIENT_SECRET or IFTTT_SERVICE_SLUG is malformed.");
        return null;
    }
    return {
        clientId,
        clientSecret,
        redirectUri: `https://ifttt.com/channels/${slug}/authorize`,
    };
}

export function isIftttClientId(clientId: string): boolean {
    const config = iftttClientConfig();
    return Boolean(config && clientId && config.clientId === clientId);
}

export function iftttClientRecord(clientId: string): ClientRecord | null {
    const config = iftttClientConfig();
    if (!config || config.clientId !== clientId) {
        return null;
    }
    return {
        clientId: config.clientId,
        clientName: "IFTTT",
        redirectUris: [config.redirectUri],
        tokenEndpointAuthMethod: "client_secret",
        createdAt: 0,
    };
}

/** Exact string match only: no loopback port relaxation, no normalisation. */
export function isIftttRedirect(clientId: string, redirectUri: string): boolean {
    const config = iftttClientConfig();
    return Boolean(config && config.clientId === clientId && config.redirectUri === redirectUri);
}

/** Constant-time comparison of two secrets of any length. */
export function secretsEqual(presented: string, expected: string): boolean {
    const left = createHash("sha256").update(presented, "utf8").digest();
    const right = createHash("sha256").update(expected, "utf8").digest();
    return timingSafeEqual(left, right) && presented.length === expected.length;
}

export interface PresentedClient {
    clientId: string;
    clientSecret: string | null;
}

/**
 * Read client credentials from `client_secret_post` form fields or an HTTP
 * Basic header (RFC 6749 2.3.1: form-urlencoded id and secret). Returns an
 * error string when both are sent and disagree, or the header is malformed.
 */
export function presentedClient(
    request: Request,
    form: URLSearchParams
): PresentedClient | { error: string; clientId: string } {
    const formId = form.get("client_id") ?? "";
    const formSecret = form.get("client_secret");
    const header = request.headers.get("authorization")?.trim() ?? "";
    if (!/^basic\s+/i.test(header)) {
        return { clientId: formId, clientSecret: formSecret };
    }
    let decoded: string;
    try {
        decoded = Buffer.from(header.replace(/^basic\s+/i, ""), "base64").toString("utf8");
    } catch {
        return { error: "The client authentication header could not be read.", clientId: formId };
    }
    const colon = decoded.indexOf(":");
    if (colon < 0) {
        return { error: "The client authentication header could not be read.", clientId: formId };
    }
    let basicId: string;
    let basicSecret: string;
    try {
        basicId = decodeURIComponent(decoded.slice(0, colon).replace(/\+/g, " "));
        basicSecret = decodeURIComponent(decoded.slice(colon + 1).replace(/\+/g, " "));
    } catch {
        return { error: "The client authentication header could not be read.", clientId: formId };
    }
    if (formSecret !== null) {
        return { error: "Use one client authentication method, not two.", clientId: basicId };
    }
    if (formId && formId !== basicId) {
        return { error: "client_id does not match the client authentication header.", clientId: basicId };
    }
    return { clientId: basicId, clientSecret: basicSecret };
}

/**
 * True when the presented credentials authenticate the IFTTT client.
 * Always runs the constant-time compare when the client is configured.
 */
export function iftttClientAuthenticated(presented: PresentedClient): boolean {
    const config = iftttClientConfig();
    if (!config) {
        return false;
    }
    const secretOk = secretsEqual(presented.clientSecret ?? "", config.clientSecret);
    return presented.clientId === config.clientId && presented.clientSecret !== null && secretOk;
}

/**
 * IFTTT requires refresh tokens with no time-based expiry. Each refresh slides
 * this window forward, so a connection IFTTT keeps polling never lapses.
 */
export function iftttRefreshTtlSec(): number {
    return positiveInt(process.env.IFTTT_REFRESH_TTL_SEC, 60 * 60 * 24 * 365, 60 * 60 * 24, 60 * 60 * 24 * 365 * 5);
}
