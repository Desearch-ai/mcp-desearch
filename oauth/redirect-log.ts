/**
 * One structured log line each time a callback URL is rejected at /register
 * (dynamic client registration) or /authorize. It shows the exact callback a
 * new directory sends, so it can be allowed without a preview deployment.
 * Only the origin and path are logged: never a query, fragment, user info,
 * state, client id, key or any other request field.
 */

const MAX_URI_CHARS = 200;
const MAX_ENTRIES = 10;

export type RedirectRejectStage = "register" | "authorize";
export type RedirectRejectReason =
    | "not_allowed"
    | "not_registered"
    | "missing"
    | "too_many";

/** Fixed markers for values that cannot be shown as an HTTP(S) origin and path. */
export const LOG_MARKERS = {
    none: "<none>",
    notString: "<not a string>",
    unparsable: "<unparsable>",
    unsupportedScheme: "<unsupported scheme>",
} as const;

function stripControl(value: string): string {
    return value.replace(/[\u0000-\u001f\u007f]/g, "");
}

/**
 * Origin and path of an HTTP(S) redirect URI, without query, fragment or user
 * info. Anything else (not a string, not a URL, another scheme) becomes a fixed
 * marker: raw caller text is never logged.
 */
export function redirectForLog(value: unknown): string {
    if (typeof value !== "string") {
        return LOG_MARKERS.notString;
    }
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return LOG_MARKERS.unparsable;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
        return LOG_MARKERS.unsupportedScheme;
    }
    return stripControl(`${url.origin}${url.pathname}`).slice(0, MAX_URI_CHARS);
}

export interface RejectedRedirectLog {
    event: "oauth_redirect_rejected";
    stage: RedirectRejectStage;
    reason: RedirectRejectReason;
    rejected: string[];
}

export function rejectedRedirectLog(
    stage: RedirectRejectStage,
    reason: RedirectRejectReason,
    rejected: unknown[]
): RejectedRedirectLog {
    return {
        event: "oauth_redirect_rejected",
        stage,
        reason,
        rejected: rejected.length > 0 ? rejected.slice(0, MAX_ENTRIES).map(redirectForLog) : [LOG_MARKERS.none],
    };
}

export function logRejectedRedirects(
    stage: RedirectRejectStage,
    reason: RedirectRejectReason,
    rejected: unknown[]
): void {
    console.warn(JSON.stringify(rejectedRedirectLog(stage, reason, rejected)));
}
