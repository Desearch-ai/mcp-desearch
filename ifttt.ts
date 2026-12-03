import { createHmac } from "node:crypto";
import { ACCESS_TOKEN_PREFIX, encryptionKey, randomToken } from "./oauth/crypto.js";
import { iftttClientConfig, secretsEqual } from "./oauth/ifttt-client.js";
import { canonicalResource, grantedScope, resourcesMatch } from "./oauth/metadata.js";
import { accessTtlSec, getOAuthStore, OAuthConfigError } from "./oauth/store.js";
import {
    forgetIdentity,
    pollTrigger,
    readTriggerBody,
    SAMPLE_QUERY,
    SearchUnavailable,
    searchWeb,
    TRIGGER_SLUG,
    TriggerRequestError,
    validIdentity,
} from "./ifttt-trigger.js";

/**
 * IFTTT Service API endpoints under /ifttt/v1/.
 *
 * - status and test/setup: authenticated with the IFTTT-Service-Key header.
 * - user/info (and triggers): Bearer access token issued to the IFTTT OAuth
 *   client. The token maps to the user's own sealed Desearch API key; the key
 *   never appears in a response, error or log line.
 *
 * Disabled (404) unless IFTTT_SERVICE_KEY is set, so a deployment without the
 * IFTTT env behaves exactly as before.
 */

export const IFTTT_PREFIX = "/ifttt/v1";
const REWRITTEN_PATH = "/api/ifttt";
const PATH_PARAM = "ifttt_path";
const SUBPATH_PATTERN = /^[a-z0-9_/]{1,100}$/;
const TRIGGER_PATH = `triggers/${TRIGGER_SLUG}`;
const IDENTITY_PATH = `${TRIGGER_PATH}/trigger_identity/`;
const MAX_BODY_BYTES = 16 * 1024;

function iftttJson(status: number, body: unknown, extraHeaders: Record<string, string> = {}): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            ...extraHeaders,
        },
    });
}

function iftttError(status: number, message: string, extraHeaders: Record<string, string> = {}): Response {
    return iftttJson(status, { errors: [{ message }] }, extraHeaders);
}

function serviceKey(): string {
    return process.env.IFTTT_SERVICE_KEY?.trim() ?? "";
}

/**
 * `/ifttt/v1/<sub>` directly, or `/api/ifttt?ifttt_path=<sub>` after the
 * vercel.json rewrite. Returns the sub-path ("status", "user/info", ...) or null.
 */
export function iftttSubpath(url: URL): string | null {
    let sub: string | null = null;
    const pathname = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;
    if (pathname.startsWith(IFTTT_PREFIX + "/")) {
        sub = pathname.slice(IFTTT_PREFIX.length + 1);
    } else if (pathname === REWRITTEN_PATH) {
        sub = (url.searchParams.get(PATH_PARAM) ?? "").replace(/^\/+|\/+$/g, "");
    }
    if (sub === null) {
        return null;
    }
    if (sub.startsWith(IDENTITY_PATH) && sub.length > IDENTITY_PATH.length && sub.length <= IDENTITY_PATH.length + 800) {
        return sub;
    }
    return SUBPATH_PATTERN.test(sub) ? sub : "";
}

export function isIftttPath(url: URL): boolean {
    return iftttSubpath(url) !== null;
}

function serviceKeyOk(request: Request): boolean {
    const expected = serviceKey();
    const presented = request.headers.get("ifttt-service-key") ?? "";
    return Boolean(expected) && secretsEqual(presented, expected);
}

/** Stable, non-reversible user id for one Desearch API key. */
export function iftttUserId(apiKey: string): string {
    return createHmac("sha256", encryptionKey()).update("ifttt-user-id:" + apiKey).digest("hex").slice(0, 32);
}

type BearerResult = { ok: true; apiKey: string; sample: boolean } | { ok: false; response: Response };

async function bearerApiKey(request: Request): Promise<BearerResult> {
    const unauthorized = (message: string): BearerResult => ({
        ok: false,
        response: iftttError(401, message, { "WWW-Authenticate": 'Bearer realm="Desearch", error="invalid_token"' }),
    });
    const header = request.headers.get("authorization")?.trim() ?? "";
    const match = /^bearer\s+(\S+)$/i.exec(header);
    if (!match) {
        return unauthorized("Missing access token.");
    }
    const token = match[1];
    const config = iftttClientConfig();
    if (!config || !token.startsWith(ACCESS_TOKEN_PREFIX)) {
        return unauthorized("The access token is invalid or expired.");
    }
    const store = await getOAuthStore();
    const record = await store.getAccess(token);
    if (
        !record ||
        record.clientId !== config.clientId ||
        !resourcesMatch(record.resource, canonicalResource(request)) ||
        (await store.isFamilyRevoked(record.familyId))
    ) {
        return unauthorized("The access token is invalid or expired.");
    }
    const apiKey = store.readApiKey(record.apiKeyCiphertext);
    if (!apiKey) {
        return unauthorized("The access token is invalid or expired.");
    }
    return { ok: true, apiKey, sample: record.iftttSample === true };
}

async function testSetup(request: Request): Promise<Response> {
    const config = iftttClientConfig();
    const testKey = process.env.IFTTT_TEST_API_KEY?.trim() ?? "";
    if (!config || !testKey) {
        return iftttError(503, "Endpoint testing is not configured on this server.");
    }
    // One short-lived access token for IFTTT's endpoint tests, bound to the
    // test account's key exactly like a token from the OAuth flow.
    const store = await getOAuthStore();
    const accessToken = randomToken(ACCESS_TOKEN_PREFIX, 32);
    await store.saveAccess(accessToken, {
        clientId: config.clientId,
        resource: canonicalResource(request),
        scope: grantedScope(""),
        apiKeyCiphertext: store.sealApiKey(testKey),
        expiresAt: Date.now() + accessTtlSec() * 1000,
        familyId: randomToken("", 16),
        iftttSample: true,
    });
    return iftttJson(200, {
        data: {
            accessToken,
            samples: { triggers: { [TRIGGER_SLUG]: { query: SAMPLE_QUERY } } },
        },
    });
}

async function userInfo(request: Request): Promise<Response> {
    const auth = await bearerApiKey(request);
    if (!auth.ok) {
        return auth.response;
    }
    const id = iftttUserId(auth.apiKey);
    return iftttJson(200, {
        data: {
            id,
            name: `Desearch account ${id.slice(0, 8)}`,
            url: "https://console.desearch.ai",
        },
    });
}

async function readJsonObject(request: Request): Promise<unknown> {
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) {
        throw new TriggerRequestError(400, "Send a JSON request body.");
    }
    const text = await request.text();
    if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) {
        throw new TriggerRequestError(400, "The request is too large.");
    }
    try {
        return JSON.parse(text);
    } catch {
        throw new TriggerRequestError(400, "Send a JSON object.");
    }
}

/**
 * Trigger state owner. A test/setup token gets its own namespace, so its
 * seeded sample, polling claims and identity deletes never touch the state
 * of a real connection made with the same Desearch key, and the reverse.
 */
function triggerAccountId(auth: { apiKey: string; sample: boolean }): string {
    const id = iftttUserId(auth.apiKey);
    return auth.sample ? `ifttt-test-setup:${id}` : id;
}

async function trigger(request: Request): Promise<Response> {
    const auth = await bearerApiKey(request);
    if (!auth.ok) {
        return auth.response;
    }
    const input = readTriggerBody(await readJsonObject(request));
    const store = await getOAuthStore();
    const apiKey = auth.apiKey;
    const data = await pollTrigger(store.triggerKv(), {
        id: triggerAccountId(auth),
        sample: auth.sample,
        search: (query) => searchWeb(query, apiKey),
    }, input);
    return iftttJson(200, { data });
}

async function deleteIdentity(request: Request, encoded: string): Promise<Response> {
    const auth = await bearerApiKey(request);
    if (!auth.ok) {
        return auth.response;
    }
    let identity: string;
    try {
        identity = decodeURIComponent(encoded);
    } catch {
        throw new TriggerRequestError(400, "The trigger identity is invalid.");
    }
    if (!validIdentity(identity)) {
        throw new TriggerRequestError(400, "The trigger identity is invalid.");
    }
    const store = await getOAuthStore();
    await forgetIdentity(store.triggerKv(), triggerAccountId(auth), identity);
    return new Response(null, {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    });
}

export async function handleIftttHttp(request: Request): Promise<Response | null> {
    const url = new URL(request.url);
    const sub = iftttSubpath(url);
    if (sub === null) {
        return null;
    }
    if (!serviceKey()) {
        return iftttError(404, "Not found.");
    }
    try {
        if (sub === "status") {
            if (request.method !== "GET" && request.method !== "HEAD") {
                return iftttError(405, "Method not allowed.", { Allow: "GET" });
            }
            if (!serviceKeyOk(request)) {
                return iftttError(401, "Invalid service key.");
            }
            await getOAuthStore();
            return new Response(null, { status: 200, headers: { "Cache-Control": "no-store" } });
        }
        if (sub === "test/setup") {
            if (request.method !== "POST") {
                return iftttError(405, "Method not allowed.", { Allow: "POST" });
            }
            if (!serviceKeyOk(request)) {
                return iftttError(401, "Invalid service key.");
            }
            return await testSetup(request);
        }
        if (sub === TRIGGER_PATH) {
            if (request.method !== "POST") {
                return iftttError(405, "Method not allowed.", { Allow: "POST" });
            }
            return await trigger(request);
        }
        if (sub.startsWith(IDENTITY_PATH)) {
            if (request.method !== "DELETE") {
                return iftttError(405, "Method not allowed.", { Allow: "DELETE" });
            }
            return await deleteIdentity(request, sub.slice(IDENTITY_PATH.length));
        }
        if (sub === "user/info") {
            if (request.method !== "GET") {
                return iftttError(405, "Method not allowed.", { Allow: "GET" });
            }
            return await userInfo(request);
        }
        return iftttError(404, "Not found.");
    } catch (error) {
        if (error instanceof TriggerRequestError) {
            return iftttError(error.status, error.message);
        }
        if (error instanceof SearchUnavailable) {
            return iftttError(503, error.message);
        }
        if (error instanceof OAuthConfigError) {
            return iftttError(503, "The service is temporarily unavailable.");
        }
        console.error(`IFTTT handler error: ${error instanceof Error ? error.name : "unknown error"}`);
        return iftttError(500, "Something went wrong. Try again later.");
    }
}
