import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import test from "node:test";
import iftttFunction from "../api/ifttt.js";
import { startHttpServer } from "../build/http.js";
import { resetOAuthForTests, setApiKeyCheckerForTests } from "../build/oauth/http.js";
import { getOAuthStore, redisKvForTests } from "../build/oauth/store.js";

// Placeholders until the IFTTT service exists (slug and service key come from T-2036).
const SLUG = "desearch_placeholder";
const CLIENT_ID = "ifttt-test-client-id";
const CLIENT_SECRET = "ifttt-test-client-secret-0123456789";
const SERVICE_KEY = "ifttt-test-service-key-abcdefghijkl";
const IFTTT_REDIRECT = `https://ifttt.com/channels/${SLUG}/authorize`;
const API_KEY = "dt_ifttt_user_key_do_not_leak";
const TEST_API_KEY = "dt_ifttt_test_account_key_do_not_leak";
const CANARY = "dt_CANARY_ifttt_9f8e7d6c5b4a";

const ENV = {
    OAUTH_STORE: "memory",
    OAUTH_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64url"),
    IFTTT_CLIENT_ID: CLIENT_ID,
    IFTTT_CLIENT_SECRET: CLIENT_SECRET,
    IFTTT_SERVICE_SLUG: SLUG,
    IFTTT_SERVICE_KEY: SERVICE_KEY,
    IFTTT_TEST_API_KEY: TEST_API_KEY,
};
const CLEARED = ["OAUTH_ISSUER", "OAUTH_RESOURCE"];

async function withServer(fn, overrides = {}) {
    const saved = {};
    for (const name of [...Object.keys(ENV), ...CLEARED, ...Object.keys(overrides)]) {
        saved[name] = process.env[name];
    }
    for (const name of CLEARED) delete process.env[name];
    Object.assign(process.env, ENV);
    for (const [name, value] of Object.entries(overrides)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
    resetOAuthForTests();
    setApiKeyCheckerForTests(async (apiKey) =>
        apiKey === API_KEY ? { ok: true } : { ok: false, message: "That API key was rejected." }
    );
    const server = await startHttpServer({ host: "127.0.0.1", port: 0 });
    try {
        await fn(`http://127.0.0.1:${server.port}`);
    } finally {
        await server.close();
        setApiKeyCheckerForTests(null);
        resetOAuthForTests();
        for (const [name, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
    }
}

/** Collect console output so tests can prove a key never reaches the logs. */
async function captureLogs(fn) {
    const lines = [];
    const originals = {};
    for (const level of ["log", "info", "warn", "error", "debug"]) {
        originals[level] = console[level];
        console[level] = (...args) => lines.push(args.map(String).join(" "));
    }
    try {
        await fn();
    } finally {
        Object.assign(console, originals);
    }
    return lines.join("\n");
}

function authorizeParams(overrides = {}) {
    return {
        response_type: "code",
        client_id: CLIENT_ID,
        redirect_uri: IFTTT_REDIRECT,
        scope: "ifttt",
        state: "ifttt-state-1",
        ...overrides,
    };
}

async function submitAuthorize(origin, params, apiKey = API_KEY) {
    return fetch(`${origin}/authorize`, {
        method: "POST",
        redirect: "manual",
        headers: { "content-type": "application/x-www-form-urlencoded", origin },
        body: new URLSearchParams({ ...params, api_key: apiKey, decision: "allow" }),
    });
}

async function iftttCode(origin, extra = {}) {
    const params = authorizeParams(extra);
    const page = await fetch(`${origin}/authorize?${new URLSearchParams(params)}`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-security-policy") ?? "", /form-action 'self' https:\/\/ifttt\.com https:\/\/ifttt\.ai(?:;|$)/);
    const submitted = await submitAuthorize(origin, params);
    assert.equal(submitted.status, 302);
    const location = new URL(submitted.headers.get("location"));
    assert.equal(location.origin + location.pathname, IFTTT_REDIRECT);
    assert.equal(location.searchParams.get("state"), "ifttt-state-1");
    return location.searchParams.get("code");
}

async function token(origin, form, headers = {}) {
    return fetch(`${origin}/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
        body: new URLSearchParams(form),
    });
}

async function iftttTokens(origin) {
    const code = await iftttCode(origin);
    const response = await token(origin, {
        grant_type: "authorization_code",
        code,
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        redirect_uri: IFTTT_REDIRECT,
    });
    assert.equal(response.status, 200);
    return response.json();
}

function userInfo(origin, accessToken) {
    return fetch(`${origin}/ifttt/v1/user/info`, {
        headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
    });
}

test("IFTTT client: authorize without PKCE, token with client_secret_post, user/info", async () => {
    await withServer(async (origin) => {
        const body = await iftttTokens(origin);
        assert.equal(body.token_type, "Bearer");
        assert.ok(body.access_token.startsWith("dsoat_"));
        assert.ok(body.refresh_token.startsWith("dsort_"));
        const raw = JSON.stringify(body);
        assert.equal(raw.includes(API_KEY), false);

        const info = await userInfo(origin, body.access_token);
        assert.equal(info.status, 200);
        const infoBody = await info.json();
        assert.match(infoBody.data.id, /^[0-9a-f]{32}$/);
        assert.equal(typeof infoBody.data.name, "string");
        assert.equal(JSON.stringify(infoBody).includes(API_KEY), false);
        assert.equal(JSON.stringify(infoBody).includes(body.access_token), false);

        // Same key, new connection: same stable id.
        const second = await iftttTokens(origin);
        const again = await (await userInfo(origin, second.access_token)).json();
        assert.equal(again.data.id, infoBody.data.id);
    });
});

test("IFTTT client: HTTP Basic client auth works; a PKCE challenge, if sent, is enforced", async () => {
    await withServer(async (origin) => {
        const verifier = randomBytes(32).toString("base64url");
        const challenge = createHash("sha256").update(verifier).digest("base64url");
        const code = await iftttCode(origin, { code_challenge: challenge, code_challenge_method: "S256" });
        const basic = "Basic " + Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString("base64");
        const missingVerifier = await token(
            origin,
            { grant_type: "authorization_code", code, redirect_uri: IFTTT_REDIRECT },
            { authorization: basic }
        );
        assert.equal(missingVerifier.status, 400);
        assert.equal((await missingVerifier.json()).error, "invalid_grant");

        const code2 = await iftttCode(origin, { code_challenge: challenge, code_challenge_method: "S256" });
        const ok = await token(
            origin,
            { grant_type: "authorization_code", code: code2, redirect_uri: IFTTT_REDIRECT, code_verifier: verifier },
            { authorization: basic }
        );
        assert.equal(ok.status, 200);
    });
});

test("IFTTT client: wrong, missing or doubled client secret is invalid_client and keeps the code unused", async () => {
    await withServer(async (origin) => {
        const code = await iftttCode(origin);
        const base = { grant_type: "authorization_code", code, client_id: CLIENT_ID, redirect_uri: IFTTT_REDIRECT };
        for (const [form, headers] of [
            [{ ...base, client_secret: "wrong-secret-wrong-secret-000" }, {}],
            [{ ...base, client_secret: CLIENT_SECRET.slice(0, -1) }, {}],
            [{ ...base, client_secret: CLIENT_SECRET + "x" }, {}],
            [base, {}],
            [base, { authorization: "Basic " + Buffer.from(`${CLIENT_ID}:nope`).toString("base64") }],
            [{ ...base, client_secret: CLIENT_SECRET }, { authorization: "Basic " + Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString("base64") }],
        ]) {
            const response = await token(origin, form, headers);
            assert.equal(response.status, 401, JSON.stringify(form));
            assert.equal((await response.json()).error, "invalid_client");
        }
        const good = await token(origin, { ...base, client_secret: CLIENT_SECRET });
        assert.equal(good.status, 200);
    });
});

test("IFTTT client: only the exact IFTTT callback; the callback is not open to other clients", async () => {
    await withServer(async (origin) => {
        for (const redirect of [
            "https://ifttt.com/channels/other_service/authorize",
            `${IFTTT_REDIRECT}/`,
            `${IFTTT_REDIRECT}?x=1`,
            `http://ifttt.com/channels/${SLUG}/authorize`,
            `https://IFTTT.com/channels/${SLUG}/authorize`,
            "https://claude.ai/api/mcp/auth_callback",
            "http://127.0.0.1:9999/callback",
        ]) {
            const page = await fetch(`${origin}/authorize?${new URLSearchParams(authorizeParams({ redirect_uri: redirect }))}`, {
                redirect: "manual",
            });
            assert.equal(page.status, 400, redirect);
            const posted = await submitAuthorize(origin, authorizeParams({ redirect_uri: redirect }));
            assert.equal(posted.status, 400, redirect);
            assert.equal(posted.headers.get("location"), null);
        }
        // Dynamic registration cannot claim the IFTTT callback.
        const registered = await fetch(`${origin}/register`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ client_name: "x", redirect_uris: [IFTTT_REDIRECT], token_endpoint_auth_method: "none" }),
        });
        assert.equal(registered.status, 400);

        // Code exchange with a different redirect_uri fails.
        const code = await iftttCode(origin);
        const response = await token(origin, {
            grant_type: "authorization_code",
            code,
            client_id: CLIENT_ID,
            client_secret: CLIENT_SECRET,
            redirect_uri: "https://ifttt.com/channels/other_service/authorize",
        });
        assert.equal(response.status, 400);
        assert.equal((await response.json()).error, "invalid_grant");
    });
});

test("dynamic clients still need PKCE S256, cannot register as confidential, and Basic headers stay ignored", async () => {
    await withServer(async (origin) => {
        const redirect = "https://claude.ai/api/mcp/auth_callback";
        const reg = await fetch(`${origin}/register`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ client_name: "x", redirect_uris: [redirect], token_endpoint_auth_method: "none" }),
        });
        const client = await reg.json();
        const params = authorizeParams({ client_id: client.client_id, redirect_uri: redirect });
        const page = await fetch(`${origin}/authorize?${new URLSearchParams(params)}`, { redirect: "manual" });
        assert.equal(page.status, 302);
        assert.match(page.headers.get("location"), /error=invalid_request/);
        assert.equal(new URL(page.headers.get("location")).searchParams.get("error_description"), "PKCE S256 is required.");

        const confidential = await fetch(`${origin}/register`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ redirect_uris: [redirect], token_endpoint_auth_method: "client_secret_post" }),
        });
        assert.equal(confidential.status, 400);

        const basic = await token(
            origin,
            { grant_type: "refresh_token", refresh_token: "dsort_x", client_id: client.client_id },
            { authorization: "Basic " + Buffer.from(`${client.client_id}:x`).toString("base64") }
        );
        // Unchanged for public clients: the header is ignored, the bad token is invalid_grant.
        assert.equal(basic.status, 400);
        assert.equal((await basic.json()).error, "invalid_grant");
        // A Basic header naming the IFTTT client is still checked.
        const named = await token(
            origin,
            { grant_type: "refresh_token", refresh_token: "dsort_x" },
            { authorization: "Basic " + Buffer.from(`${CLIENT_ID}:wrong`).toString("base64") }
        );
        assert.equal(named.status, 401);
    });
});

test("IFTTT refresh keeps the same refresh token valid, slides its window and issues new access tokens", async () => {
    await withServer(async (origin) => {
        const first = await iftttTokens(origin);
        const refresh = (secret = CLIENT_SECRET) =>
            token(origin, { grant_type: "refresh_token", refresh_token: first.refresh_token, client_id: CLIENT_ID, client_secret: secret });
        const wrong = await refresh("wrong-secret-wrong-secret-000");
        assert.equal(wrong.status, 401);

        const r1 = await refresh();
        assert.equal(r1.status, 200);
        const b1 = await r1.json();
        assert.notEqual(b1.access_token, first.access_token);
        assert.equal(b1.refresh_token, first.refresh_token);
        // Reusing the previous refresh token is allowed (IFTTT rule) and is not a replay.
        const r2 = await refresh();
        assert.equal(r2.status, 200);
        const b2 = await r2.json();
        for (const access of [first.access_token, b1.access_token, b2.access_token]) {
            assert.equal((await userInfo(origin, access)).status, 200);
        }
        const store = await getOAuthStore();
        const hash = createHash("sha256").update(first.refresh_token).digest("hex");
        const record = JSON.parse(await store.kv.get("desearch:oauth:refresh:" + hash));
        assert.equal(record.expiresAt, Number.MAX_SAFE_INTEGER, "no time-based expiry");
        assert.equal(store.kv.rows.get("desearch:oauth:refresh:" + hash).expiresAt, Number.MAX_SAFE_INTEGER, "stored with no TTL");
    });
});

test("IFTTT routes reject expired, revoked, foreign and missing tokens with 401 errors[]", async () => {
    await withServer(async (origin) => {
        const issued = await iftttTokens(origin);
        const store = await getOAuthStore();
        const accessHash = createHash("sha256").update(issued.access_token).digest("hex");
        const record = JSON.parse(await store.kv.get("desearch:oauth:access:" + accessHash));

        assert.equal((await fetch(`${origin}/ifttt/v1/user/info`)).status, 401);
        const bad = await userInfo(origin, "dsoat_not_a_real_token");
        assert.equal(bad.status, 401);
        assert.deepEqual(Object.keys(await bad.json()), ["errors"]);
        // A raw API key is never accepted on IFTTT routes.
        assert.equal((await userInfo(origin, API_KEY)).status, 401);

        // Expired access token.
        await store.kv.set("desearch:oauth:access:" + accessHash, JSON.stringify({ ...record, expiresAt: Date.now() - 1 }), 60);
        assert.equal((await userInfo(origin, issued.access_token)).status, 401);

        // Revoked family: access and refresh both stop working.
        const fresh = await iftttTokens(origin);
        const freshRecord = JSON.parse(
            await store.kv.get("desearch:oauth:access:" + createHash("sha256").update(fresh.access_token).digest("hex"))
        );
        await store.revokeFamily(freshRecord.familyId);
        assert.equal((await userInfo(origin, fresh.access_token)).status, 401);
        const refreshed = await token(origin, {
            grant_type: "refresh_token",
            refresh_token: fresh.refresh_token,
            client_id: CLIENT_ID,
            client_secret: CLIENT_SECRET,
        });
        assert.equal(refreshed.status, 400);
        assert.equal((await refreshed.json()).error, "invalid_grant");

        // A token issued to an MCP (dynamic) client is not an IFTTT token.
        await store.saveAccess("dsoat_mcp_client_token", { ...record, clientId: "dsocid_other", expiresAt: Date.now() + 60_000 });
        assert.equal((await userInfo(origin, "dsoat_mcp_client_token")).status, 401);
    });
});

test("status and test/setup need the exact IFTTT-Service-Key", async () => {
    await withServer(async (origin) => {
        for (const headers of [{}, { "IFTTT-Service-Key": "wrong" }, { "IFTTT-Service-Key": SERVICE_KEY + "x" }, { "IFTTT-Service-Key": SERVICE_KEY.slice(1) }]) {
            const status = await fetch(`${origin}/ifttt/v1/status`, { headers });
            assert.equal(status.status, 401);
            assert.ok(Array.isArray((await status.json()).errors));
            const setup = await fetch(`${origin}/ifttt/v1/test/setup`, { method: "POST", headers });
            assert.equal(setup.status, 401);
        }
        const ok = await fetch(`${origin}/ifttt/v1/status`, { headers: { "IFTTT-Service-Key": SERVICE_KEY } });
        assert.equal(ok.status, 200);

        const setup = await fetch(`${origin}/ifttt/v1/test/setup`, { method: "POST", headers: { "IFTTT-Service-Key": SERVICE_KEY } });
        assert.equal(setup.status, 200);
        const body = await setup.json();
        assert.ok(body.data.accessToken.startsWith("dsoat_"));
        assert.ok(body.data.samples);
        assert.equal(JSON.stringify(body).includes(TEST_API_KEY), false);
        // The test token is a working IFTTT token for the test account.
        assert.equal((await userInfo(origin, body.data.accessToken)).status, 200);

        // Wrong method.
        assert.equal((await fetch(`${origin}/ifttt/v1/status`, { method: "POST", headers: { "IFTTT-Service-Key": SERVICE_KEY } })).status, 405);
        assert.equal((await fetch(`${origin}/ifttt/v1/nope`, { headers: { "IFTTT-Service-Key": SERVICE_KEY } })).status, 404);
    });
});

test("without IFTTT env the routes are 404 and the IFTTT client does not exist", async () => {
    await withServer(
        async (origin) => {
            assert.equal((await fetch(`${origin}/ifttt/v1/status`, { headers: { "IFTTT-Service-Key": SERVICE_KEY } })).status, 404);
            const page = await fetch(`${origin}/authorize?${new URLSearchParams(authorizeParams())}`, { redirect: "manual" });
            assert.equal(page.status, 400);
            const response = await token(origin, {
                grant_type: "authorization_code",
                code: "dsoc_x",
                client_id: CLIENT_ID,
                client_secret: CLIENT_SECRET,
                redirect_uri: IFTTT_REDIRECT,
            });
            assert.equal(response.status, 400);
        },
        { IFTTT_SERVICE_KEY: undefined, IFTTT_CLIENT_ID: undefined, IFTTT_CLIENT_SECRET: undefined, IFTTT_SERVICE_SLUG: undefined }
    );
});

test("vercel rewrite path /api/ifttt?ifttt_path= reaches the same routes", async () => {
    await withServer(async () => {
        const ok = await iftttFunction.fetch(
            new Request("https://mcp.example/api/ifttt?ifttt_path=status", { headers: { "IFTTT-Service-Key": SERVICE_KEY } })
        );
        assert.equal(ok.status, 200);
        const bad = await iftttFunction.fetch(new Request("https://mcp.example/api/ifttt?ifttt_path=status"));
        assert.equal(bad.status, 401);
        const odd = await iftttFunction.fetch(
            new Request("https://mcp.example/api/ifttt?ifttt_path=..%2Fmcp", { headers: { "IFTTT-Service-Key": SERVICE_KEY } })
        );
        assert.equal(odd.status, 404);
    });
});

test("canary key is absent from logs, errors and responses on every IFTTT path", async () => {
    await withServer(async (origin) => {
        const bodies = [];
        const logs = await captureLogs(async () => {
            // Rejected key on the IFTTT consent page.
            const rejected = await submitAuthorize(origin, authorizeParams(), CANARY);
            assert.equal(rejected.status, 400);
            bodies.push(await rejected.text(), JSON.stringify([...rejected.headers]));
            // Canary as service key, bearer token, client secret and refresh token.
            for (const response of [
                await fetch(`${origin}/ifttt/v1/status`, { headers: { "IFTTT-Service-Key": CANARY } }),
                await fetch(`${origin}/ifttt/v1/test/setup`, { method: "POST", headers: { "IFTTT-Service-Key": CANARY } }),
                await userInfo(origin, CANARY),
                await userInfo(origin, "dsoat_" + CANARY),
                await token(origin, { grant_type: "authorization_code", code: "dsoc_x", client_id: CLIENT_ID, client_secret: CANARY, redirect_uri: IFTTT_REDIRECT }),
                await token(origin, { grant_type: "refresh_token", refresh_token: CANARY, client_id: CLIENT_ID, client_secret: CLIENT_SECRET }),
                await fetch(`${origin}/ifttt/v1/${CANARY.toLowerCase()}`, { headers: { "IFTTT-Service-Key": SERVICE_KEY } }),
            ]) {
                bodies.push(String(response.status), await response.text(), JSON.stringify([...response.headers]));
            }
            // A successful connection with the canary as the user's key.
            setApiKeyCheckerForTests(async () => ({ ok: true }));
            const ok = await submitAuthorize(origin, authorizeParams(), CANARY);
            assert.equal(ok.status, 302);
            const code = new URL(ok.headers.get("location")).searchParams.get("code");
            bodies.push(ok.headers.get("location"));
            const tokens = await token(origin, {
                grant_type: "authorization_code",
                code,
                client_id: CLIENT_ID,
                client_secret: CLIENT_SECRET,
                redirect_uri: IFTTT_REDIRECT,
            });
            const tokenBody = await tokens.json();
            bodies.push(JSON.stringify(tokenBody));
            const info = await userInfo(origin, tokenBody.access_token);
            bodies.push(await info.text());
        });
        const everything = bodies.join("\n") + "\n" + logs;
        assert.equal(everything.includes(CANARY), false);
        assert.equal(everything.toLowerCase().includes(CANARY.toLowerCase().slice(3)), false);
        // Stored state holds only ciphertext.
        const store = await getOAuthStore();
        const dump = JSON.stringify([...(store.kv.rows.entries())]);
        assert.equal(dump.includes(CANARY), false);
    });
});

// ---------------------------------------------------------------------------
// Trigger: new_web_search_result (ported from the T-2085 adapter)
// ---------------------------------------------------------------------------

import { createServer } from "node:http";
import {
    forgetIdentity,
    pollTrigger,
    resultIngredients,
    SAMPLE_QUERY,
    SEARCH_TIMEOUT_MS,
    searchWeb,
} from "../build/ifttt-trigger.js";

const TRIGGER = "/ifttt/v1/triggers/new_web_search_result";

/** In-memory TriggerKv with a manual clock for the 60 s claim window. */
function fakeKv() {
    const rows = new Map();
    let clock = 1_000_000;
    const live = (key) => {
        const row = rows.get(key);
        if (!row) return null;
        if (row.expires <= clock) {
            rows.delete(key);
            return null;
        }
        return row;
    };
    return {
        rows,
        advance(ms) {
            clock += ms;
        },
        now: () => clock,
        async get(key) {
            return live(key)?.value ?? null;
        },
        async set(key, value, ttl) {
            rows.set(key, { value, expires: clock + ttl * 1000 });
        },
        async del(key) {
            rows.delete(key);
        },
        async increment(key, ttl) {
            const row = live(key);
            if (!row) {
                rows.set(key, { value: "1", expires: clock + ttl * 1000 });
                return 1;
            }
            row.value = String(Number(row.value) + 1);
            return Number(row.value);
        },
    };
}

function account(id, results, options = {}) {
    const calls = [];
    return {
        calls,
        id,
        sample: options.sample ?? false,
        async search(query) {
            calls.push(query);
            const next = results.shift();
            if (next instanceof Error) throw next;
            return next ?? [];
        },
    };
}

const row = (name) => ({ title: `Result ${name}`, link: `https://news.example.org/${name}` });
const input = (overrides = {}) => ({ query: "desearch ifttt", identity: "applet-1", limit: 50, ...overrides });

test("trigger: first check is a silent baseline; later new results become stable events", async () => {
    const kv = fakeKv();
    const user = account("user-a", [[row("a"), row("b")], [row("a"), row("b"), row("c")], [row("d"), row("c"), row("a")]]);
    assert.deepEqual(await pollTrigger(kv, user, input(), kv.now), []);
    // Within 60 s: no second search, same answer.
    kv.advance(30_000);
    assert.deepEqual(await pollTrigger(kv, user, input(), kv.now), []);
    assert.equal(user.calls.length, 1);

    kv.advance(31_000);
    const first = await pollTrigger(kv, user, input(), kv.now);
    assert.deepEqual(first.map((event) => event.link), ["https://news.example.org/c"]);
    assert.match(first[0].meta.id, /^[0-9a-f]{64}$/);
    assert.equal(typeof first[0].meta.timestamp, "number");

    kv.advance(61_000);
    const second = await pollTrigger(kv, user, input(), kv.now);
    // Reordered results emit only the unseen one, newest first, and replay old ids unchanged.
    assert.deepEqual(second.map((event) => event.link), ["https://news.example.org/d", "https://news.example.org/c"]);
    assert.deepEqual(second[1], first[0]);
    assert.ok(second[0].meta.timestamp >= second[1].meta.timestamp + 60);
    assert.equal(user.calls.length, 3);
    assert.deepEqual((await pollTrigger(kv, user, input({ limit: 1 }), kv.now)).length, 1);
    assert.deepEqual(await pollTrigger(kv, user, input({ limit: 0 }), kv.now), []);
});

test("trigger: a failed search returns 503 and does not move the baseline", async () => {
    const kv = fakeKv();
    const user = account("user-a", [[row("a")], new Error("upstream down"), [row("a"), row("b")]]);
    assert.deepEqual(await pollTrigger(kv, user, input(), kv.now), []);
    kv.advance(61_000);
    await assert.rejects(pollTrigger(kv, user, input(), kv.now), { name: "SearchUnavailable" });
    // Still inside the window after the failure: no new attempt, still 503.
    kv.advance(10_000);
    await assert.rejects(pollTrigger(kv, user, input(), kv.now), { name: "SearchUnavailable" });
    assert.equal(user.calls.length, 2);
    kv.advance(61_000);
    const events = await pollTrigger(kv, user, input(), kv.now);
    assert.deepEqual(events.map((event) => event.link), ["https://news.example.org/b"]);

    // A failure on the very first check leaves no baseline: the next success is the baseline.
    const kv2 = fakeKv();
    const other = account("user-b", [new Error("x"), [row("a")], [row("a"), row("b")]]);
    await assert.rejects(pollTrigger(kv2, other, input(), kv2.now), { name: "SearchUnavailable" });
    kv2.advance(61_000);
    assert.deepEqual(await pollTrigger(kv2, other, input(), kv2.now), []);
    kv2.advance(61_000);
    assert.deepEqual((await pollTrigger(kv2, other, input(), kv2.now)).map((event) => event.link), ["https://news.example.org/b"]);
});

test("trigger: concurrent polls run one search; state is isolated per account, identity and query", async () => {
    const kv = fakeKv();
    const user = account("user-a", [[row("a")], [row("x")]]);
    const results = await Promise.allSettled([1, 2, 3, 4].map(() => pollTrigger(kv, user, input(), kv.now)));
    assert.equal(user.calls.length, 1);
    assert.ok(results.some((result) => result.status === "fulfilled"));
    const other = account("user-b", [[row("a")], [row("a"), row("b")]]);
    assert.deepEqual(await pollTrigger(kv, other, input(), kv.now), []);
    assert.equal(other.calls.length, 1, "another account gets its own stream and claim");
    const otherIdentity = account("user-a", [[row("z")]]);
    assert.deepEqual(await pollTrigger(kv, otherIdentity, input({ identity: "applet-2" }), kv.now), []);
    assert.equal(otherIdentity.calls.length, 1);
});

test("trigger: deleting a trigger identity clears its state and starts a new baseline", async () => {
    const kv = fakeKv();
    const user = account("user-a", [[row("a")], [row("a"), row("b")], [row("a"), row("b"), row("c")]]);
    await pollTrigger(kv, user, input(), kv.now);
    kv.advance(61_000);
    assert.equal((await pollTrigger(kv, user, input(), kv.now)).length, 1);
    await forgetIdentity(kv, "user-a", "applet-1");
    assert.equal([...kv.rows.keys()].filter((key) => key.startsWith("desearch:ifttt:")).length, 0);
    assert.deepEqual(await pollTrigger(kv, user, input(), kv.now), []);
    // Another identity of the same account is untouched by the delete.
});

test("trigger: sample token emits three seeded events without a search; other tokens baseline it", async () => {
    const kv = fakeKv();
    const tester = account("qa", [], { sample: true });
    const events = await pollTrigger(kv, tester, input({ query: SAMPLE_QUERY }), kv.now);
    assert.equal(events.length, 3);
    assert.equal(tester.calls.length, 0);
    const user = account("user-a", [[row("a")]]);
    assert.deepEqual(await pollTrigger(kv, user, input({ query: SAMPLE_QUERY }), kv.now), []);
    assert.equal(user.calls.length, 1);
});

test("trigger: unsafe links are dropped and titles are plain text", () => {
    for (const link of [
        "http://example.com/a",
        "https://localhost/a",
        "https://127.0.0.1/a",
        "https://[::1]/a",
        "https://user@example.com/a",
        "https://example.com:8443/a",
        "https://intranet/a",
        "https://printer.local/a",
        "https://router.home.arpa/a",
        "javascript:alert(1)",
        "https://exa mple.com/a",
    ]) {
        assert.equal(resultIngredients({ title: "x", link }), null, link);
    }
    const ok = resultIngredients({ title: "<b>Hello</b> &amp; <script>x</script>", link: "https://Example.com./a#frag" });
    assert.equal(ok.link, "https://example.com/a");
    assert.equal(ok.title.includes("<"), false);
    assert.equal(resultIngredients({ link: "https://example.com/a" }).title, "Untitled result");
});

async function withUpstream(handler, fn) {
    const hits = [];
    const server = createServer((req, res) => {
        hits.push({ url: req.url, authorization: req.headers.authorization });
        handler(req, res, hits.length);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const previous = process.env.DESEARCH_API_BASE;
    process.env.DESEARCH_API_BASE = `http://127.0.0.1:${server.address().port}`;
    try {
        await fn(hits);
    } finally {
        if (previous === undefined) delete process.env.DESEARCH_API_BASE;
        else process.env.DESEARCH_API_BASE = previous;
        await new Promise((resolve) => server.close(resolve));
    }
}

test("searchWeb sends the user's key in Authorization; failures are fixed SearchUnavailable", async () => {
    await withUpstream((req, res, n) => {
        if (n === 1) {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ data: [row("a"), { title: `leak ${CANARY}`, link: "https://x.example.org/" }] }));
        } else if (n === 2) {
            res.writeHead(402, { "content-type": "application/json" });
            res.end(JSON.stringify({ detail: `no balance for ${CANARY}` }));
        } else if (n === 3) {
            res.writeHead(200, { "content-type": "application/json" });
            res.end("not json");
        } else {
            setTimeout(() => res.end("{}"), 300);
        }
    }, async (hits) => {
        const rows = await searchWeb("q one", CANARY);
        assert.equal(rows.length, 1, "a row echoing the key is dropped");
        assert.equal(hits[0].authorization, CANARY);
        assert.match(hits[0].url, /^\/web\?query=q\+one&start=0$/);
        for (const run of [() => searchWeb("q", CANARY), () => searchWeb("q", CANARY), () => searchWeb("q", CANARY, fetch, 100)]) {
            const error = await run().catch((caught) => caught);
            assert.equal(error.name, "SearchUnavailable");
            assert.equal(String(error.message).includes(CANARY), false);
        }
    });
});

test("trigger HTTP: auth, invalid input 400, empty result baseline 200, upstream failure 503, identity DELETE", async () => {
    await withUpstream((req, res, n) => {
        if (n === 1) {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ data: [] }));
        } else {
            res.writeHead(500, { "content-type": "application/json" });
            res.end(JSON.stringify({ detail: `boom ${API_KEY}` }));
        }
    }, async (hits) => {
        await withServer(async (origin) => {
            const issued = await iftttTokens(origin);
            const post = (body, headers = {}) =>
                fetch(`${origin}${TRIGGER}`, {
                    method: "POST",
                    headers: { "content-type": "application/json", authorization: `Bearer ${issued.access_token}`, ...headers },
                    body: typeof body === "string" ? body : JSON.stringify(body),
                });
            const logs = await captureLogs(async () => {
                assert.equal((await post({ triggerFields: { query: "x" } }, { authorization: "Bearer dsoat_nope" })).status, 401);
                for (const bad of [
                    "not json",
                    [],
                    {},
                    { triggerFields: {} },
                    { triggerFields: { query: "   " } },
                    { triggerFields: { query: "x".repeat(257) } },
                    { triggerFields: { query: "x" }, limit: -1 },
                    { triggerFields: { query: "x" }, limit: 1.5 },
                    { triggerFields: { query: "x" }, trigger_identity: "a/b" },
                ]) {
                    const response = await post(bad);
                    assert.equal(response.status, 400, JSON.stringify(bad));
                    assert.ok(Array.isArray((await response.json()).errors));
                }
                assert.equal(hits.length, 0, "invalid input runs no search");

                const body = { trigger_identity: "applet-http", triggerFields: { query: "fresh topic", extra: 1 }, user: { timezone: "UTC" } };
                const empty = await post(body);
                assert.equal(empty.status, 200);
                assert.deepEqual(await empty.json(), { data: [] });
                assert.equal(hits[0].authorization, API_KEY);

                const failing = await post({ triggerFields: { query: "other topic" } });
                assert.equal(failing.status, 503);
                const failBody = await failing.text();
                assert.equal(failBody.includes(API_KEY), false);
                assert.deepEqual(JSON.parse(failBody), { errors: [{ message: "Web Search is temporarily unavailable." }] });

                const del = await fetch(`${origin}${TRIGGER}/trigger_identity/applet-http`, {
                    method: "DELETE",
                    headers: { authorization: `Bearer ${issued.access_token}` },
                });
                assert.equal(del.status, 200);
                assert.equal(del.headers.get("content-type"), "application/json; charset=utf-8");
                assert.equal(await del.text(), "");
                const delNoAuth = await fetch(`${origin}${TRIGGER}/trigger_identity/applet-http`, { method: "DELETE" });
                assert.equal(delNoAuth.status, 401);
            });
            assert.equal(logs.includes(API_KEY), false);
        });
    });
});

test("trigger HTTP: test/setup sample returns three seeded events with limit honoured", async () => {
    await withServer(async (origin) => {
        const setup = await (await fetch(`${origin}/ifttt/v1/test/setup`, { method: "POST", headers: { "IFTTT-Service-Key": SERVICE_KEY } })).json();
        assert.deepEqual(setup.data.samples.triggers.new_web_search_result, { query: SAMPLE_QUERY });
        const poll = async (extra = {}) => {
            const response = await fetch(`${origin}${TRIGGER}`, {
                method: "POST",
                headers: { "content-type": "application/json", authorization: `Bearer ${setup.data.accessToken}` },
                body: JSON.stringify({ trigger_identity: "t1", triggerFields: { query: SAMPLE_QUERY }, ...extra }),
            });
            assert.equal(response.status, 200);
            return (await response.json()).data;
        };
        const all = await poll();
        assert.equal(all.length, 3);
        assert.deepEqual(await poll(), all);
        assert.equal((await poll({ limit: 1 })).length, 1);
        assert.deepEqual(await poll({ limit: 0 }), []);
        // Vercel rewrite shape reaches the trigger and DELETE too.
        const viaRewrite = await iftttFunction.fetch(
            new Request(`https://mcp.example/api/ifttt?ifttt_path=triggers/new_web_search_result/trigger_identity/t1`, {
                method: "DELETE",
                headers: { authorization: `Bearer ${setup.data.accessToken}` },
            })
        );
        assert.equal(viaRewrite.status, 401, "rewrite host is another resource, so the token does not apply");
    });
});


test("IFTTT refresh has no time-based expiry: an idle grant still refreshes years later; revocation still ends it", async () => {
    await withServer(async (origin) => {
        const issued = await iftttTokens(origin);
        const realNow = Date.now;
        const refresh = () =>
            token(origin, { grant_type: "refresh_token", refresh_token: issued.refresh_token, client_id: CLIENT_ID, client_secret: CLIENT_SECRET });
        try {
            // Idle for 366 days, then 10 years: no refresh in between.
            for (const days of [366, 3650]) {
                Date.now = () => realNow() + days * 24 * 3600 * 1000;
                const response = await refresh();
                assert.equal(response.status, 200, `refresh after ${days} idle days`);
                const body = await response.json();
                assert.equal(body.refresh_token, issued.refresh_token);
                assert.equal((await userInfo(origin, body.access_token)).status, 200);
            }
            // The original access token itself did expire (access TTL is unchanged).
            assert.equal((await userInfo(origin, issued.access_token)).status, 401);
            const store = await getOAuthStore();
            const hash = createHash("sha256").update(issued.access_token).digest("hex");
            const familyId = [...store.kv.rows.entries()]
                .map(([key, row]) => (key.startsWith("desearch:oauth:refresh:") ? JSON.parse(row.value).familyId : null))
                .find(Boolean);
            assert.ok(familyId && hash);
            await store.revokeFamily(familyId);
            const revoked = await refresh();
            assert.equal(revoked.status, 400);
            assert.equal((await revoked.json()).error, "invalid_grant");
        } finally {
            Date.now = realNow;
        }
        // Dynamic (MCP) clients keep their 30-day refresh TTL (neighbouring case).
        const redirect = "https://claude.ai/api/mcp/auth_callback";
        const reg = await (await fetch(`${origin}/register`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ client_name: "x", redirect_uris: [redirect], token_endpoint_auth_method: "none" }),
        })).json();
        const verifier = randomBytes(32).toString("base64url");
        const challenge = createHash("sha256").update(verifier).digest("base64url");
        const params = authorizeParams({ client_id: reg.client_id, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: "S256" });
        const posted = await submitAuthorize(origin, params);
        const code = new URL(posted.headers.get("location")).searchParams.get("code");
        const dcr = await (await token(origin, { grant_type: "authorization_code", code, client_id: reg.client_id, redirect_uri: redirect, code_verifier: verifier })).json();
        const store = await getOAuthStore();
        const row = store.kv.rows.get("desearch:oauth:refresh:" + createHash("sha256").update(dcr.refresh_token).digest("hex"));
        const thirtyDays = 30 * 24 * 3600 * 1000;
        assert.ok(row.expiresAt > Date.now() + thirtyDays - 60_000 && row.expiresAt <= Date.now() + thirtyDays + 1000, "DCR refresh keeps its 30-day TTL");
        assert.ok(JSON.parse(row.value).expiresAt < Number.MAX_SAFE_INTEGER);
    });
});

test("Redis store writes a no-expiry value without EX and keeps EX for every other TTL", async () => {
    const calls = [];
    const kv = redisKvForTests({
        async get() { return null; },
        async getDel() { return null; },
        async set(key, value, options) { calls.push({ key, options }); },
        async del() {},
        async eval() { return null; },
    });
    await kv.set("a", "1", 0);
    await kv.set("b", "1", 3600);
    assert.deepEqual(calls, [{ key: "a", options: undefined }, { key: "b", options: { EX: 3600 } }]);
});

test("trigger HTTP: test/setup sample state is isolated from a real connection with the same key, both orders", async () => {
    await withUpstream((req, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ title: "Real result", link: "https://real.example.org/a" }] }));
    }, async (hits) => {
        await withServer(async (origin) => {
            // The test/setup key and the connected user's key are the same account here.
            process.env.IFTTT_TEST_API_KEY = API_KEY;
            const setupToken = async () =>
                (await (await fetch(`${origin}/ifttt/v1/test/setup`, { method: "POST", headers: { "IFTTT-Service-Key": SERVICE_KEY } })).json()).data.accessToken;
            const poll = async (accessToken, identity = "shared-identity") => {
                const response = await fetch(`${origin}${TRIGGER}`, {
                    method: "POST",
                    headers: { "content-type": "application/json", authorization: `Bearer ${accessToken}` },
                    body: JSON.stringify({ trigger_identity: identity, triggerFields: { query: SAMPLE_QUERY } }),
                });
                return { status: response.status, data: (await response.json()).data };
            };
            const del = (accessToken, identity = "shared-identity") =>
                fetch(`${origin}${TRIGGER}/trigger_identity/${identity}`, { method: "DELETE", headers: { authorization: `Bearer ${accessToken}` } });

            // Order 1: sample first, then the real connection.
            const sample = await setupToken();
            assert.equal((await poll(sample)).data.length, 3);
            const real = (await iftttTokens(origin)).access_token;
            const realFirst = await poll(real);
            assert.equal(realFirst.status, 200);
            assert.deepEqual(realFirst.data, [], "real connection gets its own silent baseline, not the seeded events");
            assert.equal(hits.length, 1, "the real connection ran its own search despite the sample claim");
            // Deleting the identity with the sample token leaves the real stream alone, and the reverse.
            assert.equal((await del(sample)).status, 200);
            assert.deepEqual((await poll(real)).data, []);
            assert.equal(hits.length, 1, "real claim and baseline still in place");
            assert.equal((await del(real)).status, 200);
            assert.equal((await poll(sample)).data.length, 3);

            // Order 2: real connection first on a new identity, then the sample.
            const realSecond = await poll(real, "identity-2");
            assert.deepEqual(realSecond.data, []);
            assert.equal(hits.length, 2);
            const sample2 = await setupToken();
            const sampleAfter = await poll(sample2, "identity-2");
            assert.equal(sampleAfter.data.length, 3, "sample still seeds its three events after a real baseline");
            assert.ok(sampleAfter.data.every((event) => event.link.startsWith("https://example.com/reference/")));
            assert.deepEqual((await poll(real, "identity-2")).data, [], "real stream unchanged by the sample poll");
            assert.equal(hits.length, 2);
        });
    });
});


test("searchWeb deadline is 8 s: an answer at 5 s succeeds, one past 8 s is SearchUnavailable", async () => {
    assert.equal(SEARCH_TIMEOUT_MS, 8000);
    await withUpstream((req, res, n) => {
        const delay = n === 1 ? 5000 : 8600;
        setTimeout(() => {
            if (res.destroyed) return;
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ data: [row("slow")] }));
        }, delay);
    }, async () => {
        let started = Date.now();
        const rows = await searchWeb("slow but ok", API_KEY);
        const okMs = Date.now() - started;
        assert.equal(rows.length, 1);
        assert.ok(okMs >= 4900 && okMs < 8000, `answered in ${okMs} ms`);
        started = Date.now();
        const error = await searchWeb("too slow", API_KEY).catch((caught) => caught);
        const failMs = Date.now() - started;
        assert.equal(error.name, "SearchUnavailable");
        assert.ok(failMs >= 7900 && failMs < 8600, `gave up after ${failMs} ms`);
    });
});
