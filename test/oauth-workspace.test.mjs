// Workspace add-on sign-in: Google id token exchange and family revocation
// (contract v0.3, T-2987 / T-2988). Everything runs on loopback fixtures: a
// test JWKS instead of Google's, a fake console workspace-bind and a fake
// Desearch API. No real Google token, key or account is used.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createSign, generateKeyPairSync, randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";

const AUDIENCE = "1234567890-fixture.apps.googleusercontent.com";
const CLIENT_ID = "dsocid_workspace_fixture_client";
const BIND_SECRET = "workspace-bind-secret-for-tests-0123456789";
const CONNECT_SECRET = "connect-secret-for-tests-0123456789abcdef";
const SUB = "109876543210987654321";
const EMAIL = "fixture.user@example.test";
const MCP_HEADERS = { "content-type": "application/json", accept: "application/json, text/event-stream" };
const EXCHANGE = "urn:ietf:params:oauth:grant-type:token-exchange";
const ID_TOKEN = "urn:ietf:params:oauth:token-type:id_token";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
const KID = "fixture-kid-1";

async function listen(handler) {
    const server = createServer(handler);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return { server, base: `http://127.0.0.1:${server.address().port}` };
}

async function readBody(req) {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    return raw;
}

// --- fixture Google JWKS
const jwks = await listen((req, res) => {
    const jwk = publicKey.export({ format: "jwk" });
    res.writeHead(200, { "content-type": "application/json", "cache-control": "public, max-age=3600" });
    res.end(JSON.stringify({ keys: [{ ...jwk, kid: KID, alg: "RS256", use: "sig" }] }));
});

// --- fake console workspace-bind (the contract's answers)
const consoleState = {
    calls: [],
    keys: new Map(), // familyId -> { id, key }
    retired: new Set(),
    mode: "ok", // ok | deny:<code> | fail | lose-first-answer | retire-fail
    lostOnce: false,
};
const bind = await listen(async (req, res) => {
    const raw = await readBody(req);
    const body = JSON.parse(raw);
    consoleState.calls.push({ auth: req.headers.authorization, body });
    const send = (status, data) =>
        res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ v: 1, ...data }));
    if (req.headers.authorization !== `Bearer ${BIND_SECRET}`) return send(401, { error: "unauthorized" });
    if (body.action === "bind") {
        if (consoleState.mode.startsWith("deny:")) {
            const code = consoleState.mode.slice(5);
            return send(code === "no_authority" ? 403 : 409, { error: code });
        }
        if (consoleState.mode === "fail") return send(500, { error: "unavailable" });
        const existing = consoleState.keys.get(body.family_id);
        if (existing) return send(200, { status: "bound", key_id: existing.id, api_key: null, replay: true });
        const made = { id: randomUUID(), key: "dsr_ws_" + randomUUID().replaceAll("-", "") };
        consoleState.keys.set(body.family_id, made);
        if (consoleState.mode === "lose-first-answer" && !consoleState.lostOnce) {
            consoleState.lostOnce = true;
            return send(500, { error: "unavailable" });
        }
        if (consoleState.mode === "lose-both-answers") {
            return send(500, { error: "unavailable" });
        }
        return send(200, { status: "bound", key_id: made.id, api_key: made.key });
    }
    if (body.action === "retire") {
        if (consoleState.mode === "retire-fail") return send(500, { error: "unavailable" });
        const existing = consoleState.keys.get(body.family_id);
        if (existing && existing.id === body.key_id) {
            consoleState.keys.delete(body.family_id);
            consoleState.retired.add(existing.key);
            return send(200, { retired: true });
        }
        if (existing) return send(409, { error: "key_mismatch" });
        return send(200, { retired: false, reason: "already_gone" });
    }
    return send(400, { error: "invalid_request" });
});

// --- fake Desearch API: accepts only keys the fake console made and has not retired
const apiSeen = [];
const api = await listen(async (req, res) => {
    await readBody(req);
    const key = req.headers.authorization;
    apiSeen.push({ key, path: new URL(req.url, "http://x").pathname });
    const live = [...consoleState.keys.values()].some((made) => made.key === key);
    if (live && new URL(req.url, "http://x").pathname === "/desearch/auth/retention-policy") {
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }).end(
            JSON.stringify({ policy_version: 1, zero_retention: false, index_search: false })
        );
        return;
    }
    if (!live) {
        res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ detail: "Credential rejected" }));
        return;
    }
    res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({ data: [{ title: "Fixture result", link: "https://example.com/fixture", url: "https://example.com/fixture" }] })
    );
});

process.env.DESEARCH_API_BASE = api.base;
process.env.OAUTH_STORE = "memory";
process.env.OAUTH_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64url");
delete process.env.OAUTH_ISSUER;
delete process.env.OAUTH_RESOURCE;
delete process.env.DESEARCH_API_KEY;
const { startHttpServer } = await import("../build/http.js");
const { resetOAuthForTests } = await import("../build/oauth/http.js");

test.after(() => {
    jwks.server.close();
    bind.server.close();
    api.server.close();
});

const WORKSPACE_ENV = {
    WORKSPACE_CLIENT_ID: CLIENT_ID,
    WORKSPACE_ID_TOKEN_AUDIENCE: AUDIENCE,
    WORKSPACE_BIND_URL: bind.base + "/functions/v1/workspace-bind",
    WORKSPACE_BIND_SECRET: BIND_SECRET,
    WORKSPACE_GOOGLE_JWKS_URL: jwks.base + "/certs",
    DESEARCH_CONNECT_SECRET: CONNECT_SECRET,
};

async function withServer(env, fn) {
    const names = Object.keys(WORKSPACE_ENV);
    const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
    for (const name of names) delete process.env[name];
    Object.assign(process.env, env);
    resetOAuthForTests();
    consoleState.calls = [];
    consoleState.mode = "ok";
    consoleState.lostOnce = false;
    const logs = [];
    const originalError = console.error;
    console.error = (...args) => {
        logs.push(args.join(" "));
    };
    const server = await startHttpServer({ host: "127.0.0.1", port: 0 });
    try {
        await fn(`http://127.0.0.1:${server.port}`, logs);
    } finally {
        await server.close();
        console.error = originalError;
        resetOAuthForTests();
        for (const name of names) {
            if (previous[name] === undefined) delete process.env[name];
            else process.env[name] = previous[name];
        }
    }
}

function idToken(overrides = {}, { key = privateKey, kid = KID, alg = "RS256" } = {}) {
    const now = Math.floor(Date.now() / 1000);
    const claims = {
        iss: "https://accounts.google.com",
        aud: AUDIENCE,
        azp: AUDIENCE,
        sub: SUB,
        email: EMAIL,
        email_verified: true,
        iat: now,
        exp: now + 3600,
        nonce: randomUUID(),
        ...overrides,
    };
    for (const [name, value] of Object.entries(claims)) if (value === undefined) delete claims[name];
    const head = Buffer.from(JSON.stringify({ alg, kid, typ: "JWT" })).toString("base64url");
    const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
    const signer = createSign("RSA-SHA256");
    signer.update(`${head}.${body}`);
    return `${head}.${body}.${signer.sign(key).toString("base64url")}`;
}

async function exchange(origin, token, extra = {}) {
    const response = await fetch(`${origin}/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
            grant_type: EXCHANGE,
            subject_token: token,
            subject_token_type: ID_TOKEN,
            client_id: CLIENT_ID,
            resource: `${origin}/mcp`,
            scope: "mcp offline_access",
            ...extra,
        }),
    });
    return { status: response.status, body: await response.json().catch(() => null) };
}

async function revoke(origin, token, clientId = CLIENT_ID) {
    const response = await fetch(`${origin}/revoke`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token, client_id: clientId }),
    });
    return { status: response.status, body: await response.text() };
}

async function refresh(origin, refreshToken, clientId = CLIENT_ID) {
    const response = await fetch(`${origin}/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: clientId }),
    });
    return { status: response.status, body: await response.json().catch(() => null) };
}

async function search(origin, accessToken) {
    const response = await fetch(`${origin}/mcp`, {
        method: "POST",
        headers: { ...MCP_HEADERS, authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search", arguments: { query: "fixture query" } } }),
    });
    return { status: response.status, body: await response.json().catch(() => null) };
}

function assertNoSecretsLogged(logs, extra = []) {
    const text = logs.join("\n");
    for (const value of [SUB, EMAIL, BIND_SECRET, ...extra]) {
        assert.equal(text.includes(value), false, "a log line holds a sub, email, secret, token or key");
    }
    for (const made of consoleState.keys.values()) assert.equal(text.includes(made.key), false);
}

test("exchange: a verified Google id token gets MCP tokens bound by the console, and Search works", async () => {
    await withServer(WORKSPACE_ENV, async (origin, logs) => {
        const token = idToken();
        const issued = await exchange(origin, token);
        assert.equal(issued.status, 200, JSON.stringify(issued.body));
        assert.match(issued.body.access_token, /^dsoat_/);
        assert.match(issued.body.refresh_token, /^dsort_/);
        assert.equal(issued.body.scope, "mcp offline_access");
        assert.equal(issued.body.token_type, "Bearer");
        assert.equal(JSON.stringify(issued.body).includes("dsr_ws_"), false, "the console key never reaches the add-on");

        assert.equal(consoleState.calls.length, 1);
        const sent = consoleState.calls[0];
        assert.equal(sent.auth, `Bearer ${BIND_SECRET}`);
        assert.deepEqual(Object.keys(sent.body).sort(), ["action", "client_id", "email", "email_verified", "family_id", "google_sub", "hd", "v"]);
        assert.equal(sent.body.v, 1);
        assert.equal(sent.body.google_sub, SUB);
        assert.equal(sent.body.email_verified, true);
        assert.equal(sent.body.client_id, CLIENT_ID);
        assert.match(sent.body.family_id, /^[A-Za-z0-9_-]{16,128}$/);
        assert.equal(JSON.stringify(sent.body).includes(token), false, "the raw id token is never forwarded");

        const made = consoleState.keys.get(sent.body.family_id);
        const before = apiSeen.length;
        const found = await search(origin, issued.body.access_token);
        assert.equal(found.status, 200);
        assert.notEqual(found.body.result.isError, true, JSON.stringify(found.body));
        assert.equal(apiSeen.slice(before).every((call) => call.key === made.key), true);
        assert.ok(apiSeen.length > before);
        assertNoSecretsLogged(logs, [token, issued.body.access_token, issued.body.refresh_token]);
    });
});

test("exchange: refresh keeps working and stays bound to the same console key", async () => {
    await withServer(WORKSPACE_ENV, async (origin) => {
        const issued = await exchange(origin, idToken());
        const next = await refresh(origin, issued.body.refresh_token);
        assert.equal(next.status, 200);
        const made = consoleState.keys.get(consoleState.calls[0].body.family_id);
        const before = apiSeen.length;
        assert.equal((await search(origin, next.body.access_token)).status, 200);
        assert.equal(apiSeen.at(-1).key, made.key);
        assert.ok(apiSeen.length > before);
        // Refresh with another client_id is refused.
        assert.equal((await refresh(origin, next.body.refresh_token, "dsocid_other")).status, 400);
    });
});

test("exchange: each bad id token is refused with invalid_grant and nothing reaches the console", async () => {
    await withServer(WORKSPACE_ENV, async (origin, logs) => {
        const now = Math.floor(Date.now() / 1000);
        const cases = {
            "wrong audience": idToken({ aud: "999-other.apps.googleusercontent.com", azp: "999-other.apps.googleusercontent.com" }),
            "audience list": idToken({ aud: [AUDIENCE], azp: undefined }),
            "marketplace id as audience": idToken({ aud: "408028262549", azp: "408028262549" }),
            "azp differs": idToken({ azp: "999-other.apps.googleusercontent.com" }),
            expired: idToken({ iat: now - 300, exp: now - 120 }),
            "iat older than 10 min": idToken({ iat: now - 900 }),
            "iat in the future": idToken({ iat: now + 600 }),
            "wrong issuer": idToken({ iss: "https://evil.example" }),
            "unverified email": idToken({ email_verified: false }),
            "email_verified as text": idToken({ email_verified: "true" }),
            "bad signature": idToken({}, { key: other.privateKey }),
            "unknown kid": idToken({}, { kid: "not-a-google-kid" }),
            "alg none": idToken({}, { alg: "none" }),
            "HS256": idToken({}, { alg: "HS256" }),
            "non-numeric sub": idToken({ sub: "abc" }),
            garbage: "not.a.jwt",
        };
        for (const [name, token] of Object.entries(cases)) {
            const result = await exchange(origin, token);
            assert.equal(result.status, 400, name);
            assert.equal(result.body.error, "invalid_grant", name);
            assert.equal(JSON.stringify(result.body).includes("dsoat_"), false, name);
        }
        assert.equal(consoleState.calls.length, 0);
        assertNoSecretsLogged(logs, Object.values(cases));
    });
});

test("exchange: a token without email claims (openid scope only) is refused with reason email and makes no key", async () => {
    // Shape of a real add-on token granted only openid and script.external_request:
    // no azp, no email, no email_verified. The add-on must also grant userinfo.email.
    await withServer(WORKSPACE_ENV, async (origin, logs) => {
        const keysBefore = consoleState.keys.size;
        const cases = {
            "no email claims, no azp": idToken({ azp: undefined, email: undefined, email_verified: undefined }),
            "no email claims": idToken({ email: undefined, email_verified: undefined }),
            "email without email_verified": idToken({ azp: undefined, email_verified: undefined }),
            "email_verified without email": idToken({ azp: undefined, email: undefined }),
        };
        for (const [name, token] of Object.entries(cases)) {
            const before = logs.length;
            const result = await exchange(origin, token);
            assert.equal(result.status, 400, name);
            assert.equal(result.body.error, "invalid_grant", name);
            assert.equal(result.body.access_token, undefined, name);
            assert.equal(logs.slice(before).some((line) => line.includes("status=400 error=email")), true, name);
        }
        assert.equal(consoleState.calls.length, 0);
        assert.equal(consoleState.keys.size, keysBefore, "no workspace key is made");
        assertNoSecretsLogged(logs, Object.values(cases));
    });
});

test("exchange: a token with no azp claim but with verified email is accepted", async () => {
    await withServer(WORKSPACE_ENV, async (origin) => {
        const issued = await exchange(origin, idToken({ azp: undefined }));
        assert.equal(issued.status, 200, JSON.stringify(issued.body));
        assert.match(issued.body.access_token, /^dsoat_/);
        assert.equal(consoleState.calls.length, 1);
    });
});

test("exchange: request shape, client and resource are checked; generic grants unchanged", async () => {
    await withServer(WORKSPACE_ENV, async (origin) => {
        assert.equal((await exchange(origin, idToken(), { subject_token_type: "urn:ietf:params:oauth:token-type:access_token" })).body.error, "invalid_request");
        assert.equal((await exchange(origin, idToken(), { client_id: "dsocid_someone_else" })).body.error, "unauthorized_client");
        assert.equal((await exchange(origin, idToken(), { resource: "https://elsewhere.example/mcp" })).body.error, "invalid_target");
        assert.equal((await exchange(origin, idToken(), { actor_token: "x" })).body.error, "invalid_request");
        const unknown = await fetch(`${origin}/token`, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ grant_type: "password" }),
        });
        assert.equal((await unknown.json()).error, "unsupported_grant_type");
        assert.equal(consoleState.calls.length, 0);
    });
});

test("exchange is off unless fully configured: the grant is unsupported", async () => {
    const partial = { ...WORKSPACE_ENV, WORKSPACE_BIND_SECRET: "" };
    await withServer(partial, async (origin) => {
        const result = await exchange(origin, idToken());
        assert.equal(result.status, 400);
        assert.equal(result.body.error, "unsupported_grant_type");
    });
    // A bind secret equal to the connect secret is refused (A3: two secrets).
    await withServer({ ...WORKSPACE_ENV, WORKSPACE_BIND_SECRET: CONNECT_SECRET }, async (origin) => {
        assert.equal((await exchange(origin, idToken())).body.error, "unsupported_grant_type");
    });
    // A non-loopback http console URL is refused.
    await withServer({ ...WORKSPACE_ENV, WORKSPACE_BIND_URL: "http://console.example.test/functions/v1/workspace-bind" }, async (origin) => {
        assert.equal((await exchange(origin, idToken())).body.error, "unsupported_grant_type");
    });
    assert.equal(consoleState.calls.length, 0);
});

test("exchange: console denials give no tokens and name the reason", async () => {
    for (const code of ["no_authority", "account_mismatch", "ambiguous_company"]) {
        await withServer(WORKSPACE_ENV, async (origin, logs) => {
            consoleState.mode = `deny:${code}`;
            const result = await exchange(origin, idToken());
            assert.equal(result.status, 400, code);
            assert.equal(result.body.error, "invalid_grant", code);
            assert.equal(result.body.desearch_error, code);
            assert.equal(result.body.access_token, undefined);
            assertNoSecretsLogged(logs);
        });
    }
});

test("exchange: console down gives 503 and no tokens; the same id token may retry after", async () => {
    await withServer(WORKSPACE_ENV, async (origin) => {
        consoleState.mode = "fail";
        const token = idToken();
        const failed = await exchange(origin, token);
        assert.equal(failed.status, 503);
        assert.equal(failed.body.error, "temporarily_unavailable");
        assert.equal(failed.body.access_token, undefined);
        consoleState.mode = "ok";
        assert.equal((await exchange(origin, token)).status, 200);
    });
});

test("exchange: a lost first console answer: one retry on the same family, the orphan key is retired, nothing issued", async () => {
    await withServer(WORKSPACE_ENV, async (origin) => {
        consoleState.mode = "lose-first-answer";
        const result = await exchange(origin, idToken());
        // Console made the key, its answer was lost, the retry got a replay
        // without the key: the issuer retires that key and issues nothing (R5).
        assert.equal(result.status, 503);
        assert.equal(consoleState.calls.length, 3);
        assert.equal(consoleState.calls[1].body.family_id, consoleState.calls[0].body.family_id);
        assert.equal(consoleState.calls[2].body.action, "retire");
        assert.equal(consoleState.keys.has(consoleState.calls[0].body.family_id), false, "the orphan key was retired");
    });
});

test("reuse: one id token holds one live family; after logout the cached token may sign in again", async () => {
    await withServer(WORKSPACE_ENV, async (origin) => {
        const token = idToken();
        const first = await exchange(origin, token);
        assert.equal(first.status, 200);
        const again = await exchange(origin, token);
        assert.equal(again.status, 400);
        assert.equal(again.body.error, "invalid_grant");
        assert.equal(consoleState.calls.length, 1, "a reused token never reaches the console");

        assert.equal((await revoke(origin, first.body.refresh_token)).status, 200);
        const fresh = await exchange(origin, token);
        assert.equal(fresh.status, 200, "fresh sign-in after logout");
        assert.notEqual(fresh.body.access_token, first.body.access_token);
    });
});

test("revoke: logout kills the family, retires its console key, keeps unrelated keys", async () => {
    await withServer(WORKSPACE_ENV, async (origin, logs) => {
        const keep = await exchange(origin, idToken({ sub: "200000000000000000001", email: "other@example.test" }));
        const issued = await exchange(origin, idToken());
        const family = consoleState.calls[1].body.family_id;
        const made = consoleState.keys.get(family);
        const kept = consoleState.keys.get(consoleState.calls[0].body.family_id);
        const rotated = await refresh(origin, issued.body.refresh_token);
        assert.equal(rotated.status, 200);

        // Wrong client_id: no revoke, no retire.
        assert.equal((await revoke(origin, rotated.body.access_token, "dsocid_other")).status, 200);
        assert.equal(consoleState.keys.has(family), true);

        const out = await revoke(origin, rotated.body.access_token);
        assert.equal(out.status, 200);
        const retire = consoleState.calls.at(-1);
        assert.deepEqual(retire.body, { v: 1, action: "retire", family_id: family, key_id: made.id });
        assert.equal(consoleState.keys.has(family), false);
        assert.equal(consoleState.retired.has(made.key), true);

        // Old access, old refresh, rotated refresh: all dead.
        for (const old of [issued.body.access_token, rotated.body.access_token]) {
            const result = await search(origin, old);
            assert.equal(result.status, 401);
        }
        for (const old of [issued.body.refresh_token, rotated.body.refresh_token]) {
            assert.equal((await refresh(origin, old)).status, 400);
        }
        // The retired key itself is refused by the (fake) API.
        const direct = await fetch(`${api.base}/web`, { headers: { authorization: made.key } });
        assert.equal(direct.status, 401);
        // The unrelated connection still searches.
        const other = await search(origin, keep.body.access_token);
        assert.equal(other.status, 200);
        assert.equal(apiSeen.at(-1).key, kept.key);

        // A second revoke is a quiet 200 and does not call the console again.
        const calls = consoleState.calls.length;
        assert.equal((await revoke(origin, rotated.body.access_token)).status, 200);
        assert.equal(consoleState.calls.length, calls);
        assertNoSecretsLogged(logs, [issued.body.access_token, rotated.body.refresh_token]);
    });
});

test("revoke: unconfirmed key retirement answers 503 revocation_incomplete and a retry finishes it", async () => {
    await withServer(WORKSPACE_ENV, async (origin) => {
        const issued = await exchange(origin, idToken());
        const family = consoleState.calls[0].body.family_id;
        consoleState.mode = "retire-fail";
        const out = await revoke(origin, issued.body.refresh_token);
        assert.equal(out.status, 503);
        assert.equal(JSON.parse(out.body).error, "revocation_incomplete");
        // The family is revoked anyway: no silent reconnection.
        assert.equal((await search(origin, issued.body.access_token)).status, 401);
        assert.equal((await refresh(origin, issued.body.refresh_token)).status, 400);
        assert.equal(consoleState.keys.has(family), true, "key not yet retired");

        consoleState.mode = "ok";
        const retry = await revoke(origin, issued.body.refresh_token);
        assert.equal(retry.status, 200);
        assert.equal(consoleState.keys.has(family), false, "retry retired the key");
        // Done: a third call no longer reaches the console.
        const calls = consoleState.calls.length;
        assert.equal((await revoke(origin, issued.body.refresh_token)).status, 200);
        assert.equal(consoleState.calls.length, calls);
    });
});

test("revoke: a reused refresh token revokes the family and retires its key", async () => {
    await withServer(WORKSPACE_ENV, async (origin) => {
        const issued = await exchange(origin, idToken());
        const family = consoleState.calls[0].body.family_id;
        assert.equal((await refresh(origin, issued.body.refresh_token)).status, 200);
        assert.equal((await refresh(origin, issued.body.refresh_token)).status, 400);
        assert.equal(consoleState.keys.has(family), false);
        assert.equal(consoleState.calls.at(-1).body.action, "retire");
    });
});

test("generic MCP clients: revoke never calls the console", async () => {
    await withServer(WORKSPACE_ENV, async (origin) => {
        // A token unknown to this server, and a generic revoke, stay quiet 200s.
        assert.equal((await revoke(origin, "dsort_" + "x".repeat(43), "dsocid_generic")).status, 200);
        assert.equal(consoleState.calls.length, 0);
    });
});
