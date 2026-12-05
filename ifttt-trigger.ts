import { createHash } from "node:crypto";
import { isIP } from "node:net";

/**
 * "New web search result" polling trigger for IFTTT.
 *
 * Ported from the reviewed local adapter (T-2085, desearch-ifttt-service
 * 7e2daddaad96e00eb1174560dd5b5daaa9500a73), with its SQLite timeline moved to
 * the OAuth key-value store (Redis on Vercel) so it works across instances:
 *
 * - The first successful check of a stream (account + trigger identity + query)
 *   is a silent baseline. Results first seen on later checks become events.
 * - At most one search attempt per stream per 60 seconds, across instances and
 *   after a failure (a store counter is the claim).
 * - A failed search returns 503 and leaves the baseline and events unchanged.
 * - Event ids and first-seen timestamps are stable, newest first, so IFTTT can
 *   deduplicate replays.
 * - The search runs with the connected user's own Desearch key, one page,
 *   8 s deadline, no retry.
 */

export const TRIGGER_SLUG = "new_web_search_result";
export const SAMPLE_QUERY = "example reference pages";
export const MIN_POLL_MS = 60_000;
export const PAGE_SIZE = 20;
/**
 * /web often takes 3-4 s, so 4 s (the T-2085 local value) timed out real checks
 * that still bill the user's key. 8 s (Mirian, T-2087 review 2026-12-03).
 */
export const SEARCH_TIMEOUT_MS = 8_000;
export const MAX_EVENTS = 50;
const MAX_SEEN = 1_000;
const MAX_QUERY_CHARS = 256;
const MAX_RESPONSE_BYTES = 512 * 1024;
const STATE_TTL_SEC = 60 * 60 * 24 * 30;
const KEY_PREFIX = "desearch:ifttt:";

const SAMPLE_ROWS = ["one", "two", "three"].map((word) => ({
    title: `Reference page ${word}`,
    link: `https://example.com/reference/${word}`,
}));

const TEXT_ENTITIES = new Map([
    ["amp", "&"], ["quot", '"'], ["apos", "'"], ["lt", "<"], ["gt", ">"], ["nbsp", " "],
]);

export class SearchUnavailable extends Error {
    constructor() {
        super("Web Search is temporarily unavailable.");
        this.name = "SearchUnavailable";
    }
}

export class TriggerRequestError extends Error {
    constructor(readonly status: number, message: string) {
        super(message);
        this.name = "TriggerRequestError";
    }
}

export interface TriggerKv {
    get(key: string): Promise<string | null>;
    set(key: string, value: string, ttlSec: number): Promise<void>;
    del(key: string): Promise<void>;
    increment(key: string, ttlSec: number): Promise<number>;
}

export interface TriggerEvent {
    title: string;
    link: string;
    meta: { id: string; timestamp: number };
}

interface StreamState {
    attempt: number;
    healthy: boolean;
    baselined: boolean;
    seen: string[];
    events: TriggerEvent[];
}

export interface TriggerAccount {
    /** Stable account id (the HMAC user id from user/info). */
    id: string;
    /** True for the token minted by test/setup: the sample query uses seeded rows. */
    sample: boolean;
    search(query: string): Promise<unknown[]>;
}

export interface TriggerInput {
    query: string;
    identity: string | undefined;
    limit: number;
}

const digest = (value: string): string => createHash("sha256").update(value).digest("hex");

export function validIdentity(value: unknown): value is string {
    return typeof value === "string" && value.length > 0 && value.length <= 256 && !/[\p{C}\s/\\?#]/u.test(value);
}

/** Only `triggerFields.query` is read; other members are ignored. */
export function readTriggerBody(body: unknown): TriggerInput {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw new TriggerRequestError(400, "Send a JSON object.");
    }
    const record = body as Record<string, unknown>;
    const fields = record.triggerFields;
    const raw = fields && typeof fields === "object" ? (fields as Record<string, unknown>).query : undefined;
    const query = typeof raw === "string" ? raw.trim() : "";
    if (!query || [...query].length > MAX_QUERY_CHARS || /\p{Cc}/u.test(query)) {
        throw new TriggerRequestError(400, "Provide a search query of 1 to 256 characters.");
    }
    const identity = record.trigger_identity;
    if (identity !== undefined && !validIdentity(identity)) {
        throw new TriggerRequestError(400, "The trigger identity is invalid.");
    }
    const limit = record.limit === undefined ? 50 : record.limit;
    if (!Number.isInteger(limit) || (limit as number) < 0 || (limit as number) > 2_147_483_647) {
        throw new TriggerRequestError(400, "The limit must be a nonnegative 32-bit integer.");
    }
    return { query, identity: identity as string | undefined, limit: limit as number };
}

/** Plain-text title and a public HTTPS link, or null to skip the row. */
export function resultIngredients(row: unknown): { title: string; link: string } | null {
    const record = row as { link?: unknown; title?: unknown } | null;
    if (
        typeof record?.link !== "string" ||
        record.link.length > 2048 ||
        !/^https:\/\//i.test(record.link) ||
        /[\p{C}\s\\]/u.test(record.link)
    ) {
        return null;
    }
    let link: URL;
    try {
        link = new URL(record.link);
    } catch {
        return null;
    }
    const authority = record.link.slice("https://".length).split(/[/?#]/, 1)[0];
    const host = link.hostname.replace(/\.$/, "");
    if (
        !authority ||
        link.protocol !== "https:" ||
        authority.includes("@") ||
        link.port ||
        !host.includes(".") ||
        isIP(host) ||
        link.hostname.startsWith("[") ||
        /\.(localhost|local|internal|home|lan|onion|invalid)$/i.test(host) ||
        host.endsWith(".home.arpa")
    ) {
        return null;
    }
    link.hostname = host;
    link.hash = "";
    if (link.href.length > 2048) {
        return null;
    }
    // Ingredients may be interpolated into markup by an Applet action.
    const decoded =
        typeof record.title === "string"
            ? record.title.replace(/&(amp|quot|apos|lt|gt|nbsp);/g, (_, name: string) => TEXT_ENTITIES.get(name) ?? "")
            : "";
    const title = decoded
        .replace(/<[^<>]*>/g, " ")
        .replace(/[<>\p{C}]/gu, " ")
        .replace(/&(?=#?\w+;)/g, " ")
        .replace(/\s+/gu, " ")
        .trim();
    return { title: [...title].slice(0, 300).join("") || "Untitled result", link: link.href };
}

/**
 * GET /web with the user's key: one page, 4 s deadline, no retry. Any non-200,
 * oversized or malformed answer is SearchUnavailable; upstream bodies and
 * transport details are never surfaced. Rows that echo the key are dropped.
 */
export async function searchWeb(
    query: string,
    apiKey: string,
    fetchImpl: typeof fetch = fetch,
    timeoutMs: number = SEARCH_TIMEOUT_MS
): Promise<unknown[]> {
    if (!apiKey) {
        throw new SearchUnavailable();
    }
    const base = (process.env.DESEARCH_API_BASE ?? "https://api.desearch.ai").replace(/\/+$/, "");
    const url = new URL("/web", base);
    url.searchParams.set("query", query);
    url.searchParams.set("start", "0");
    let response: Response;
    try {
        response = await fetchImpl(url, {
            method: "GET",
            headers: { Authorization: apiKey, Accept: "application/json" },
            signal: AbortSignal.timeout(timeoutMs),
        });
    } catch {
        throw new SearchUnavailable();
    }
    try {
        if (response.status !== 200 || !response.body) {
            throw new SearchUnavailable();
        }
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > MAX_RESPONSE_BYTES) {
                await reader.cancel().catch(() => undefined);
                throw new SearchUnavailable();
            }
            chunks.push(value);
        }
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { data?: unknown };
        if (!Array.isArray(body?.data)) {
            throw new SearchUnavailable();
        }
        const encoded = encodeURIComponent(apiKey);
        return body.data.slice(0, PAGE_SIZE).filter((row) => {
            const record = row as { link?: unknown; title?: unknown } | null;
            return ![record?.link, record?.title].some(
                (value) => typeof value === "string" && (value.includes(apiKey) || value.includes(encoded))
            );
        });
    } catch {
        await response.body?.cancel().catch(() => undefined);
        throw new SearchUnavailable();
    }
}

function streamKeys(account: TriggerAccount, input: TriggerInput) {
    const owner = digest(account.id);
    const identity = input.identity ? digest(input.identity) : "";
    const query = digest(input.query);
    const stream = `${KEY_PREFIX}stream:${owner}:${identity}:${query}`;
    return {
        parts: [owner, identity, query],
        stream,
        claim: `${KEY_PREFIX}claim:${owner}:${identity}:${query}`,
        index: `${KEY_PREFIX}identity:${owner}:${identity}`,
    };
}

function readState(raw: string | null): StreamState | null {
    if (!raw) return null;
    try {
        const state = JSON.parse(raw) as StreamState;
        return state && Array.isArray(state.events) && Array.isArray(state.seen) ? state : null;
    } catch {
        return null;
    }
}

async function rememberStream(kv: TriggerKv, indexKey: string, streamKey: string): Promise<void> {
    let list: string[] = [];
    try {
        const parsed = JSON.parse((await kv.get(indexKey)) ?? "[]");
        list = Array.isArray(parsed) ? parsed.filter((entry) => typeof entry === "string") : [];
    } catch {
        list = [];
    }
    if (!list.includes(streamKey)) {
        list.push(streamKey);
    }
    await kv.set(indexKey, JSON.stringify(list.slice(-200)), STATE_TTL_SEC);
}

export async function pollTrigger(
    kv: TriggerKv,
    account: TriggerAccount,
    input: TriggerInput,
    now: () => number = Date.now
): Promise<TriggerEvent[]> {
    const keys = streamKeys(account, input);
    const started = now();
    const claimed = (await kv.increment(keys.claim, Math.ceil(MIN_POLL_MS / 1000))) === 1;
    if (claimed) {
        await attempt(kv, account, input, keys, started, now);
    }
    const state = readState(await kv.get(keys.stream));
    if (!state?.healthy) {
        throw new SearchUnavailable();
    }
    return state.events.slice(0, input.limit);
}

async function attempt(
    kv: TriggerKv,
    account: TriggerAccount,
    input: TriggerInput,
    keys: ReturnType<typeof streamKeys>,
    started: number,
    now: () => number
): Promise<void> {
    const before = readState(await kv.get(keys.stream)) ?? {
        attempt: 0,
        healthy: false,
        baselined: false,
        seen: [],
        events: [],
    };
    // Mark this attempt so a trigger identity DELETE during the search
    // (which removes the stream) makes the result below a no-op.
    await kv.set(keys.stream, JSON.stringify({ ...before, attempt: started }), STATE_TTL_SEC);
    await rememberStream(kv, keys.index, keys.stream);

    const sample = account.sample && input.query === SAMPLE_QUERY;
    let rows: unknown[] | null = null;
    try {
        rows = sample ? SAMPLE_ROWS : await account.search(input.query);
    } catch {
        rows = null;
    }
    const current = readState(await kv.get(keys.stream));
    if (!current || current.attempt !== started) {
        return;
    }
    if (!rows) {
        await kv.set(keys.stream, JSON.stringify({ ...current, healthy: false }), STATE_TTL_SEC);
        return;
    }
    const timestamp = Math.floor(now() / 1000);
    const seen = new Set(current.seen);
    const fresh: TriggerEvent[] = [];
    for (const row of rows.slice(0, PAGE_SIZE)) {
        const ingredients = resultIngredients(row);
        if (!ingredients) continue;
        const id = digest(JSON.stringify([...keys.parts, ingredients.link]));
        if (seen.has(id)) continue;
        seen.add(id);
        if (current.baselined || sample) {
            fresh.push({ title: ingredients.title, link: ingredients.link, meta: { id, timestamp } });
        }
    }
    // Same timestamp within one check: keep a stable order by id.
    fresh.sort((a, b) => (a.meta.id < b.meta.id ? -1 : 1));
    const next: StreamState = {
        attempt: started,
        healthy: true,
        baselined: true,
        seen: [...seen].slice(-MAX_SEEN),
        events: [...fresh, ...current.events].slice(0, MAX_EVENTS),
    };
    await kv.set(keys.stream, JSON.stringify(next), STATE_TTL_SEC);
}

/** DELETE .../trigger_identity/<id>: drop every stream of that Applet trigger. */
export async function forgetIdentity(kv: TriggerKv, accountId: string, identity: string): Promise<void> {
    const indexKey = `${KEY_PREFIX}identity:${digest(accountId)}:${digest(identity)}`;
    let list: string[] = [];
    try {
        const parsed = JSON.parse((await kv.get(indexKey)) ?? "[]");
        list = Array.isArray(parsed) ? parsed.filter((entry) => typeof entry === "string") : [];
    } catch {
        list = [];
    }
    await Promise.all([
        ...list.map((key) => kv.del(key)),
        ...list.map((key) => kv.del(key.replace(`${KEY_PREFIX}stream:`, `${KEY_PREFIX}claim:`))),
        kv.del(indexKey),
    ]);
}
