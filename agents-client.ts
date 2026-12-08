import { createHash, randomUUID } from "node:crypto";
import { fetch } from "undici";

/**
 * Calls to the agents service: saved lists, connected accounts, campaigns and
 * replies. It is a separate service behind Desearch; the person's Desearch API
 * key is exchanged once for that service's key (the console's `agents-link`
 * function) and the exchange is kept in memory for a few minutes.
 *
 * Off until both URLs are set, so a server without them registers no agent
 * tools.
 */

/** The service's page cursor for an offset: base64 of {"offset": n}, as its own next_cursor. */
export function offsetCursor(offset: number): string {
    return Buffer.from(JSON.stringify({ offset })).toString("base64");
}

export interface AgentsConfig {
    /** The console function that links a Desearch account to its agents workspace. */
    linkUrl: string;
    /** Base URL of the agents service API, up to and including `/v1`. */
    apiBase: string;
    /** Where a person tops up their Desearch balance. */
    topupUrl: string;
    /**
     * The console page that opens an account-connect link (it checks the link
     * against the signed-in person's own workspace). Null: no connect link is
     * given (the service's own link is never handed out).
     */
    connectPageUrl: string | null;
    /** The console page where a person brings a list of people they already have. */
    importPageUrl: string;
    /** The console's Contacts page (contact groups); a group's own page is `<contactsPageUrl>/<list_id>`. */
    contactsPageUrl: string;
    /** The console's Inbox; a conversation's own page is `<inboxPageUrl>/<conversation_id>`. */
    inboxPageUrl: string;
    /** The console's Campaigns page; a campaign's own page is `<campaignsPageUrl>/<campaign_id>`. */
    campaignsPageUrl: string;
    /** The console page that shows a QR code to connect WhatsApp. */
    whatsappPageUrl: string;
    /** The console page where a person signs in to Instagram to connect it (the password never reaches a chat). */
    instagramPageUrl: string;
    /** The console's billing page: the balance and what was spent. */
    billingPageUrl: string;
    /**
     * The console form where a person connects a mailbox from any provider by
     * its sending (SMTP) and receiving (IMAP) server settings. The password is
     * typed there, never in a chat.
     */
    ownMailboxPageUrl: string;
}

type QueryValue = string | number | boolean | undefined;

export type FetchLike = (
    url: string,
    init: {
        method: string;
        headers: Record<string, string>;
        body?: string;
        redirect: "error";
        signal: AbortSignal;
    }
) => Promise<{ status: number; text(): Promise<string> }>;

// One minute, so turning Agents off in the console reaches the agent tools within a minute.
const LINK_TTL_MS = 60 * 1000;
const LINK_CACHE_MAX = 1000;
const REQUEST_TIMEOUT_MS = 30_000;

function httpsUrl(raw: string | undefined): string | null {
    try {
        const url = new URL((raw ?? "").trim());
        const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
        if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
            return null;
        }
        return url.toString().replace(/\/+$/, "");
    } catch {
        return null;
    }
}

export function agentsConfig(env: NodeJS.ProcessEnv = process.env): AgentsConfig | null {
    const linkUrl = httpsUrl(env.DESEARCH_AGENTS_LINK_URL);
    const apiBase = httpsUrl(env.DESEARCH_AGENTS_API_BASE);
    if (!linkUrl || !apiBase) {
        return null;
    }
    const consoleUrl = httpsUrl(env.DESEARCH_CONSOLE_URL) ?? "https://console.desearch.ai";
    return {
        linkUrl,
        apiBase,
        topupUrl: `${consoleUrl}/billing`,
        connectPageUrl: httpsUrl(env.DESEARCH_AGENTS_CONNECT_PAGE_URL),
        importPageUrl: `${consoleUrl}/agents/import`,
        contactsPageUrl: `${consoleUrl}/contacts`,
        inboxPageUrl: `${consoleUrl}/inbox`,
        campaignsPageUrl: `${consoleUrl}/agents/campaigns`,
        whatsappPageUrl: `${consoleUrl}/agents/accounts/whatsapp`,
        instagramPageUrl: `${consoleUrl}/agents/accounts/instagram`,
        billingPageUrl: `${consoleUrl}/billing`,
        ownMailboxPageUrl: `${consoleUrl}/agents/settings#own-mailbox`,
    };
}

/** A refusal worth telling the person about, in words that are safe to show. */
export class AgentsError extends Error {
    constructor(
        readonly code: string,
        message: string,
        readonly status: number,
        readonly details?: Record<string, unknown>
    ) {
        super(message);
        this.name = "AgentsError";
    }
}

export interface AgentsLink {
    apiKey: string;
    workspaceId: string;
    organizationId: string;
}

export interface AgentsClient {
    workspaceId(): Promise<string>;
    /** Returns the `data` of the service's `{ data, meta }` envelope. */
    get(path: string, query?: Record<string, QueryValue>): Promise<unknown>;
    /** Every POST carries an idempotency key; pass one to make a retry of the same step safe. */
    post(path: string, body: Record<string, unknown>, idempotencyKey?: string): Promise<unknown>;
    /** Removes something that was never sent, such as a draft. */
    delete(path: string, query?: Record<string, QueryValue>): Promise<unknown>;
    /** Changes part of something, such as pausing a lead agent. */
    patch(path: string, body: Record<string, unknown>, idempotencyKey?: string): Promise<unknown>;
    /** Writes a whole setting, such as the daily email. */
    put(path: string, body: Record<string, unknown>, idempotencyKey?: string): Promise<unknown>;
    /** A list route's items with the total the service reports (null when it does not say). */
    page(path: string, query?: Record<string, QueryValue>): Promise<{ items: unknown[]; total: number | null }>;
}

interface CachedLink {
    link: AgentsLink;
    expiresAt: number;
}

const linkCache = new Map<string, CachedLink>();

export function resetAgentsLinkCacheForTests(): void {
    linkCache.clear();
}

function cacheKey(desearchApiKey: string, config: AgentsConfig): string {
    return createHash("sha256").update(`${config.linkUrl}\n${desearchApiKey}`).digest("hex");
}

function remember(key: string, link: AgentsLink): void {
    if (linkCache.size >= LINK_CACHE_MAX) {
        const oldest = linkCache.keys().next().value;
        if (oldest !== undefined) {
            linkCache.delete(oldest);
        }
    }
    linkCache.set(key, { link, expiresAt: Date.now() + LINK_TTL_MS });
}

function parseJson(text: string): Record<string, unknown> | null {
    try {
        const parsed: unknown = JSON.parse(text);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : null;
    } catch {
        return null;
    }
}

const UNAVAILABLE = "Desearch Agents is not available right now. Try again in a moment.";

/**
 * The console's Agents switch hides Agents: agents-link answers 403 {"error":"agents_unavailable","message":…}
 * (console A1, 12-05), and the engine passes on agents-fund's same refusal. Told apart from other 403s by the code,
 * never the status. Every agent tool then says AGENTS_OFF in plain words. The other codes are spare spellings.
 */
export const AGENTS_OFF_CODE = "agents_unavailable";
const AGENTS_OFF_CODES = new Set([AGENTS_OFF_CODE, "agents_off", "agents_not_available", "agents_hidden", "agents_disabled"]);
/** Always these words (S1, 12-05): the console's own text is never shown. */
export const AGENTS_OFF = "Desearch Agents isn't available right now.";

function agentsOff(status: number): AgentsError {
    return new AgentsError(AGENTS_OFF_CODE, AGENTS_OFF, status || 403);
}

export function createAgentsClient(
    desearchApiKey: string,
    config: AgentsConfig,
    fetchImpl: FetchLike = fetch as unknown as FetchLike
): AgentsClient {
    const key = cacheKey(desearchApiKey, config);

    async function send(url: string, method: string, headers: Record<string, string>, body?: string) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
        try {
            const response = await fetchImpl(url, {
                method,
                headers,
                ...(body === undefined ? {} : { body }),
                // A redirect would carry a key to another host.
                redirect: "error",
                signal: controller.signal,
            });
            return { status: response.status, json: parseJson(await response.text()) };
        } catch {
            throw new AgentsError("unavailable", UNAVAILABLE, 503);
        } finally {
            clearTimeout(timer);
        }
    }

    async function link(refresh: boolean): Promise<AgentsLink> {
        const cached = linkCache.get(key);
        if (!refresh && cached && cached.expiresAt > Date.now()) {
            return cached.link;
        }
        const { status, json } = await send(
            config.linkUrl,
            "POST",
            { Authorization: `Bearer ${desearchApiKey}`, "Content-Type": "application/json" },
            JSON.stringify(refresh ? { refresh: true } : {})
        );
        if (status === 200 && json) {
            const apiKey = typeof json.api_key === "string" ? json.api_key : "";
            const workspaceId = typeof json.workspace_id === "string" ? json.workspace_id : "";
            const organizationId = typeof json.organization_id === "string" ? json.organization_id : "";
            if (apiKey && workspaceId) {
                const made = { apiKey, workspaceId, organizationId };
                remember(key, made);
                return made;
            }
        }
        linkCache.delete(key);
        const error = json?.error && typeof json.error === "object" ? (json.error as Record<string, unknown>) : null;
        const code = typeof json?.error === "string" ? json.error : typeof error?.code === "string" ? error.code : "";
        if (AGENTS_OFF_CODES.has(code)) {
            // Checked before the 403 below: Agents is hidden for this account, it is not a sign-in problem.
            throw agentsOff(status);
        }
        if (status === 401) {
            throw new AgentsError("unauthorized", "Desearch could not verify this account. Connect Desearch again.", 401);
        }
        if (status === 403 || code === "sign_in_required") {
            // A pasted API key does not carry the power to send from the person's accounts.
            throw new AgentsError(
                "sign_in_required",
                'Agents need the Desearch sign-in. Remove Desearch from this app, add it again and choose "Continue with Desearch" instead of pasting an API key.',
                403
            );
        }
        if (code === "conflict") {
            throw new AgentsError(
                "conflict",
                "This email already has an agents workspace under another Desearch account. Contact Desearch support to move it.",
                409
            );
        }
        if (code === "no_company") {
            throw new AgentsError("no_company", "This Desearch account is not set up yet. Open the Desearch console once, then try again.", 409);
        }
        throw new AgentsError("unavailable", UNAVAILABLE, 503);
    }

    /** Turns a refusal into words for the person. Text from a 5xx is never passed on. */
    function refusal(status: number, json: Record<string, unknown> | null): AgentsError {
        const error = json?.error && typeof json.error === "object" ? (json.error as Record<string, unknown>) : {};
        const code = typeof error.code === "string" ? error.code : `http_${status}`;
        const details =
            error.details && typeof error.details === "object" ? (error.details as Record<string, unknown>) : undefined;
        // Before the balance answer: Agents off is never "top up", whatever the status.
        if (AGENTS_OFF_CODES.has(code)) {
            return agentsOff(status);
        }
        if (status === 402) {
            return new AgentsError(
                code,
                `Your Desearch balance is too low for this step (${code}). Top up at ${config.topupUrl} and try again.`,
                status,
                details
            );
        }
        if (status >= 500) {
            return new AgentsError(code, UNAVAILABLE, status);
        }
        const said = typeof error.message === "string" && error.message.trim() ? error.message.trim() : "The request was refused.";
        return new AgentsError(code, `${said} (${code})`, status, details);
    }

    async function call(method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", path: string, query?: Record<string, QueryValue>, body?: Record<string, unknown>, idempotencyKey?: string, whole = false) {
        const url = new URL(`${config.apiBase}${path}`);
        for (const [name, value] of Object.entries(query ?? {})) {
            if (value !== undefined) {
                url.searchParams.set(name, String(value));
            }
        }
        // Every write carries a key, so a repeat of the same request is answered once.
        const idempotency = method === "GET" ? undefined : idempotencyKey ?? randomUUID();
        const hasBody = method === "POST" || method === "PATCH" || method === "PUT";
        const attempt = async (current: AgentsLink) =>
            send(
                url.toString(),
                method,
                {
                    Authorization: `Bearer ${current.apiKey}`,
                    Accept: "application/json",
                    ...(hasBody ? { "Content-Type": "application/json" } : {}),
                    ...(idempotency ? { "Idempotency-Key": idempotency } : {}),
                },
                hasBody ? JSON.stringify(body ?? {}) : undefined
            );
        let result = await attempt(await link(false));
        if (result.status === 401) {
            // The stored key stopped working: ask for a new one, once.
            result = await attempt(await link(true));
        }
        if (result.status >= 200 && result.status < 300 && result.json) {
            return whole ? result.json : result.json.data ?? result.json;
        }
        const refused = refusal(result.status, result.json);
        if (refused.code === AGENTS_OFF_CODE) {
            // The service passed on the console's Agents switch: the kept key is dropped at once, so the next
            // call asks the console again instead of using it for up to a minute (review B8 I2).
            linkCache.delete(key);
        }
        throw refused;
    }

    return {
        async workspaceId() {
            return (await link(false)).workspaceId;
        },
        get: (path, query) => call("GET", path, query),
        post: (path, body, idempotencyKey) => call("POST", path, undefined, body, idempotencyKey),
        delete: (path, query) => call("DELETE", path, query),
        patch: (path, body, idempotencyKey) => call("PATCH", path, undefined, body, idempotencyKey),
        put: (path, body, idempotencyKey) => call("PUT", path, undefined, body, idempotencyKey),
        async page(path, query) {
            // The service pages with its cursor (base64 of {"offset": n}) and reads no offset: round 4, seven pages
            // of agent-contacts were the same 50 people. An offset is sent as that cursor too.
            const offset = Number(query?.offset ?? 0);
            const paged = Number.isInteger(offset) && offset > 0 ? { ...query, cursor: offsetCursor(offset) } : query;
            const envelope = (await call("GET", path, paged, undefined, undefined, true)) as Record<string, unknown>;
            const items = Array.isArray(envelope.data) ? envelope.data : [];
            const meta = envelope.meta && typeof envelope.meta === "object" ? (envelope.meta as Record<string, unknown>) : {};
            const total = typeof meta.total === "number" && Number.isFinite(meta.total) ? meta.total : null;
            return { items, total };
        },
    };
}
