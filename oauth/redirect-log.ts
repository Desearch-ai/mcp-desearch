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
export type RedirectRejectReason = "not_allowed" | "not_registered";

function stripControl(value: string): string {
    return value.replace(/[\u0000-\u001f\u007f]/g, "");
}

/** Origin and path of a redirect URI, without query, fragment or user info. */
export function redirectForLog(value: unknown): string {
    if (typeof value !== "string") {
        return "<not a string>";
    }
    try {
        const url = new URL(value);
        if (url.protocol === "http:" || url.protocol === "https:") {
            return stripControl(`${url.origin}${url.pathname}`).slice(0, MAX_URI_CHARS);
        }
        return stripControl(`${url.protocol}${url.pathname}`).split(/[?#]/)[0].slice(0, MAX_URI_CHARS);
    } catch {
        const head = value.split(/[?#]/)[0].replace(/^([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^/]*@/, "$1");
        return stripControl(head).slice(0, MAX_URI_CHARS) || "<unparsable>";
    }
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
        rejected: rejected.slice(0, MAX_ENTRIES).map(redirectForLog),
    };
}

export function logRejectedRedirects(
    stage: RedirectRejectStage,
    reason: RedirectRejectReason,
    rejected: unknown[]
): void {
    console.warn(JSON.stringify(rejectedRedirectLog(stage, reason, rejected)));
}
