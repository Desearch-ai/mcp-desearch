/**
 * Redirect URIs accepted at registration and at /authorize.
 * Hosted clients use fixed HTTPS callbacks. Native clients use a loopback
 * redirect whose port changes every session (RFC 8252), so the port is ignored
 * for localhost and 127.0.0.1. One desktop app, Cursor, uses its own URL scheme
 * (RFC 8252 section 7.1): that exact string only, see APP_SCHEME_REDIRECTS.
 */

const EXACT_REDIRECTS = new Set([
    "https://claude.ai/api/mcp/auth_callback",
    "https://claude.com/api/mcp/auth_callback",
    "https://chatgpt.com/connector_platform_oauth_redirect",
    "https://muse.ai/api/hatch/oauth/callback",
    "https://platform.muse.ai/oauth/credential-test/callback",
    "https://agent.meta.ai/api/hatch/oauth/callback",
    "https://www.perplexity.ai/rest/connections/oauth_callback",
    "https://enterprise.perplexity.ai/rest/connections/oauth_callback",
    "https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect",
    // Desearch Google Workspace add-on (OAuth2 for Apps Script). Exact script ID
    // only: a pattern over script.google.com would let any Apps Script project
    // register as a Desearch client.
    "https://script.google.com/macros/d/1q3nQZY0VanjPTREexH3qUWIKQd4Ghd7_yFb5ElZ8YXiWolagOSlk2j-1/usercallback",
    // VS Code (stable and Insiders; 1.149.0 checked) registers both hosted
    // callbacks together with two loopback ones in one /register call
    // (src/vs/base/common/oauth.ts, fetchDynamicRegistration). One refused URI
    // fails the whole registration, so both are needed. At /authorize it uses
    // the loopback, or https://vscode.dev/redirect, which forwards to the app.
    "https://vscode.dev/redirect",
    "https://insiders.vscode.dev/redirect",
]);

const CHATGPT_CALLBACK_ID = /^\/connector\/oauth\/[A-Za-z0-9._~-]{1,200}$/;

/**
 * MCPBundles "Connect Desearch" (DCR from api.mcpbundles.com). The suffix is one
 * id per MCPBundles server (Studio server 60432bc8 on 2026-11-30, the listing
 * bundle a different one on 2026-12-02), so one exact URI cannot cover it.
 * Strict: https, host exactly api.mcpbundles.com, no port, user info, query or
 * fragment, and only this one path shape. Nothing else on that host.
 */
const MCPBUNDLES_ORIGIN = "https://api.mcpbundles.com";
const MCPBUNDLES_CALLBACK_PATH = /^\/oauth\/callback\/desearch-[0-9a-f]{8}$/;
/**
 * The official Desearch listing bundle on MCPBundles uses its bundle slug as
 * the suffix (prod reject log 2026-12-03 09:12:17Z). Exact path only: no other
 * slug and no pattern.
 */
const MCPBUNDLES_LISTING_CALLBACK_PATH = "/oauth/callback/mcp-desearch-mcp-32e439677b";

function isMcpBundlesCallback(value: string, url: URL): boolean {
    return (
        url.origin === MCPBUNDLES_ORIGIN &&
        (MCPBUNDLES_CALLBACK_PATH.test(url.pathname) ||
            url.pathname === MCPBUNDLES_LISTING_CALLBACK_PATH) &&
        // The raw string must already be in canonical form: this rejects an
        // explicit :443, an empty "?" or "#", upper-case host letters and
        // dot segments or escapes that URL parsing would normalise away.
        value === `${MCPBUNDLES_ORIGIN}${url.pathname}`
    );
}

function isLoopbackHost(hostname: string): boolean {
    const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

/**
 * Desktop apps that take the sign-in back on their own URL scheme. Compared as
 * the exact raw string: no URL parsing or normalisation, no other path or host,
 * no query or fragment, nothing else on the scheme. The value is the CSP
 * form-action source the sign-in page needs: Chrome checks form-action on the
 * redirect after the API key form and matches a custom scheme only with a
 * scheme source.
 *
 * Cursor (3.31.15, cursor-mcp extension) registers its hosted and loopback
 * callbacks together with this one, and after invalid_redirect_uri registers
 * this one alone. PKCE S256 is required of every client (flow.ts), so a code
 * caught by another app that claims the scheme cannot be exchanged.
 */
const APP_SCHEME_REDIRECTS: ReadonlyMap<string, string> = new Map([
    ["cursor://anysphere.cursor-mcp/oauth/callback", "cursor:"],
]);

/** The form-action source for an allowed app-scheme callback, or undefined. */
export function appSchemeFormAction(value: string): string | undefined {
    return APP_SCHEME_REDIRECTS.get(value);
}

export function isAllowedRedirectUri(value: string): boolean {
    if (APP_SCHEME_REDIRECTS.has(value)) {
        return true;
    }
    // Antigravity App/CLI/IDE and Remote Agents respectively. Compare the raw
    // strings before URL parsing can normalize a port, path or empty query.
    // https://antigravity.google/docs/mcp/#redirect-uris-and-dynamic-client-registration
    if (value === "https://antigravity.google/oauth-callback" || value === "https://antigravity.google.com/oauth/callback") {
        return true;
    }
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return false;
    }
    if (url.username || url.password || url.hash) {
        return false;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
        return false;
    }

    const exact = `${url.origin}${url.pathname}`;
    if (EXACT_REDIRECTS.has(exact) && url.search === "") {
        return true;
    }

    if (
        url.protocol === "https:" &&
        url.hostname === "chatgpt.com" &&
        CHATGPT_CALLBACK_ID.test(url.pathname) &&
        url.search === ""
    ) {
        return true;
    }

    if (isMcpBundlesCallback(value, url)) {
        return true;
    }

    if (isLoopbackHost(url.hostname)) {
        return true;
    }

    return false;
}

/**
 * Loopback clients register one callback and then open another port.
 * The host and path must match. The port does not.
 */
export function redirectsMatch(registered: string, requested: string): boolean {
    if (registered === requested) {
        return true;
    }
    let left: URL;
    let right: URL;
    try {
        left = new URL(registered);
        right = new URL(requested);
    } catch {
        return false;
    }
    if (!isLoopbackHost(left.hostname) || !isLoopbackHost(right.hostname)) {
        return false;
    }
    return (
        left.protocol === right.protocol &&
        left.hostname.toLowerCase() === right.hostname.toLowerCase() &&
        left.pathname === right.pathname &&
        left.search === right.search
    );
}

export function isLoopbackRedirect(value: string): boolean {
    try {
        return isLoopbackHost(new URL(value).hostname);
    } catch {
        return false;
    }
}

/**
 * The code goes back to an app on the person's own computer: a loopback
 * callback or an allowed app-scheme one. Pages name the app, not a host.
 */
export function isLocalAppRedirect(value: string): boolean {
    return APP_SCHEME_REDIRECTS.has(value) || isLoopbackRedirect(value);
}

export function redirectHostname(value: string): string {
    try {
        return new URL(value).hostname;
    } catch {
        return "";
    }
}
