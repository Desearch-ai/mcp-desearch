import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import test from "node:test";
import iftttFunction from "../api/ifttt.js";
import { startHttpServer } from "../build/http.js";
import { resetOAuthForTests, setApiKeyCheckerForTests } from "../build/oauth/http.js";
import { getOAuthStore } from "../build/oauth/store.js";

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
const CLEARED = ["OAUTH_ISSUER", "OAUTH_RESOURCE", "IFTTT_REFRESH_TTL_SEC"];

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
    assert.match(page.headers.get("content-security-policy") ?? "", /form-action 'self' https:\/\/ifttt\.com/);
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
        assert.ok(record.expiresAt > Date.now() + 360 * 24 * 3600 * 1000, "refresh window is about a year");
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
