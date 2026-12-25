import {
    ACCESS_TOKEN_PREFIX,
    AUTH_CODE_PREFIX,
    CLIENT_ID_PREFIX,
    REFRESH_TOKEN_PREFIX,
    challengesMatch,
    randomToken,
    s256Challenge,
} from "./crypto.js";
import {
    canonicalResource,
    grantedScope,
    publicOrigin,
    resourcesMatch,
} from "./metadata.js";
import { authorizePage, messagePage, type AuthorizePageFields } from "./page.js";
import {
    authorizeKeyRateLimitConfig,
    registerRateLimitConfig,
    revokeRateLimitConfig,
    takeIpRateLimit,
} from "./rate-limit.js";
import { logRejectedRedirects } from "./redirect-log.js";
import { appSchemeFormAction, isAllowedRedirectUri, redirectsMatch } from "./redirects.js";
import {
    accessTtlSec,
    codeTtlSec,
    getOAuthStore,
    refreshTtlSec,
    type ClientRecord,
} from "./store.js";
import { checkDesearchApiKey } from "./validate-key.js";
import {
    ID_TOKEN_TYPE,
    TOKEN_EXCHANGE_GRANT,
    bindWorkspace,
    logWorkspace,
    retireWorkspaceKey,
    verifyGoogleIdToken,
    workspaceConfig,
    type WorkspaceConfig,
} from "./workspace.js";

const MAX_STATE_LENGTH = 4096;
const VERIFIER_PATTERN = /^[A-Za-z0-9\-._~]{43,128}$/;
const HTML_HEADERS = {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Referrer-Policy": "same-origin",
    "X-Frame-Options": "DENY",
};

const EXTRA_FORM_ACTION_ORIGINS: Readonly<Record<string, readonly string[]>> = {
    "https://chatgpt.com": ["https://platform.openai.com"],
    "https://api.mcpbundles.com": ["https://www.mcpbundles.com"],
    // VS Code's redirect pages answer with a 302 to the editor's own scheme.
    // Chrome matches a custom scheme only with a scheme source: an exact
    // "vscode://host" source is not enough.
    "https://vscode.dev": ["vscode:", "vscode-insiders:"],
    "https://insiders.vscode.dev": ["vscode:", "vscode-insiders:"],
};

/**
 * Chrome checks form-action on every redirect after a form POST, so allow the
 * validated callback origin plus known extra hops: ChatGPT's to the OpenAI platform
 * portal, MCPBundles' callback on to its Studio, and VS Code's redirect page on
 * to the editor.
 */
function contentSecurityPolicy(redirectUri?: string, extraFormActions: readonly string[] = []): string {
    const targets = ["'self'", ...extraFormActions];
    if (redirectUri && isAllowedRedirectUri(redirectUri)) {
        const appScheme = appSchemeFormAction(redirectUri);
        if (appScheme) {
            // A desktop app's own scheme: its origin is "null", so allow the scheme.
            targets.push(appScheme);
        } else {
            try {
                const origin = new URL(redirectUri).origin;
                if (/^https?:\/\/[A-Za-z0-9.\[\]:-]+$/.test(origin)) {
                    targets.push(origin);
                    targets.push(...(EXTRA_FORM_ACTION_ORIGINS[origin] ?? []));
                }
            } catch {
                // The redirect was already rejected before a page is rendered.
            }
        }
    }
    return `default-src 'none'; style-src 'unsafe-inline'; form-action ${targets.join(" ")}; base-uri 'none'; frame-ancestors 'none'`;
}

export function htmlResponse(
    status: number,
    html: string,
    redirectUri?: string,
    extraFormActions: readonly string[] = []
): Response {
    return new Response(html, {
        status,
        headers: {
            ...HTML_HEADERS,
            "Content-Security-Policy": contentSecurityPolicy(redirectUri, extraFormActions),
        },
    });
}

/**
 * Sign-in on the Desearch console instead of a pasted API key (see connect.ts).
 * Passed in by the router so this module does not depend on it.
 */
export interface DesearchSignIn {
    /** The console's origin. The authorize form may redirect there after its POST. */
    consoleOrigin: string;
    start(request: Request, fields: AuthorizePageFields): Promise<Response>;
}

export function oauthError(status: number, error: string, description: string): Response {
    return new Response(JSON.stringify({ error, error_description: description }), {
        status,
        headers: {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
        },
    });
}

function withRetryAfter(response: Response, retryAfterSec: number): Response {
    const headers = new Headers(response.headers);
    headers.set("Retry-After", String(retryAfterSec));
    return new Response(response.body, { status: response.status, headers });
}

function tooManyJson(retryAfterSec: number, description: string): Response {
    return withRetryAfter(
        oauthError(429, "temporarily_unavailable", description),
        retryAfterSec
    );
}

export function redirectBack(redirectUri: string, issuer: string, params: Record<string, string>): Response {
    const url = new URL(redirectUri);
    for (const [key, value] of Object.entries(params)) {
        if (value) {
            url.searchParams.set(key, value);
        }
    }
    url.searchParams.set("iss", issuer);
    return new Response(null, {
        status: 302,
        headers: {
            Location: url.toString(),
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
        },
    });
}

async function readJsonBody(request: Request): Promise<unknown> {
    const text = await request.text();
    if (text.length > 32_000) {
        throw new Error("body too large");
    }
    return JSON.parse(text);
}

async function readFormBody(request: Request): Promise<URLSearchParams> {
    const text = await request.text();
    if (text.length > 32_000) {
        throw new Error("body too large");
    }
    return new URLSearchParams(text);
}

function clientName(value: unknown): string {
    if (typeof value !== "string") {
        return "MCP client";
    }
    const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 80);
    return cleaned || "MCP client";
}

export async function registerClient(request: Request): Promise<Response> {
    const registerLimit = registerRateLimitConfig();
    const registration = await takeIpRateLimit(
        request,
        "register",
        registerLimit.limit,
        registerLimit.windowSec
    );
    if (!registration.allowed) {
        return tooManyJson(
            registration.retryAfterSec,
            "Too many registration attempts from this address. Try again later."
        );
    }
    const contentType = request.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().includes("application/json")) {
        return oauthError(400, "invalid_client_metadata", "Dynamic client registration requires application/json.");
    }
    let body: unknown;
    try {
        body = await readJsonBody(request);
    } catch {
        return oauthError(400, "invalid_client_metadata", "Registration body must be JSON.");
    }
    if (!body || typeof body !== "object") {
        return oauthError(400, "invalid_client_metadata", "Registration body must be a JSON object.");
    }
    const record = body as Record<string, unknown>;
    const redirects = record.redirect_uris;
    if (!Array.isArray(redirects) || redirects.length === 0 || redirects.length > 10) {
        if (Array.isArray(redirects) && redirects.length > 10) {
            // Bounded to 10 entries: list the callbacks we would not allow first.
            const notAllowed = redirects.filter((entry) => typeof entry !== "string" || !isAllowedRedirectUri(entry));
            const allowed = redirects.filter((entry) => typeof entry === "string" && isAllowedRedirectUri(entry));
            logRejectedRedirects("register", "too_many", [...notAllowed, ...allowed]);
        } else {
            logRejectedRedirects("register", "missing", []);
        }
        return oauthError(400, "invalid_redirect_uri", "redirect_uris must list 1 to 10 callback URLs.");
    }
    const redirectUris: string[] = [];
    const rejected: unknown[] = [];
    for (const entry of redirects) {
        if (typeof entry !== "string" || !isAllowedRedirectUri(entry)) {
            rejected.push(entry);
            continue;
        }
        redirectUris.push(entry);
    }
    if (rejected.length > 0) {
        logRejectedRedirects("register", "not_allowed", rejected);
        return oauthError(400, "invalid_redirect_uri", "One or more redirect_uris are not allowed.");
    }
    if (record.token_endpoint_auth_method && record.token_endpoint_auth_method !== "none") {
        return oauthError(
            400,
            "invalid_client_metadata",
            "This server registers public clients. Use token_endpoint_auth_method none."
        );
    }
    const responseTypes = record.response_types;
    if (responseTypes !== undefined) {
        if (!Array.isArray(responseTypes) || responseTypes.some((entry) => entry !== "code")) {
            return oauthError(400, "invalid_client_metadata", "Only response type code is supported.");
        }
    }
    const grantTypes = record.grant_types;
    if (grantTypes !== undefined) {
        if (!Array.isArray(grantTypes) || grantTypes.some((entry) => entry !== "authorization_code" && entry !== "refresh_token")) {
            return oauthError(400, "invalid_client_metadata", "Only authorization_code and refresh_token grants are supported.");
        }
    }

    const client: ClientRecord = {
        clientId: randomToken(CLIENT_ID_PREFIX, 24),
        clientName: clientName(record.client_name),
        redirectUris,
        tokenEndpointAuthMethod: "none",
        createdAt: Date.now(),
    };
    const store = await getOAuthStore();
    await store.saveClient(client);
    return new Response(
        JSON.stringify({
            client_id: client.clientId,
            client_name: client.clientName,
            redirect_uris: client.redirectUris,
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
            token_endpoint_auth_method: "none",
        }),
        {
            status: 201,
            headers: {
                "Content-Type": "application/json",
                "Cache-Control": "no-store",
            },
        }
    );
}

interface AuthorizeQuery {
    clientId: string;
    redirectUri: string;
    state: string;
    codeChallenge: string;
    codeChallengeMethod: string;
    resource: string;
    scope: string;
    responseType: string;
}

function readAuthorizeQuery(params: URLSearchParams): AuthorizeQuery {
    return {
        clientId: params.get("client_id") ?? "",
        redirectUri: params.get("redirect_uri") ?? "",
        state: params.get("state") ?? "",
        codeChallenge: params.get("code_challenge") ?? "",
        codeChallengeMethod: params.get("code_challenge_method") ?? "",
        resource: params.get("resource") ?? "",
        scope: params.get("scope") ?? "",
        responseType: params.get("response_type") ?? "",
    };
}

async function authorizeContext(
    request: Request,
    query: AuthorizeQuery
): Promise<{ client: ClientRecord; fields: AuthorizePageFields } | Response> {
    if (!query.clientId || !query.redirectUri) {
        if (query.redirectUri) {
            logRejectedRedirects("authorize", "not_registered", [query.redirectUri]);
        } else {
            logRejectedRedirects("authorize", "missing", []);
        }
        return htmlResponse(400, messagePage("Connect Desearch", "This sign-in link is missing a client or callback."));
    }
    if (!isAllowedRedirectUri(query.redirectUri)) {
        logRejectedRedirects("authorize", "not_allowed", [query.redirectUri]);
        return htmlResponse(400, messagePage("Connect Desearch", "This callback URL is not allowed."));
    }
    const store = await getOAuthStore();
    const client = await store.getClient(query.clientId);
    if (!client || !client.redirectUris.some((uri) => redirectsMatch(uri, query.redirectUri))) {
        logRejectedRedirects("authorize", "not_registered", [query.redirectUri]);
        return htmlResponse(400, messagePage("Connect Desearch", "This application is not registered for that callback."));
    }
    const fields: AuthorizePageFields = {
        clientId: query.clientId,
        redirectUri: query.redirectUri,
        state: query.state,
        codeChallenge: query.codeChallenge,
        codeChallengeMethod: query.codeChallengeMethod,
        resource: query.resource,
        scope: query.scope,
        clientName: client.clientName,
    };
    if (query.responseType !== "code") {
        return failAuthorize(request, client, fields, "unsupported_response_type", "Only authorization code is supported.");
    }
    if (!query.state) {
        return failAuthorize(request, client, fields, "invalid_request", "A state value is required.");
    }
    if (query.state.length > MAX_STATE_LENGTH) {
        return failAuthorize(request, client, fields, "invalid_request", "The state value is too long.");
    }
    if (query.codeChallengeMethod !== "S256" || !VERIFIER_PATTERN.test(query.codeChallenge)) {
        return failAuthorize(request, client, fields, "invalid_request", "PKCE S256 is required.");
    }
    const resource = query.resource || canonicalResource(request);
    if (!resourcesMatch(resource, canonicalResource(request))) {
        return failAuthorize(request, client, fields, "invalid_target", "The requested resource does not match this server.");
    }
    fields.resource = canonicalResource(request);
    return { client, fields };
}

function failAuthorize(
    request: Request,
    client: ClientRecord,
    fields: AuthorizePageFields,
    error: string,
    description: string
): Response {
    if (
        client.redirectUris.some((uri) => redirectsMatch(uri, fields.redirectUri)) &&
        isAllowedRedirectUri(fields.redirectUri)
    ) {
        return redirectBack(fields.redirectUri, publicOrigin(request), {
            error,
            error_description: description,
            state: fields.state,
        });
    }
    return htmlResponse(400, messagePage("Connect Desearch", description));
}

function signInFormActions(signIn?: DesearchSignIn): readonly string[] {
    return signIn ? [signIn.consoleOrigin] : [];
}

export async function showAuthorize(request: Request, signIn?: DesearchSignIn): Promise<Response> {
    const query = readAuthorizeQuery(new URL(request.url).searchParams);
    const context = await authorizeContext(request, query);
    if (context instanceof Response) {
        return context;
    }
    return htmlResponse(
        200,
        authorizePage({ ...context.fields, desearchSignIn: Boolean(signIn) }),
        context.fields.redirectUri,
        signInFormActions(signIn)
    );
}

function authorizePostForbidden(request: Request): Response | null {
    const fetchSite = request.headers.get("sec-fetch-site")?.trim().toLowerCase() ?? "";
    if (fetchSite === "cross-site" || fetchSite === "same-site") {
        return htmlResponse(400, messagePage("Connect Desearch", "This sign-in form was sent from another site."));
    }
    const expected = publicOrigin(request);
    const origin = request.headers.get("origin")?.trim() ?? "";
    // `no-referrer` made browsers send the literal Origin "null". Treat that
    // as a missing origin. A same-origin Sec-Fetch-Site is enough on its own.
    const originMissing = origin.length === 0 || origin.toLowerCase() === "null";
    if (!originMissing) {
        if (origin.replace(/\/+$/, "") !== expected) {
            return htmlResponse(400, messagePage("Connect Desearch", "This sign-in form was sent from another site."));
        }
        return null;
    }
    const referer = request.headers.get("referer")?.trim() ?? "";
    if (referer) {
        try {
            if (new URL(referer).origin !== expected) {
                return htmlResponse(400, messagePage("Connect Desearch", "This sign-in form was sent from another site."));
            }
        } catch {
            return htmlResponse(400, messagePage("Connect Desearch", "This sign-in form was sent from another site."));
        }
        return null;
    }
    if (fetchSite === "same-origin") {
        return null;
    }
    return htmlResponse(403, messagePage("Connect Desearch", "This sign-in form did not come from this site."));
}

export async function submitAuthorize(request: Request, signIn?: DesearchSignIn): Promise<Response> {
    const forbidden = authorizePostForbidden(request);
    if (forbidden) {
        return forbidden;
    }
    let form: URLSearchParams;
    try {
        form = await readFormBody(request);
    } catch {
        return htmlResponse(400, messagePage("Connect Desearch", "The sign-in form could not be read."));
    }
    const query = readAuthorizeQuery(form);
    const context = await authorizeContext(request, query);
    if (context instanceof Response) {
        return context;
    }
    const { fields } = context;
    if (form.get("decision") === "deny") {
        return redirectBack(fields.redirectUri, publicOrigin(request), {
            error: "access_denied",
            error_description: "The sign-in was cancelled.",
            state: fields.state,
        });
    }
    const keyLimit = authorizeKeyRateLimitConfig();
    const keyAttempts = await takeIpRateLimit(request, "authorize-key", keyLimit.limit, keyLimit.windowSec);
    if (!keyAttempts.allowed) {
        return withRetryAfter(
            htmlResponse(
                429,
                messagePage(
                    "Connect Desearch",
                    "Too many sign-in attempts from this address. Try again in a moment."
                )
            ),
            keyAttempts.retryAfterSec
        );
    }
    const apiKey = (form.get("api_key") ?? "").trim();
    // Enter in the key field submits the form's first button, so a typed key wins over that button's value.
    if (signIn && form.get("decision") === "desearch" && !apiKey) {
        return signIn.start(request, fields);
    }
    const checked = await checkDesearchApiKey(apiKey);
    if (!checked.ok) {
        return htmlResponse(
            400,
            authorizePage({ ...fields, error: checked.message, desearchSignIn: Boolean(signIn) }),
            fields.redirectUri,
            signInFormActions(signIn)
        );
    }
    const code = randomToken(AUTH_CODE_PREFIX, 32);
    const store = await getOAuthStore();
    await store.saveCode(code, {
        clientId: fields.clientId,
        redirectUri: fields.redirectUri,
        codeChallenge: fields.codeChallenge,
        resource: fields.resource,
        scope: grantedScope(fields.scope),
        apiKeyCiphertext: store.sealApiKey(apiKey),
        expiresAt: Date.now() + codeTtlSec() * 1000,
    });
    return redirectBack(fields.redirectUri, publicOrigin(request), {
        code,
        state: fields.state,
    });
}

function tokenResponse(accessToken: string, refreshToken: string, scope: string, expiresIn: number): Response {
    return new Response(
        JSON.stringify({
            access_token: accessToken,
            token_type: "Bearer",
            expires_in: expiresIn,
            refresh_token: refreshToken,
            scope,
        }),
        {
            status: 200,
            headers: {
                "Content-Type": "application/json",
                "Cache-Control": "no-store",
            },
        }
    );
}

async function issueTokens(
    clientId: string,
    resource: string,
    scope: string,
    apiKeyCiphertext: string,
    familyId?: string,
    issuedCode?: string
): Promise<Response> {
    const store = await getOAuthStore();
    const family = familyId ?? randomToken("", 16);
    if (issuedCode) {
        const committed = await store.commitIssuedCode(issuedCode, family);
        if (!committed) {
            return oauthError(400, "invalid_grant", "The authorization code is invalid or was already used.");
        }
    }
    const accessToken = randomToken(ACCESS_TOKEN_PREFIX, 32);
    const refreshToken = randomToken(REFRESH_TOKEN_PREFIX, 32);
    const accessExpires = Date.now() + accessTtlSec() * 1000;
    const refreshExpires = Date.now() + refreshTtlSec() * 1000;
    await store.saveAccess(accessToken, {
        clientId,
        resource,
        scope,
        apiKeyCiphertext,
        expiresAt: accessExpires,
        familyId: family,
    });
    await store.saveRefresh(refreshToken, {
        clientId,
        resource,
        scope,
        apiKeyCiphertext,
        expiresAt: refreshExpires,
        familyId: family,
    });
    if (await store.isFamilyRevoked(family)) {
        await store.revokeFamily(family);
        return oauthError(400, "invalid_grant", "The authorization code is invalid or was already used.");
    }
    return tokenResponse(accessToken, refreshToken, scope, accessTtlSec());
}

export async function exchangeToken(request: Request): Promise<Response> {
    const contentType = request.headers.get("content-type") ?? "";
    if (contentType.toLowerCase().includes("application/json")) {
        return oauthError(400, "invalid_request", "The token endpoint expects application/x-www-form-urlencoded.");
    }
    let form: URLSearchParams;
    try {
        form = await readFormBody(request);
    } catch {
        return oauthError(400, "invalid_request", "The token request could not be read.");
    }
    const grant = form.get("grant_type");
    if (grant === "authorization_code") {
        return exchangeCode(request, form);
    }
    if (grant === "refresh_token") {
        return exchangeRefresh(request, form);
    }
    if (grant === TOKEN_EXCHANGE_GRANT) {
        const workspace = workspaceConfig();
        if (workspace) {
            return exchangeWorkspace(request, form, workspace);
        }
    }
    return oauthError(400, "unsupported_grant_type", "Supported grants are authorization_code and refresh_token.");
}

const WORKSPACE_DENIALS: Readonly<Record<string, string>> = {
    no_authority: "This Google account has no Desearch access that allows a connection.",
    account_mismatch:
        "This Google account does not match the Desearch account for its email. Sign in to the Desearch console with Google once, then try again.",
    ambiguous_company: "This Desearch account has no single active team to use.",
};

/**
 * Workspace add-on sign-in (oauth/workspace.ts): a verified Google id token
 * becomes one new token family whose console key never leaves this server.
 */
async function exchangeWorkspace(request: Request, form: URLSearchParams, config: WorkspaceConfig): Promise<Response> {
    const limit = authorizeKeyRateLimitConfig();
    const attempt = await takeIpRateLimit(request, "workspace-exchange", limit.limit, limit.windowSec);
    if (!attempt.allowed) {
        return tooManyJson(attempt.retryAfterSec, "Too many sign-in attempts from this address. Try again later.");
    }
    const subjectToken = form.get("subject_token") ?? "";
    const clientId = form.get("client_id") ?? "";
    const resource = form.get("resource");
    if (!subjectToken || !clientId || form.get("subject_token_type") !== ID_TOKEN_TYPE) {
        return oauthError(
            400,
            "invalid_request",
            "subject_token, subject_token_type (id_token) and client_id are required."
        );
    }
    if (form.has("actor_token")) {
        return oauthError(400, "invalid_request", "actor_token is not supported.");
    }
    // client_id is public and not authentication; the id token's audience is the check.
    if (clientId !== config.clientId) {
        return oauthError(400, "unauthorized_client", "This client may not use this grant.");
    }
    if (resource && !resourcesMatch(resource, canonicalResource(request))) {
        return oauthError(400, "invalid_target", "The requested resource does not match this server.");
    }
    const verified = await verifyGoogleIdToken(subjectToken, config);
    if (!verified.ok) {
        logWorkspace("exchange", `status=${verified.unavailable ? 503 : 400} error=${verified.reason}`);
        if (verified.unavailable) {
            return oauthError(503, "temporarily_unavailable", "Google sign-in could not be checked. Try again.");
        }
        return oauthError(400, "invalid_grant", "The Google sign-in could not be verified.");
    }
    const identity = verified.identity;
    const store = await getOAuthStore();
    const claimTtl = Math.max(60, identity.exp + 120 - Math.floor(Date.now() / 1000));
    if (!(await store.claimIdToken(subjectToken, claimTtl))) {
        // One live family per id token. Apps Script may hand back the same
        // cached token after a logout, so a token whose family was revoked
        // may start a new one; a token whose family is live may not.
        const previous = await store.getIdTokenFamily(subjectToken);
        if (!previous || !(await store.isFamilyRevoked(previous))) {
            logWorkspace("exchange", "status=400 error=id_token_in_use");
            return oauthError(400, "invalid_grant", "This Google sign-in was already used.");
        }
        await store.releaseIdToken(subjectToken);
        if (!(await store.claimIdToken(subjectToken, claimTtl))) {
            logWorkspace("exchange", "status=400 error=id_token_in_use");
            return oauthError(400, "invalid_grant", "This Google sign-in was already used.");
        }
    }

    const familyId = randomToken("", 16);
    let bound = await bindWorkspace(config, identity, familyId);
    if (bound.kind === "unavailable") {
        // Same family: if the first answer was lost, the console answers a replay.
        bound = await bindWorkspace(config, identity, familyId);
    }
    if (bound.kind === "denied") {
        await store.releaseIdToken(subjectToken);
        logWorkspace("exchange", `status=400 error=${bound.code}`);
        return new Response(
            JSON.stringify({
                error: "invalid_grant",
                error_description: WORKSPACE_DENIALS[bound.code],
                desearch_error: bound.code,
            }),
            { status: 400, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } }
        );
    }
    if (bound.kind === "unavailable") {
        await store.releaseIdToken(subjectToken);
        logWorkspace("exchange", `status=503 error=console_${bound.code}`);
        return oauthError(503, "temporarily_unavailable", "Desearch could not finish the sign-in. Try again.");
    }
    if (bound.apiKey === null) {
        // A replay and this server never stored the key: retire it, issue nothing.
        const retired = await retireWorkspaceKey(config, familyId, bound.keyId);
        await store.releaseIdToken(subjectToken);
        logWorkspace("exchange", `status=503 error=replay_without_key retired=${retired}`);
        return oauthError(503, "temporarily_unavailable", "Desearch could not finish the sign-in. Try again.");
    }
    await store.saveWorkspaceFamily(familyId, { keyId: bound.keyId, clientId });
    await store.setIdTokenFamily(subjectToken, familyId, claimTtl);
    logWorkspace("exchange", "status=200");
    return issueTokens(
        clientId,
        canonicalResource(request),
        grantedScope(form.get("scope")),
        store.sealApiKey(bound.apiKey),
        familyId
    );
}

/**
 * Retire the console key of a revoked Workspace family. "none" for other
 * clients' families. The family record stays until the console confirms, so
 * a later attempt can retry.
 */
async function retireFamilyKey(familyId: string): Promise<"none" | "retired" | "incomplete"> {
    const store = await getOAuthStore();
    const family = await store.getWorkspaceFamily(familyId);
    if (!family) {
        return "none";
    }
    const config = workspaceConfig();
    if (!config || !(await retireWorkspaceKey(config, familyId, family.keyId))) {
        logWorkspace("revoke", "status=503 error=revocation_incomplete");
        return "incomplete";
    }
    await store.deleteWorkspaceFamily(familyId);
    logWorkspace("revoke", "status=200 retired=true");
    return "retired";
}

async function exchangeCode(request: Request, form: URLSearchParams): Promise<Response> {
    const code = form.get("code") ?? "";
    const clientId = form.get("client_id") ?? "";
    const redirectUri = form.get("redirect_uri") ?? "";
    const verifier = form.get("code_verifier") ?? "";
    const resource = form.get("resource");
    if (!code || !clientId || !redirectUri || !verifier) {
        return oauthError(400, "invalid_request", "code, client_id, redirect_uri, and code_verifier are required.");
    }
    if (!VERIFIER_PATTERN.test(verifier)) {
        return oauthError(400, "invalid_grant", "code_verifier is not valid.");
    }
    const store = await getOAuthStore();
    const consumed = await store.consumeCode(code);
    if (!consumed.ok || consumed.record.clientId !== clientId || consumed.record.redirectUri !== redirectUri) {
        return oauthError(400, "invalid_grant", "The authorization code is invalid or was already used.");
    }
    const pending = consumed.record;
    if (resource && !resourcesMatch(resource, pending.resource)) {
        return oauthError(400, "invalid_target", "The resource does not match the authorization request.");
    }
    if (!resourcesMatch(pending.resource, canonicalResource(request))) {
        return oauthError(400, "invalid_target", "The authorization code was issued for a different resource.");
    }
    const expected = s256Challenge(verifier);
    if (!challengesMatch(expected, pending.codeChallenge)) {
        return oauthError(400, "invalid_grant", "PKCE verification failed.");
    }
    return issueTokens(pending.clientId, pending.resource, pending.scope, pending.apiKeyCiphertext, undefined, code);
}

async function exchangeRefresh(request: Request, form: URLSearchParams): Promise<Response> {
    const refreshToken = form.get("refresh_token") ?? "";
    const clientId = form.get("client_id") ?? "";
    const resource = form.get("resource");
    if (!refreshToken || !clientId) {
        return oauthError(400, "invalid_request", "refresh_token and client_id are required.");
    }
    const store = await getOAuthStore();
    const rotated = await store.rotateRefresh(refreshToken, {
        clientId,
        canonicalResource: canonicalResource(request),
        presentedResource: resource,
    });
    if (!rotated.ok) {
        if (rotated.revokedFamilyId) {
            // A reused refresh token revoked its family: its console key goes too.
            await retireFamilyKey(rotated.revokedFamilyId);
        }
        return oauthError(400, rotated.error, rotated.description);
    }
    return tokenResponse(rotated.accessToken, rotated.refreshToken, rotated.scope, rotated.expiresIn);
}

/**
 * Token revocation (RFC 7009) for public clients. A refresh or access token
 * revokes its whole sign-in, so the paired token stops working too. The token
 * must belong to the client_id sent. Unknown, expired, already revoked and
 * other clients' tokens all get the same empty 200 (RFC 7009 section 2.2), so
 * the reply never tells whether a token was live. Token values are never logged.
 */
export async function revokeToken(request: Request): Promise<Response> {
    const limit = revokeRateLimitConfig();
    const attempt = await takeIpRateLimit(request, "revoke", limit.limit, limit.windowSec);
    if (!attempt.allowed) {
        return tooManyJson(attempt.retryAfterSec, "Too many revocation requests from this address. Try again later.");
    }
    const contentType = request.headers.get("content-type") ?? "";
    if (contentType.toLowerCase().includes("application/json")) {
        return oauthError(400, "invalid_request", "The revocation endpoint expects application/x-www-form-urlencoded.");
    }
    let form: URLSearchParams;
    try {
        form = await readFormBody(request);
    } catch {
        return oauthError(400, "invalid_request", "The revocation request could not be read.");
    }
    const token = form.get("token") ?? "";
    const clientId = form.get("client_id") ?? "";
    if (!token) {
        return oauthError(400, "invalid_request", "token is required.");
    }
    if (!clientId) {
        return oauthError(400, "invalid_request", "client_id is required.");
    }
    // The hint only orders the lookups; an unknown hint is ignored (RFC 7009 section 2.1).
    const hint = form.get("token_type_hint");
    const store = await getOAuthStore();
    const lookups: Array<() => Promise<{ clientId: string; familyId: string } | null>> = [];
    const byAccess = () => store.getAccess(token);
    const byRefresh = () => store.getRefresh(token);
    if (hint === "refresh_token" || (hint !== "access_token" && token.startsWith(REFRESH_TOKEN_PREFIX))) {
        lookups.push(byRefresh, byAccess);
    } else {
        lookups.push(byAccess, byRefresh);
    }
    let revokedFamily: string | null = null;
    for (const lookup of lookups) {
        const record = await lookup();
        if (!record) {
            continue;
        }
        if (record.clientId === clientId) {
            await store.revokeFamily(record.familyId);
            revokedFamily = record.familyId;
        }
        break;
    }
    if (!revokedFamily) {
        // A Workspace token revoked earlier whose key retirement was not confirmed: retry it.
        const pending = await store.getPendingRetire(token);
        if (pending && pending.clientId === clientId) {
            revokedFamily = pending.familyId;
        }
    }
    if (revokedFamily) {
        const retired = await retireFamilyKey(revokedFamily);
        if (retired === "incomplete") {
            // The family stays revoked; only the console key is unconfirmed.
            await store.savePendingRetire(token, { familyId: revokedFamily, clientId });
            return oauthError(
                503,
                "revocation_incomplete",
                "Signed out here, but Desearch could not confirm the connection key was removed. Try again later."
            );
        }
        await store.deletePendingRetire(token);
    }
    return new Response(null, {
        status: 200,
        headers: { "Cache-Control": "no-store", Pragma: "no-cache" },
    });
}

export async function lookupAccessApiKey(token: string, request: Request): Promise<string | null> {
    const store = await getOAuthStore();
    const record = await store.getAccess(token);
    if (!record) {
        return null;
    }
    if (!resourcesMatch(record.resource, canonicalResource(request))) {
        return null;
    }
    // revokeFamily deletes the family's tokens, but a token saved while the
    // revoke ran may have missed the family list: the flag closes that gap.
    if (await store.isFamilyRevoked(record.familyId)) {
        return null;
    }
    return store.readApiKey(record.apiKeyCiphertext);
}
