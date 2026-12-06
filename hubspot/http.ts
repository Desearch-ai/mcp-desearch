import { decryptSecret, encryptSecret, randomToken, sha256 } from "../oauth/crypto.js";
import { OAuthConfigError } from "../oauth/errors.js";
import { publicOrigin } from "../oauth/metadata.js";
import { messagePage } from "../oauth/page.js";
import { getOAuthStore, type Kv } from "../oauth/store.js";
import { validateDesearchApiKey } from "../oauth/validate-key.js";
import { timingSafeEqual } from "node:crypto";
import { verifyV3 } from "./signature.js";

/**
 * Desearch public HubSpot app (T-2300).
 *
 * - `GET  /hubspot/oauth/install`   starts the OAuth install (state + cookie).
 * - `GET  /hubspot/oauth/callback`  checks state, exchanges the code, seals the tokens per portal.
 * - `GET  /hubspot/settings`        (signed) install and key status for the portal.
 * - `POST /hubspot/settings/key`    (signed) check and seal the portal's Desearch API key.
 * - `DELETE /hubspot/settings/key`  (signed) remove the key.
 * - `POST /hubspot/card`            (signed) web and X results for a Company or Contact record.
 * - `POST /hubspot/webhooks`        (signed) app uninstall events delete the portal's tokens and key.
 * - `GET  /hubspot/sweep`           (CRON_SECRET) delete portals whose refresh token HubSpot no longer accepts.
 *
 * Signed routes are called by HubSpot (`hubspot.fetch` from the app card and
 * settings page, or webhooks) and must carry a valid `X-HubSpot-Signature-v3`.
 * Unsigned or stale requests get 401. The portal id comes from the signed URL.
 * The Desearch key and the HubSpot tokens are AES-GCM sealed with
 * OAUTH_ENCRYPTION_KEY and never returned or logged.
 */

/** Exactly the scopes Mirian approved for T-2300. Any change goes back to him. */
export const HUBSPOT_SCOPES = ["oauth", "crm.objects.companies.read", "crm.objects.contacts.read"] as const;

export const HUBSPOT_CALLBACK_PATH = "/hubspot/oauth/callback";
const STATE_COOKIE = "hubspot_oauth_state";
const STATE_TTL_SEC = 600;
/** Sealed portal rows have no natural expiry (HubSpot refresh tokens last until uninstall). */
const PORTAL_TTL_SEC = 60 * 60 * 24 * 365 * 5;
const ACCESS_SKEW_MS = 60_000;
const SEARCH_TIMEOUT_MS = 20_000;
const HUBSPOT_TIMEOUT_MS = 10_000;
const RESULTS_PER_SOURCE = 5;
/** HubSpot's app uninstall event type (webhooks journal `eventTypeId`). */
const UNINSTALL_EVENT_TYPE_ID = "4-1916193";

const PREFIX = "desearch:hubspot:";
const PORTAL_PREFIX = PREFIX + "portal:";
const STATE_PREFIX = PREFIX + "state:";
const INDEX_KEY = PREFIX + "portals";

type HubspotKv = Pick<Kv, "get" | "getDel" | "set" | "del">;

export interface PortalRecord {
    portalId: string;
    accessCiphertext: string;
    refreshCiphertext: string;
    accessExpiresAt: number;
    scopes: string[];
    installedAt: number;
    keyCiphertext?: string;
    keySavedAt?: number;
}

interface StateRecord {
    redirectUri: string;
    createdAt: number;
}

let fetchOverride: typeof fetch | null = null;
let kvOverride: HubspotKv | null = null;

export function setHubspotFetchForTests(impl: typeof fetch | null): void {
    if (process.env.NODE_ENV === "production") {
        throw new Error("HubSpot test overrides are disabled");
    }
    fetchOverride = impl;
}

export function setHubspotKvForTests(kv: HubspotKv | null): void {
    if (process.env.NODE_ENV === "production") {
        throw new Error("HubSpot test overrides are disabled");
    }
    kvOverride = kv;
}

function http(): typeof fetch {
    return fetchOverride ?? fetch;
}

async function kv(): Promise<HubspotKv> {
    return kvOverride ?? (await getOAuthStore()).hubspotKv();
}

function env(name: string): string {
    return process.env[name]?.trim() ?? "";
}

function hubspotApiBase(): string {
    return (env("HUBSPOT_API_BASE") || "https://api.hubapi.com").replace(/\/+$/, "");
}

function hubspotAuthorizeUrl(): string {
    return env("HUBSPOT_AUTHORIZE_URL") || "https://app.hubspot.com/oauth/authorize";
}

function desearchApiBase(): string {
    return (env("DESEARCH_API_BASE") || "https://api.desearch.ai").replace(/\/+$/, "");
}

function clientCredentials(): { clientId: string; clientSecret: string } | null {
    const clientId = env("HUBSPOT_CLIENT_ID");
    const clientSecret = env("HUBSPOT_CLIENT_SECRET");
    return clientId && clientSecret ? { clientId, clientSecret } : null;
}

export function hubspotRedirectUri(request: Request): string {
    return publicOrigin(request) + HUBSPOT_CALLBACK_PATH;
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
    });
}

function html(status: number, title: string, message: string, headers: Record<string, string> = {}): Response {
    return new Response(messagePage(title, message), {
        status,
        headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
            ...headers,
        },
    });
}

function sameString(left: string, right: string): boolean {
    const a = Buffer.from(left);
    const b = Buffer.from(right);
    return a.length === b.length && timingSafeEqual(a, b);
}

function readJson<T>(raw: string | null): T | null {
    if (!raw) {
        return null;
    }
    try {
        return JSON.parse(raw) as T;
    } catch {
        return null;
    }
}

function cookieValue(request: Request, name: string): string | null {
    const header = request.headers.get("cookie");
    if (!header) {
        return null;
    }
    for (const part of header.split(";")) {
        const eq = part.indexOf("=");
        if (eq > 0 && part.slice(0, eq).trim() === name) {
            return part.slice(eq + 1).trim();
        }
    }
    return null;
}

/**
 * The public route (`oauth/install`, `card`, ...) and the raw query string as
 * HubSpot sent it. On Vercel `/hubspot/:path*` is rewritten to
 * `/api/hubspot?hubspot_path=:path*`; that parameter is ours and is dropped so
 * the signed URL can be rebuilt exactly.
 */
function hubspotRoute(request: Request): { route: string; query: string } | null {
    const url = new URL(request.url);
    const rawQuery = url.search.startsWith("?") ? url.search.slice(1) : url.search;
    const parts = rawQuery ? rawQuery.split("&") : [];
    let route: string | null = null;
    if (url.pathname === "/api/hubspot" || url.pathname === "/api/hubspot/") {
        const param = parts.find((part) => part.startsWith("hubspot_path="));
        route = param ? decodeURIComponent(param.slice("hubspot_path=".length)) : "";
    } else if (url.pathname.startsWith("/hubspot/")) {
        route = url.pathname.slice("/hubspot/".length);
    }
    if (route === null) {
        return null;
    }
    route = route.replace(/^\/+|\/+$/g, "");
    const query = parts.filter((part) => !part.startsWith("hubspot_path=")).join("&");
    return { route, query };
}

// ---------- store ----------

async function getPortal(store: HubspotKv, portalId: string): Promise<PortalRecord | null> {
    return readJson<PortalRecord>(await store.get(PORTAL_PREFIX + portalId));
}

async function savePortal(store: HubspotKv, record: PortalRecord): Promise<void> {
    await store.set(PORTAL_PREFIX + record.portalId, JSON.stringify(record), PORTAL_TTL_SEC);
    const index = readJson<string[]>(await store.get(INDEX_KEY)) ?? [];
    if (!index.includes(record.portalId)) {
        index.push(record.portalId);
        await store.set(INDEX_KEY, JSON.stringify(index), PORTAL_TTL_SEC);
    }
}

/** Delete the portal's tokens and Desearch key. */
export async function deletePortal(store: HubspotKv, portalId: string): Promise<boolean> {
    const existed = (await store.get(PORTAL_PREFIX + portalId)) !== null;
    await store.del(PORTAL_PREFIX + portalId);
    const index = readJson<string[]>(await store.get(INDEX_KEY)) ?? [];
    if (index.includes(portalId)) {
        const next = index.filter((id) => id !== portalId);
        if (next.length) {
            await store.set(INDEX_KEY, JSON.stringify(next), PORTAL_TTL_SEC);
        } else {
            await store.del(INDEX_KEY);
        }
    }
    return existed;
}

// ---------- HubSpot token calls ----------

interface TokenResponse {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    hub_id?: number | string;
    scopes?: string[] | string;
    scope?: string;
    status?: string;
    error?: string;
}

async function tokenRequest(form: Record<string, string>): Promise<{ status: number; body: TokenResponse | null }> {
    const response = await http()(`${hubspotApiBase()}/oauth/v3/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams(form).toString(),
        signal: AbortSignal.timeout(HUBSPOT_TIMEOUT_MS),
    });
    const text = await response.text();
    return { status: response.status, body: readJson<TokenResponse>(text) };
}

function grantedScopes(body: TokenResponse): string[] | null {
    const raw = body.scopes ?? body.scope;
    if (Array.isArray(raw)) {
        return raw.map(String);
    }
    if (typeof raw === "string" && raw.trim()) {
        return raw.trim().split(/[\s,]+/);
    }
    return null;
}

function isRevokedGrant(status: number, body: TokenResponse | null): boolean {
    if (status !== 400 && status !== 401) {
        return false;
    }
    const marker = `${body?.status ?? ""} ${body?.error ?? ""}`.toUpperCase();
    return marker.includes("BAD_REFRESH_TOKEN") || marker.includes("INVALID_GRANT");
}

type AccessResult =
    | { ok: true; accessToken: string }
    | { ok: false; reason: "revoked" | "unavailable" };

async function accessTokenFor(store: HubspotKv, record: PortalRecord, force = false): Promise<AccessResult> {
    if (!force && record.accessExpiresAt - ACCESS_SKEW_MS > Date.now()) {
        return { ok: true, accessToken: decryptSecret(record.accessCiphertext) };
    }
    const credentials = clientCredentials();
    if (!credentials) {
        return { ok: false, reason: "unavailable" };
    }
    let result;
    try {
        result = await tokenRequest({
            grant_type: "refresh_token",
            client_id: credentials.clientId,
            client_secret: credentials.clientSecret,
            refresh_token: decryptSecret(record.refreshCiphertext),
        });
    } catch {
        return { ok: false, reason: "unavailable" };
    }
    if (isRevokedGrant(result.status, result.body)) {
        await deletePortal(store, record.portalId);
        return { ok: false, reason: "revoked" };
    }
    const accessToken = result.body?.access_token;
    if (result.status !== 200 || !accessToken) {
        console.error(`hubspot: token refresh failed with HTTP ${result.status}`);
        return { ok: false, reason: "unavailable" };
    }
    const latest = (await getPortal(store, record.portalId)) ?? record;
    latest.accessCiphertext = encryptSecret(accessToken);
    if (result.body?.refresh_token) {
        latest.refreshCiphertext = encryptSecret(result.body.refresh_token);
    }
    latest.accessExpiresAt = Date.now() + Math.max(60, Number(result.body?.expires_in) || 1800) * 1000;
    await savePortal(store, latest);
    return { ok: true, accessToken };
}

// ---------- routes ----------

async function handleInstall(request: Request): Promise<Response> {
    const credentials = clientCredentials();
    if (!credentials) {
        return html(503, "Desearch for HubSpot", "The HubSpot app is not configured on this server.");
    }
    const store = await kv();
    const state = randomToken("hss_", 24);
    const redirectUri = hubspotRedirectUri(request);
    const record: StateRecord = { redirectUri, createdAt: Date.now() };
    await store.set(STATE_PREFIX + sha256(state), JSON.stringify(record), STATE_TTL_SEC);
    const target = new URL(hubspotAuthorizeUrl());
    target.searchParams.set("client_id", credentials.clientId);
    target.searchParams.set("redirect_uri", redirectUri);
    target.searchParams.set("scope", HUBSPOT_SCOPES.join(" "));
    target.searchParams.set("state", state);
    return new Response(null, {
        status: 302,
        headers: {
            Location: target.toString(),
            "Cache-Control": "no-store",
            "Set-Cookie": `${STATE_COOKIE}=${state}; Path=/hubspot/oauth; Max-Age=${STATE_TTL_SEC}; HttpOnly; Secure; SameSite=Lax`,
        },
    });
}

const CLEAR_STATE_COOKIE = `${STATE_COOKIE}=; Path=/hubspot/oauth; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;

async function handleCallback(request: Request): Promise<Response> {
    const credentials = clientCredentials();
    if (!credentials) {
        return html(503, "Desearch for HubSpot", "The HubSpot app is not configured on this server.");
    }
    const clear = { "Set-Cookie": CLEAR_STATE_COOKIE };
    const url = new URL(request.url);
    const state = url.searchParams.get("state") ?? "";
    const cookieState = cookieValue(request, STATE_COOKIE) ?? "";
    const store = await kv();
    // Consume the state first so it is single-use whatever happens next.
    const stateRecord = state ? readJson<StateRecord>(await store.getDel(STATE_PREFIX + sha256(state))) : null;
    const redirectUri = hubspotRedirectUri(request);
    if (!state || !cookieState || !sameString(state, cookieState) || !stateRecord) {
        return html(400, "Install link expired", "Start the install again from the Desearch app listing.", clear);
    }
    if (stateRecord.redirectUri !== redirectUri) {
        return html(400, "Install link expired", "Start the install again from the Desearch app listing.", clear);
    }
    if (url.searchParams.get("error")) {
        return html(400, "Install cancelled", "Desearch was not connected to HubSpot.", clear);
    }
    const code = url.searchParams.get("code");
    if (!code) {
        return html(400, "Install failed", "HubSpot did not return an authorization code.", clear);
    }
    let result;
    try {
        result = await tokenRequest({
            grant_type: "authorization_code",
            client_id: credentials.clientId,
            client_secret: credentials.clientSecret,
            redirect_uri: redirectUri,
            code,
        });
    } catch {
        return html(502, "Install failed", "HubSpot could not be reached. Try the install again.", clear);
    }
    const body = result.body;
    if (result.status !== 200 || !body?.access_token || !body.refresh_token) {
        console.error(`hubspot: code exchange failed with HTTP ${result.status}`);
        return html(result.status >= 500 ? 502 : 400, "Install failed", "HubSpot refused the install. Try again.", clear);
    }
    const portalId = String(body.hub_id ?? "");
    if (!/^\d+$/.test(portalId)) {
        return html(502, "Install failed", "HubSpot did not say which account was connected.", clear);
    }
    const scopes = grantedScopes(body) ?? [...HUBSPOT_SCOPES];
    const missing = HUBSPOT_SCOPES.filter((scope) => !scopes.includes(scope));
    if (missing.length) {
        return html(400, "Install failed", "HubSpot did not grant the read access Desearch needs.", clear);
    }
    const previous = await getPortal(store, portalId);
    await savePortal(store, {
        portalId,
        accessCiphertext: encryptSecret(body.access_token),
        refreshCiphertext: encryptSecret(body.refresh_token),
        accessExpiresAt: Date.now() + Math.max(60, Number(body.expires_in) || 1800) * 1000,
        scopes,
        installedAt: Date.now(),
        keyCiphertext: previous?.keyCiphertext,
        keySavedAt: previous?.keySavedAt,
    });
    return html(
        200,
        "Desearch is connected",
        "Last step: in HubSpot open Settings, Connected apps, Desearch, Settings, and paste your Desearch API key. Then open a Company or Contact record to see the Desearch research card.",
        clear
    );
}

interface SignedContext {
    portalId: string;
    body: string;
}

async function verifySigned(
    request: Request,
    route: string,
    query: string,
    secret: string
): Promise<{ ok: true; ctx: SignedContext } | { ok: false; response: Response }> {
    const body = request.method === "GET" || request.method === "HEAD" ? "" : await request.text();
    const publicUri = `${publicOrigin(request)}/hubspot/${route}${query ? `?${query}` : ""}`;
    const check = verifyV3({
        secret,
        method: request.method,
        uris: [publicUri, request.url],
        body,
        signature: request.headers.get("x-hubspot-signature-v3"),
        timestamp: request.headers.get("x-hubspot-request-timestamp"),
    });
    if (!check.ok) {
        console.error(`hubspot: ${route} signature rejected (${check.reason})`);
        return { ok: false, response: json(401, { error: "invalid_signature" }) };
    }
    const params = new URLSearchParams(query);
    const appId = env("HUBSPOT_APP_ID");
    if (appId && params.get("appId") !== appId) {
        console.error(`hubspot: ${route} signed for another app id`);
        return { ok: false, response: json(401, { error: "wrong_app" }) };
    }
    const portalId = params.get("portalId") ?? "";
    return { ok: true, ctx: { portalId, body } };
}

function requirePortalId(ctx: SignedContext): Response | null {
    return /^\d+$/.test(ctx.portalId) ? null : json(400, { error: "missing_portal" });
}

async function handleSettingsStatus(ctx: SignedContext): Promise<Response> {
    const store = await kv();
    const record = await getPortal(store, ctx.portalId);
    return json(200, {
        installed: Boolean(record),
        keyConfigured: Boolean(record?.keyCiphertext),
        keySavedAt: record?.keySavedAt ? new Date(record.keySavedAt).toISOString() : null,
    });
}

async function handleKeySave(ctx: SignedContext): Promise<Response> {
    const store = await kv();
    const record = await getPortal(store, ctx.portalId);
    if (!record) {
        return json(409, { error: "not_installed", message: "Install Desearch in this HubSpot account first." });
    }
    const payload = readJson<{ apiKey?: unknown }>(ctx.body);
    const apiKey = typeof payload?.apiKey === "string" ? payload.apiKey.trim() : "";
    if (!apiKey) {
        return json(400, { error: "missing_key", message: "Paste your Desearch API key." });
    }
    const check = await validateDesearchApiKey(apiKey, http());
    if (!check.ok) {
        // The validator's two failure texts: a rejected key, or a check that could not run.
        return /rejected/i.test(check.message)
            ? json(400, { error: "invalid_key", message: check.message })
            : json(503, { error: "key_check_unavailable", message: check.message });
    }
    record.keyCiphertext = encryptSecret(apiKey);
    record.keySavedAt = Date.now();
    await savePortal(store, record);
    return json(200, { keyConfigured: true, keySavedAt: new Date(record.keySavedAt).toISOString() });
}

async function handleKeyDelete(ctx: SignedContext): Promise<Response> {
    const store = await kv();
    const record = await getPortal(store, ctx.portalId);
    if (record?.keyCiphertext) {
        delete record.keyCiphertext;
        delete record.keySavedAt;
        await savePortal(store, record);
    }
    return json(200, { keyConfigured: false });
}

type ObjectKind = "companies" | "contacts";

function objectKind(raw: unknown): ObjectKind | null {
    const value = String(raw ?? "").toLowerCase();
    if (value === "0-2" || value === "company" || value === "companies") {
        return "companies";
    }
    if (value === "0-1" || value === "contact" || value === "contacts") {
        return "contacts";
    }
    return null;
}

function clean(value: unknown, max = 120): string {
    return typeof value === "string" ? value.replace(/[\s"]+/g, " ").trim().slice(0, max) : "";
}

export function buildQueries(
    kind: ObjectKind,
    properties: Record<string, unknown>
): { label: string; web: string; x: string } | null {
    if (kind === "companies") {
        const name = clean(properties.name);
        const domain = clean(properties.domain, 100).replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
        if (!name && !domain) {
            return null;
        }
        const label = name || domain;
        return {
            label,
            web: [name ? `"${name}"` : "", domain].filter(Boolean).join(" "),
            x: name ? `"${name}"` : domain,
        };
    }
    const person = [clean(properties.firstname, 60), clean(properties.lastname, 60)].filter(Boolean).join(" ");
    const company = clean(properties.company);
    if (!person) {
        return null;
    }
    const quoted = `"${person}"`;
    return {
        label: company ? `${person}, ${company}` : person,
        web: company ? `${quoted} ${company}` : quoted,
        x: quoted,
    };
}

type SourceResult<T> = { ok: true; items: T[] } | { ok: false; status: number };

async function desearchGet(apiKey: string, path: string, params: Record<string, string>): Promise<{ status: number; data: unknown }> {
    const url = new URL(path, desearchApiBase() + "/");
    for (const [key, value] of Object.entries(params)) {
        url.searchParams.set(key, value);
    }
    const response = await http()(url, {
        method: "GET",
        headers: { Authorization: apiKey, Accept: "application/json" },
        signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
    });
    const text = await response.text();
    return { status: response.status, data: readJson<unknown>(text) };
}

interface WebItem {
    title: string;
    link: string;
    snippet: string;
}

interface XItem {
    text: string;
    url: string;
    author: string;
    createdAt: string;
}

async function webResults(apiKey: string, query: string): Promise<SourceResult<WebItem>> {
    try {
        const { status, data } = await desearchGet(apiKey, "web", {
            query,
            num: String(RESULTS_PER_SOURCE),
            start: "0",
        });
        if (status !== 200) {
            return { ok: false, status };
        }
        const rows = (data as { data?: unknown })?.data;
        const items = (Array.isArray(rows) ? rows : [])
            .map((row: Record<string, unknown>) => ({
                title: clean(row?.title, 300),
                link: typeof row?.link === "string" ? row.link : "",
                snippet: clean(row?.snippet, 500),
            }))
            .filter((item) => item.link.startsWith("http"))
            .slice(0, RESULTS_PER_SOURCE);
        return { ok: true, items };
    } catch {
        return { ok: false, status: 504 };
    }
}

async function xResults(apiKey: string, query: string): Promise<SourceResult<XItem>> {
    try {
        const { status, data } = await desearchGet(apiKey, "twitter", {
            query,
            count: String(RESULTS_PER_SOURCE),
        });
        if (status !== 200) {
            return { ok: false, status };
        }
        const items = (Array.isArray(data) ? data : [])
            .map((row: Record<string, unknown>) => {
                const user = (row?.user ?? {}) as Record<string, unknown>;
                const username = typeof user.username === "string" ? user.username : "";
                const id = typeof row?.id === "string" ? row.id : "";
                const url =
                    typeof row?.url === "string" && row.url.startsWith("http")
                        ? row.url
                        : username && id
                          ? `https://x.com/${username}/status/${id}`
                          : "";
                return {
                    text: clean(row?.text, 500),
                    url,
                    author: username ? `@${username}` : "",
                    createdAt: typeof row?.created_at === "string" ? row.created_at : "",
                };
            })
            .filter((item) => item.url && item.text)
            .slice(0, RESULTS_PER_SOURCE);
        return { ok: true, items };
    } catch {
        return { ok: false, status: 504 };
    }
}

function sourceError(status: number): string {
    if (status === 401 || status === 403) {
        return "key_rejected";
    }
    if (status === 402) {
        return "no_balance";
    }
    if (status === 429) {
        return "rate_limited";
    }
    return "unavailable";
}

async function handleCard(ctx: SignedContext): Promise<Response> {
    const store = await kv();
    const record = await getPortal(store, ctx.portalId);
    if (!record) {
        return json(409, { error: "not_installed", message: "Install Desearch in this HubSpot account again." });
    }
    if (!record.keyCiphertext) {
        return json(409, {
            error: "missing_key",
            message: "An admin needs to paste a Desearch API key in the Desearch app settings.",
        });
    }
    const payload = readJson<{ objectTypeId?: unknown; objectType?: unknown; objectId?: unknown }>(ctx.body);
    const kind = objectKind(payload?.objectTypeId ?? payload?.objectType);
    const objectId = String(payload?.objectId ?? "");
    if (!kind || !/^\d+$/.test(objectId)) {
        return json(400, { error: "invalid_record", message: "Open the card on a Company or Contact record." });
    }

    let access = await accessTokenFor(store, record);
    const properties = kind === "companies" ? "name,domain" : "firstname,lastname,company";
    const readRecord = async (token: string) =>
        http()(`${hubspotApiBase()}/crm/v3/objects/${kind}/${objectId}?properties=${properties}`, {
            headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
            signal: AbortSignal.timeout(HUBSPOT_TIMEOUT_MS),
        });
    let crm: Response | null = null;
    try {
        if (access.ok) {
            crm = await readRecord(access.accessToken);
            if (crm.status === 401) {
                access = await accessTokenFor(store, record, true);
                crm = access.ok ? await readRecord(access.accessToken) : null;
            }
        }
    } catch {
        crm = null;
        access = { ok: false, reason: "unavailable" };
    }
    if (!access.ok) {
        return access.reason === "revoked"
            ? json(409, { error: "not_installed", message: "Install Desearch in this HubSpot account again." })
            : json(502, { error: "hubspot_unavailable", message: "HubSpot could not be reached. Try again." });
    }
    if (!crm) {
        return json(502, { error: "hubspot_unavailable", message: "HubSpot could not be reached. Try again." });
    }
    if (crm.status === 404) {
        return json(404, { error: "record_not_found" });
    }
    if (!crm.ok) {
        console.error(`hubspot: CRM read failed with HTTP ${crm.status}`);
        return json(502, { error: "hubspot_unavailable", message: "HubSpot could not be reached. Try again." });
    }
    const crmBody = readJson<{ properties?: Record<string, unknown> }>(await crm.text());
    const queries = buildQueries(kind, crmBody?.properties ?? {});
    if (!queries) {
        return json(422, {
            error: "nothing_to_search",
            message:
                kind === "companies"
                    ? "Add a company name or domain to search for."
                    : "Add the contact's first or last name to search for.",
        });
    }

    const apiKey = decryptSecret(record.keyCiphertext);
    const [web, x] = await Promise.all([webResults(apiKey, queries.web), xResults(apiKey, queries.x)]);
    const errors: Record<string, string> = {};
    if (!web.ok) {
        errors.web = sourceError(web.status);
    }
    if (!x.ok) {
        errors.x = sourceError(x.status);
    }
    if (!web.ok && !x.ok) {
        if (errors.web === "key_rejected" || errors.x === "key_rejected") {
            return json(409, {
                error: "key_rejected",
                message: "Desearch rejected the saved API key. An admin can paste a new key in the app settings.",
            });
        }
        if (errors.web === "no_balance" || errors.x === "no_balance") {
            return json(409, { error: "no_balance", message: "The Desearch account has no balance left." });
        }
        return json(502, { error: "desearch_unavailable", message: "Desearch could not be reached. Try again." });
    }
    return json(200, {
        record: { type: kind === "companies" ? "company" : "contact", label: queries.label },
        query: { web: queries.web, x: queries.x },
        web: web.ok ? web.items : [],
        x: x.ok ? x.items : [],
        errors,
    });
}

function uninstallPortalIds(body: string): string[] {
    const parsed = readJson<unknown>(body);
    const events: unknown[] = Array.isArray(parsed)
        ? parsed
        : Array.isArray((parsed as { journalEvents?: unknown })?.journalEvents)
          ? ((parsed as { journalEvents: unknown[] }).journalEvents)
          : parsed && typeof parsed === "object"
            ? [parsed]
            : [];
    const ids = new Set<string>();
    for (const event of events) {
        const row = (event ?? {}) as Record<string, unknown>;
        const isUninstall =
            row.action === "APP_UNINSTALL" ||
            row.eventTypeId === UNINSTALL_EVENT_TYPE_ID ||
            row.subscriptionType === "app.uninstall";
        const portalId = String(row.portalId ?? "");
        if (isUninstall && /^\d+$/.test(portalId)) {
            ids.add(portalId);
        }
    }
    return [...ids];
}

async function handleWebhook(ctx: SignedContext): Promise<Response> {
    const store = await kv();
    let removed = 0;
    for (const portalId of uninstallPortalIds(ctx.body)) {
        if (await deletePortal(store, portalId)) {
            removed += 1;
        }
    }
    return json(200, { removed });
}

/**
 * HubSpot sends no push event on uninstall to an app without a journal
 * subscription, but it refuses the refresh token right away (BAD_REFRESH_TOKEN).
 * The sweep tries a refresh per portal and deletes the ones HubSpot refused.
 */
async function handleSweep(request: Request): Promise<Response> {
    const secret = env("CRON_SECRET");
    const presented = request.headers.get("authorization") ?? "";
    if (!secret || !sameString(presented, `Bearer ${secret}`)) {
        return json(404, { error: "Not found" });
    }
    const store = await kv();
    const index = readJson<string[]>(await store.get(INDEX_KEY)) ?? [];
    let removed = 0;
    let checked = 0;
    for (const portalId of index) {
        const record = await getPortal(store, portalId);
        if (!record) {
            await deletePortal(store, portalId);
            continue;
        }
        checked += 1;
        const result = await accessTokenFor(store, record, true);
        if (!result.ok && result.reason === "revoked") {
            removed += 1;
        }
    }
    return json(200, { checked, removed });
}

const SIGNED_ROUTES: Record<string, string[]> = {
    settings: ["GET"],
    "settings/key": ["POST", "DELETE"],
    card: ["POST"],
    webhooks: ["POST"],
};

export async function handleHubspotHttp(request: Request): Promise<Response | null> {
    const match = hubspotRoute(request);
    if (!match) {
        return null;
    }
    const { route, query } = match;
    try {
        if (route === "oauth/install" || route === "oauth/callback") {
            if (request.method !== "GET") {
                return json(405, { error: "method_not_allowed" }, { Allow: "GET" });
            }
            return route === "oauth/install" ? await handleInstall(request) : await handleCallback(request);
        }
        if (route === "debug-url") {
            // TEMPORARY (T-2300 live debug, removed in the next commit): no secrets.
            return json(200, {
                requestUrl: request.url,
                route,
                query,
                publicUri: `${publicOrigin(request)}/hubspot/${route}${query ? `?${query}` : ""}`,
                hasSig: Boolean(request.headers.get("x-hubspot-signature-v3")),
                ts: request.headers.get("x-hubspot-request-timestamp"),
            });
        }
        if (route === "sweep") {
            return await handleSweep(request);
        }
        const methods = SIGNED_ROUTES[route];
        if (!methods) {
            return json(404, { error: "Not found" });
        }
        if (!methods.includes(request.method)) {
            return json(405, { error: "method_not_allowed" }, { Allow: methods.join(", ") });
        }
        const credentials = clientCredentials();
        if (!credentials) {
            return json(503, { error: "hubspot_not_configured" });
        }
        const signed = await verifySigned(request, route, query, credentials.clientSecret);
        if (!signed.ok) {
            return signed.response;
        }
        if (route === "webhooks") {
            return await handleWebhook(signed.ctx);
        }
        const missingPortal = requirePortalId(signed.ctx);
        if (missingPortal) {
            return missingPortal;
        }
        if (route === "settings") {
            return await handleSettingsStatus(signed.ctx);
        }
        if (route === "settings/key") {
            return request.method === "POST" ? await handleKeySave(signed.ctx) : await handleKeyDelete(signed.ctx);
        }
        return await handleCard(signed.ctx);
    } catch (error) {
        if (error instanceof OAuthConfigError) {
            console.error(`hubspot: configuration error: ${error.message}`);
            return json(503, { error: "storage_unavailable" });
        }
        console.error(`hubspot: ${route} failed: ${error instanceof Error ? error.name : "error"}`);
        return json(500, { error: "internal_error" });
    }
}
