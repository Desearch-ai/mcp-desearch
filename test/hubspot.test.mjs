import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { handleMcpHttpRequest } from "../build/http.js";
import {
    HUBSPOT_SCOPES,
    buildQueries,
    setHubspotFetchForTests,
    setHubspotKvForTests,
} from "../build/hubspot/http.js";
import { canonicalSignatureUri, verifyV3 } from "../build/hubspot/signature.js";
import { removeKeyResult, saveKeyResult } from "../hubspot-app/src/app/settings/keyResult.mjs";

const ISSUER = "https://mcp.example.test";
const CLIENT_ID = "hs-client-id-test";
const CLIENT_SECRET = "hs-client-secret-test";
const CANARY_KEY = "dt_canary_hubspot_key_do_not_leak_7f3a";
const ACCESS = "hs_access_canary_token";
const REFRESH = "hs_refresh_canary_token";
const PORTAL = "149933999";

// ---------- helpers ----------

/** HubSpot's own Node example for signature v3 (request-validation docs), kept independent of the code under test. */
function hubspotSign(method, uri, body, timestamp, secret = CLIENT_SECRET) {
    let u = uri.split("#")[0];
    const q = u.indexOf("?");
    if (q !== -1) {
        const map = {
            "%3A": ":", "%2F": "/", "%3F": "?", "%40": "@", "%21": "!", "%24": "$",
            "%27": "'", "%28": "(", "%29": ")", "%2A": "*", "%2C": ",", "%3B": ";",
        };
        u = u.slice(0, q + 1) + u.slice(q + 1).replace(/%3A|%2F|%3F|%40|%21|%24|%27|%28|%29|%2A|%2C|%3B/g, (m) => map[m]);
    }
    return createHmac("sha256", secret).update(`${method}${u}${body}${timestamp}`).digest("base64");
}

class MapKv {
    rows = new Map();
    async get(key) { return this.rows.has(key) ? this.rows.get(key) : null; }
    async getDel(key) { const v = await this.get(key); this.rows.delete(key); return v; }
    async set(key, value) { this.rows.set(key, value); }
    async del(key) { this.rows.delete(key); }
    dump() { return [...this.rows.entries()].map(([k, v]) => `${k}=${v}`).join("\n"); }
}

function captureConsole() {
    const lines = [];
    const saved = {};
    for (const level of ["log", "info", "warn", "error"]) {
        saved[level] = console[level];
        console[level] = (...args) => lines.push(args.map(String).join(" "));
    }
    return {
        text: () => lines.join("\n"),
        restore: () => Object.assign(console, saved),
    };
}

/**
 * Fake HubSpot + Desearch. `calls` records every outbound request.
 * Behaviour is switched per test through `fake.*` fields.
 */
function makeFake() {
    const fake = {
        calls: [],
        tokenStatus: 200,
        tokenBody: null,
        refreshStatus: 200,
        refreshBody: null,
        crmStatus: 200,
        crmProps: { name: "Acme Robotics", domain: "acme.example" },
        webStatus: 200,
        xStatus: 200,
        keyCheckStatus: 200,
        keyScope: "account_wide",
    };
    fake.fetch = async (input, init = {}) => {
        const url = new URL(String(input));
        const body = typeof init.body === "string" ? init.body : "";
        const headers = new Headers(init.headers ?? {});
        fake.calls.push({ url: url.toString(), method: init.method ?? "GET", body, auth: headers.get("authorization") });
        const reply = (status, data) =>
            new Response(typeof data === "string" ? data : JSON.stringify(data), {
                status,
                headers: { "Content-Type": "application/json" },
            });
        if (url.pathname === "/oauth/v3/token") {
            const form = new URLSearchParams(body);
            if (form.get("grant_type") === "refresh_token") {
                return reply(
                    fake.refreshStatus,
                    fake.refreshBody ?? { access_token: "hs_access_refreshed", refresh_token: REFRESH, expires_in: 1800 }
                );
            }
            return reply(
                fake.tokenStatus,
                fake.tokenBody ?? {
                    access_token: ACCESS,
                    refresh_token: REFRESH,
                    expires_in: 1800,
                    hub_id: Number(PORTAL),
                    scopes: [...HUBSPOT_SCOPES],
                    token_type: "bearer",
                }
            );
        }
        if (url.pathname.startsWith("/crm/v3/objects/")) {
            return reply(fake.crmStatus, fake.crmStatus === 200 ? { id: "1", properties: fake.crmProps } : { status: "error" });
        }
        if (url.pathname === "/desearch/auth/key-scope") {
            return reply(fake.keyCheckStatus, { key_scope: fake.keyScope });
        }
        if (url.pathname === "/web") {
            return reply(
                fake.webStatus,
                fake.webStatus === 200
                    ? { data: [{ title: "Acme Robotics", link: "https://acme.example/", snippet: "Robots." }] }
                    : { detail: "error" }
            );
        }
        if (url.pathname === "/twitter") {
            return reply(
                fake.xStatus,
                fake.xStatus === 200
                    ? [{ id: "42", text: "Acme ships a robot", created_at: "Fri Dec 05 10:00:00 +0000 2026", user: { username: "acme" } }]
                    : { detail: "error" }
            );
        }
        return reply(404, { error: "unexpected " + url });
    };
    return fake;
}

function setup(t) {
    const saved = {};
    const vars = {
        OAUTH_ISSUER: ISSUER,
        HUBSPOT_CLIENT_ID: CLIENT_ID,
        HUBSPOT_CLIENT_SECRET: CLIENT_SECRET,
        HUBSPOT_API_BASE: "https://api.hubapi.test",
        HUBSPOT_AUTHORIZE_URL: "https://app.hubspot.test/oauth/authorize",
        DESEARCH_API_BASE: "https://api.desearch.test",
        HUBSPOT_APP_ID: undefined,
        CRON_SECRET: undefined,
    };
    for (const [key, value] of Object.entries(vars)) {
        saved[key] = process.env[key];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
    const kv = new MapKv();
    const fake = makeFake();
    setHubspotKvForTests(kv);
    setHubspotFetchForTests(fake.fetch);
    const logs = captureConsole();
    t.after(() => {
        logs.restore();
        setHubspotKvForTests(null);
        setHubspotFetchForTests(null);
        for (const [key, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    });
    return { kv, fake, logs };
}

async function install() {
    const res = await handleMcpHttpRequest(new Request(`${ISSUER}/hubspot/oauth/install`));
    const location = new URL(res.headers.get("location"));
    const state = location.searchParams.get("state");
    const cookie = res.headers.get("set-cookie").split(";")[0];
    return { res, location, state, cookie };
}

async function callback({ state, cookie, code = "code-123", extra = "" }) {
    const qs = new URLSearchParams();
    if (code) qs.set("code", code);
    if (state !== undefined) qs.set("state", state);
    return handleMcpHttpRequest(
        new Request(`${ISSUER}/hubspot/oauth/callback?${qs}${extra}`, { headers: cookie ? { cookie } : {} })
    );
}

async function installed() {
    const { state, cookie } = await install();
    const res = await callback({ state, cookie });
    assert.equal(res.status, 200);
}

function signedQuery(portalId = PORTAL) {
    return `userId=7&portalId=${portalId}&userEmail=admin%40example.test&appId=555`;
}

async function signed(method, route, body, opts = {}) {
    const query = opts.query ?? signedQuery();
    const publicUrl = `${ISSUER}/hubspot/${route}?${query}`;
    const requestUrl = opts.requestUrl ?? publicUrl;
    const raw = body === undefined ? "" : JSON.stringify(body);
    const timestamp = String(opts.timestamp ?? Date.now());
    const signature = opts.signature ?? hubspotSign(method, opts.signedUrl ?? publicUrl, opts.signedBody ?? raw, timestamp, opts.secret);
    const headers = { "content-type": "application/json" };
    if (!opts.noSignature) {
        headers["x-hubspot-signature-v3"] = signature;
        headers["x-hubspot-request-timestamp"] = timestamp;
    }
    return handleMcpHttpRequest(
        new Request(requestUrl, { method, headers, body: method === "GET" ? undefined : raw })
    );
}

async function saveKey() {
    const res = await signed("POST", "settings/key", { apiKey: CANARY_KEY });
    assert.equal(res.status, 200);
}

const CARD = { objectTypeId: "0-2", objectId: "1001" };

// ---------- signature unit ----------

test("signature v3: query decoding matches HubSpot's list, path left as is", () => {
    assert.equal(
        canonicalSignatureUri("https://h.test/a%2Fb?x=a%3Ab%2fc%40d%20e#frag"),
        "https://h.test/a%2Fb?x=a:b/c@d%20e"
    );
    const ts = String(Date.now());
    const uri = "https://h.test/hubspot/card?portalId=1&userEmail=a%40b.c";
    const good = hubspotSign("POST", uri, "{}", ts);
    assert.deepEqual(verifyV3({ secret: CLIENT_SECRET, method: "POST", uris: [uri], body: "{}", signature: good, timestamp: ts }), { ok: true });
    assert.equal(verifyV3({ secret: "other", method: "POST", uris: [uri], body: "{}", signature: good, timestamp: ts }).ok, false);
    const old = String(Date.now() - 5 * 60 * 1000 - 1000);
    assert.deepEqual(
        verifyV3({ secret: CLIENT_SECRET, method: "POST", uris: [uri], body: "{}", signature: hubspotSign("POST", uri, "{}", old), timestamp: old }),
        { ok: false, reason: "stale" }
    );
});

// ---------- install and callback ----------

test("install: redirects to HubSpot with exactly the approved scopes, the exact redirect and a state cookie", async (t) => {
    const { kv } = setup(t);
    const { res, location, state, cookie } = await install();
    assert.equal(res.status, 302);
    assert.equal(location.origin + location.pathname, "https://app.hubspot.test/oauth/authorize");
    assert.equal(location.searchParams.get("client_id"), CLIENT_ID);
    assert.equal(location.searchParams.get("redirect_uri"), `${ISSUER}/hubspot/oauth/callback`);
    assert.equal(location.searchParams.get("scope"), "oauth crm.objects.companies.read crm.objects.contacts.read");
    assert.equal(location.searchParams.get("optional_scope"), null);
    assert.match(state, /^hss_/);
    assert.equal(cookie, `hubspot_oauth_state=${state}`);
    assert.match(res.headers.get("set-cookie"), /HttpOnly; Secure; SameSite=Lax/);
    assert.equal([...kv.rows.keys()].filter((k) => k.startsWith("desearch:hubspot:state:")).length, 1);
    assert.ok(![...kv.rows.keys()].some((k) => k.includes(state)), "state stored hashed");
});

test("settings page: the key field is masked, Save follows typing, placeholder is the real key prefix", () => {
    const src = readFileSync(new URL("../hubspot-app/src/app/settings/DesearchSettings.tsx", import.meta.url), "utf8");
    const input = src.slice(src.indexOf("<Input"), src.indexOf("/>", src.indexOf("<Input")));
    assert.match(input, /type="password"/);
    assert.match(input, /onInput=/);
    assert.match(input, /placeholder="dsr_\.\.\."/);
});

test("settings page: Remove key reports success only when the backend removed it (Anano FAIL 12-08)", async (t) => {
    // Failure: a 500 (storage down) must not say "Key removed".
    const failed = removeKeyResult(500, { error: "internal_error" });
    assert.equal(failed.ok, false);
    assert.equal(failed.variant, "danger");
    assert.doesNotMatch(failed.text, /Key removed/);
    assert.match(failed.text, /HTTP 500/);
    assert.equal(removeKeyResult(503, { error: "storage_unavailable" }).ok, false);
    assert.equal(removeKeyResult(401, { error: "invalid_signature" }).ok, false);
    assert.equal(removeKeyResult(200, null).ok, false, "unreadable body");
    assert.equal(removeKeyResult(200, { keyConfigured: true }).ok, false, "200 that still reports a key");
    // Success: what the real backend answers.
    const { kv } = setup(t);
    await installed();
    await saveKey();
    const res = await signed("DELETE", "settings/key");
    const body = await res.json();
    const ok = removeKeyResult(res.status, body);
    assert.equal(ok.ok, true);
    assert.match(ok.text, /Key removed/);
    assert.ok(!JSON.parse(kv.rows.get(`desearch:hubspot:portal:${PORTAL}`)).keyCiphertext);
    // The page source routes DELETE through the helper and never hard-codes success.
    const src = readFileSync(new URL("../hubspot-app/src/app/settings/DesearchSettings.tsx", import.meta.url), "utf8");
    const removeFn = src.slice(src.indexOf("const remove = async"), src.indexOf("if (!status && !message)"));
    assert.match(removeFn, /removeKeyResult\(response\.status, body\)/);
    assert.doesNotMatch(removeFn, /variant: "success"/);
});

test("settings page: Save key reports success only on a stored key", async (t) => {
    assert.equal(saveKeyResult(500, { error: "internal_error" }).ok, false);
    assert.equal(saveKeyResult(400, { error: "invalid_key", message: "That API key was rejected." }).text, "That API key was rejected.");
    assert.equal(saveKeyResult(200, {}).ok, false);
    setup(t);
    await installed();
    const res = await signed("POST", "settings/key", { apiKey: CANARY_KEY });
    assert.equal(saveKeyResult(res.status, await res.json()).ok, true);
});

test("app config: scopes, redirect and fetch URL match the backend contract", () => {
    const app = JSON.parse(readFileSync(new URL("../hubspot-app/src/app/app-hsmeta.json", import.meta.url)));
    assert.equal(app.config.auth.type, "oauth");
    assert.deepEqual(app.config.auth.requiredScopes, [...HUBSPOT_SCOPES]);
    assert.deepEqual(app.config.auth.optionalScopes, []);
    assert.deepEqual(app.config.auth.conditionallyRequiredScopes ?? [], []);
    assert.deepEqual(app.config.auth.redirectUrls, ["https://mcp.desearch.ai/hubspot/oauth/callback"]);
    assert.deepEqual(app.config.permittedUrls.fetch, ["https://mcp.desearch.ai/hubspot/"]);
    for (const file of ["cards/DesearchResearch.tsx", "settings/DesearchSettings.tsx"]) {
        const src = readFileSync(new URL(`../hubspot-app/src/app/${file}`, import.meta.url), "utf8");
        assert.match(src, /const BACKEND = "https:\/\/mcp\.desearch\.ai\/hubspot";/, file);
    }
});

test("app copy says X posts, not recent X posts (the X search sends no date filter or Latest sort)", () => {
    for (const file of ["app-hsmeta.json", "cards/desearch-research-hsmeta.json", "cards/DesearchResearch.tsx", "../../README.md"]) {
        const src = readFileSync(new URL(`../hubspot-app/src/app/${file}`, import.meta.url), "utf8");
        assert.doesNotMatch(src, /recent X/i, file);
    }
});

test("callback: valid state exchanges the code with the exact redirect and seals tokens per portal", async (t) => {
    const { kv, fake } = setup(t);
    const { state, cookie } = await install();
    const res = await callback({ state, cookie });
    assert.equal(res.status, 200);
    assert.match(await res.text(), /Desearch is connected/);
    assert.match(res.headers.get("set-cookie"), /Max-Age=0/);
    const exchange = fake.calls.find((c) => c.url.endsWith("/oauth/v3/token"));
    const form = new URLSearchParams(exchange.body);
    assert.equal(form.get("grant_type"), "authorization_code");
    assert.equal(form.get("redirect_uri"), `${ISSUER}/hubspot/oauth/callback`);
    assert.equal(form.get("client_id"), CLIENT_ID);
    assert.equal(form.get("client_secret"), CLIENT_SECRET);
    assert.equal(form.get("code"), "code-123");
    const row = JSON.parse(kv.rows.get(`desearch:hubspot:portal:${PORTAL}`));
    assert.equal(row.portalId, PORTAL);
    assert.ok(row.accessCiphertext && row.refreshCiphertext);
    assert.ok(!kv.dump().includes(ACCESS) && !kv.dump().includes(REFRESH), "tokens are not stored in plain text");
    assert.deepEqual(JSON.parse(kv.rows.get("desearch:hubspot:portals")), [PORTAL]);
});

test("callback: wrong, missing, replayed or cookie-less state is refused before any token call", async (t) => {
    const { kv, fake } = setup(t);
    const { state, cookie } = await install();
    assert.equal((await callback({ state: "hss_forged", cookie: "hubspot_oauth_state=hss_forged" })).status, 400);
    assert.equal((await callback({ state: undefined, cookie })).status, 400);
    const { state: s2 } = await install();
    assert.equal((await callback({ state: s2, cookie: "" })).status, 400, "no cookie");
    const { state: s3 } = await install();
    assert.equal((await callback({ state: s3, cookie })).status, 400, "cookie for another state");
    assert.equal(fake.calls.length, 0);
    assert.equal(kv.rows.has(`desearch:hubspot:portal:${PORTAL}`), false);
});

test("callback: a state is single-use", async (t) => {
    const { fake } = setup(t);
    const { state, cookie } = await install();
    assert.equal((await callback({ state, cookie })).status, 200);
    const calls = fake.calls.length;
    assert.equal((await callback({ state, cookie })).status, 400);
    assert.equal(fake.calls.length, calls);
});

test("callback: wrong redirect (issuer changed since install, or HubSpot refuses the redirect) stores nothing", async (t) => {
    const { kv, fake } = setup(t);
    const { state, cookie } = await install();
    process.env.OAUTH_ISSUER = "https://other.example.test";
    const moved = await handleMcpHttpRequest(
        new Request(`https://other.example.test/hubspot/oauth/callback?code=c&state=${state}`, { headers: { cookie } })
    );
    assert.equal(moved.status, 400);
    assert.equal(fake.calls.length, 0);
    process.env.OAUTH_ISSUER = ISSUER;
    const again = await install();
    fake.tokenStatus = 400;
    fake.tokenBody = { status: "BAD_REDIRECT_URI", message: "redirect_uri does not match" };
    assert.equal((await callback(again)).status, 400);
    assert.equal(kv.rows.has(`desearch:hubspot:portal:${PORTAL}`), false);
});

test("callback: HubSpot error param, missing scope or missing hub_id stores nothing", async (t) => {
    const { kv, fake } = setup(t);
    let s = await install();
    assert.equal((await callback({ ...s, code: "", extra: "&error=access_denied" })).status, 400);
    s = await install();
    fake.tokenBody = { access_token: ACCESS, refresh_token: REFRESH, expires_in: 1800, hub_id: 1, scopes: ["oauth"] };
    assert.equal((await callback(s)).status, 400);
    s = await install();
    fake.tokenBody = { access_token: ACCESS, refresh_token: REFRESH, expires_in: 1800, scopes: [...HUBSPOT_SCOPES] };
    assert.equal((await callback(s)).status, 502);
    assert.equal([...kv.rows.keys()].some((k) => k.startsWith("desearch:hubspot:portal:")), false);
});

test("oauth routes: wrong method 405, unconfigured client 503", async (t) => {
    setup(t);
    assert.equal((await handleMcpHttpRequest(new Request(`${ISSUER}/hubspot/oauth/install`, { method: "POST" }))).status, 405);
    delete process.env.HUBSPOT_CLIENT_SECRET;
    assert.equal((await handleMcpHttpRequest(new Request(`${ISSUER}/hubspot/oauth/install`))).status, 503);
    assert.equal((await signed("GET", "settings")).status, 503);
});

// ---------- signatures on HubSpot calls ----------

test("signed routes: missing, bad, stale, future, tampered body or tampered portal get 401", async (t) => {
    const { kv } = setup(t);
    await installed();
    await saveKey();
    const before = kv.dump();
    assert.equal((await signed("POST", "card", CARD, { noSignature: true })).status, 401);
    assert.equal((await signed("POST", "card", CARD, { secret: "wrong-secret" })).status, 401);
    assert.equal((await signed("POST", "card", CARD, { timestamp: Date.now() - 6 * 60 * 1000 })).status, 401);
    assert.equal((await signed("POST", "card", CARD, { timestamp: Date.now() + 6 * 60 * 1000 })).status, 401);
    assert.equal((await signed("POST", "card", CARD, { signedBody: JSON.stringify({ ...CARD, objectId: "9" }) })).status, 401);
    const other = `${ISSUER}/hubspot/card?${signedQuery("1")}`;
    assert.equal((await signed("POST", "card", CARD, { signedUrl: other })).status, 401);
    assert.equal((await signed("DELETE", "settings/key", undefined, { secret: "wrong-secret" })).status, 401);
    assert.equal((await signed("POST", "webhooks", [{ action: "APP_UNINSTALL", portalId: Number(PORTAL) }], { noSignature: true })).status, 401);
    assert.equal(kv.dump(), before, "rejected requests changed nothing");
    const body = await (await signed("POST", "card", CARD, { secret: "wrong-secret" })).json();
    assert.deepEqual(body, { error: "invalid_signature" });
});

test("signed routes: HUBSPOT_APP_ID pins the calling app", async (t) => {
    setup(t);
    await installed();
    process.env.HUBSPOT_APP_ID = "999";
    const wrong = await signed("GET", "settings");
    assert.equal(wrong.status, 401);
    assert.deepEqual(await wrong.json(), { error: "wrong_app" });
    process.env.HUBSPOT_APP_ID = "555";
    assert.equal((await signed("GET", "settings")).status, 200);
});

test("signed routes: the Vercel rewrite URL verifies against the public URL HubSpot signed", async (t) => {
    setup(t);
    await installed();
    const query = signedQuery();
    const res = await signed("GET", "settings", undefined, {
        requestUrl: `https://deploy-abc.vercel.app/api/hubspot?${query}&hubspot_path=settings`,
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { installed: true, keyConfigured: false, keySavedAt: null });
});

test("vercel.json: the HubSpot rewrite adds only hubspot_path (an extra capture param breaks signature v3)", () => {
    const config = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url)));
    const rules = config.rewrites.filter((r) => r.source.startsWith("/hubspot"));
    assert.deepEqual(rules, [{ source: "/hubspot/:hubspot_path*", destination: "/api/hubspot" }]);
});

test("signed routes: the URL exactly as Vercel delivered it on the Preview (12-06) verifies", async (t) => {
    setup(t);
    await installed();
    // Live shape: http scheme, deployment path, original query, then hubspot_path appended by the rewrite.
    const query = signedQuery();
    const res = await signed("GET", "settings", undefined, {
        requestUrl: `http://mcp.example.test/api/hubspot?${query}&hubspot_path=settings`,
    });
    assert.equal(res.status, 200);
    const withExtra = await signed("GET", "settings", undefined, {
        requestUrl: `http://mcp.example.test/api/hubspot?${query}&hubspot_path=settings&path=settings`,
    });
    assert.equal(withExtra.status, 401, "an unexpected extra parameter is not silently dropped");
});

// ---------- settings key ----------

test("settings key: checked, sealed per portal, never returned; rejected key not stored; delete removes it", async (t) => {
    const { kv, fake } = setup(t);
    assert.equal((await signed("POST", "settings/key", { apiKey: CANARY_KEY })).status, 409, "not installed");
    await installed();
    assert.equal((await signed("POST", "settings/key", { apiKey: "  " })).status, 400);
    fake.keyCheckStatus = 401;
    const rejected = await signed("POST", "settings/key", { apiKey: CANARY_KEY });
    assert.equal(rejected.status, 400);
    assert.equal((await rejected.json()).error, "invalid_key");
    fake.keyCheckStatus = 500;
    assert.equal((await signed("POST", "settings/key", { apiKey: CANARY_KEY })).status, 503);
    assert.ok(!JSON.parse(kv.rows.get(`desearch:hubspot:portal:${PORTAL}`)).keyCiphertext);
    fake.keyCheckStatus = 200;
    fake.keyScope = "isolated";
    const isolated = await signed("POST", "settings/key", { apiKey: CANARY_KEY });
    assert.equal(isolated.status, 400);
    assert.equal((await isolated.json()).error, "invalid_key");
    assert.ok(!JSON.parse(kv.rows.get(`desearch:hubspot:portal:${PORTAL}`)).keyCiphertext);
    fake.keyScope = "account_wide";
    const saved = await signed("POST", "settings/key", { apiKey: CANARY_KEY });
    assert.equal(saved.status, 200);
    const savedText = await saved.text();
    assert.ok(!savedText.includes(CANARY_KEY));
    const check = fake.calls.filter((c) => c.url.includes("/desearch/auth/key-scope")).at(-1);
    assert.equal(check.auth, CANARY_KEY);
    assert.ok(JSON.parse(kv.rows.get(`desearch:hubspot:portal:${PORTAL}`)).keyCiphertext);
    assert.ok(!kv.dump().includes(CANARY_KEY), "key sealed at rest");
    const status = await (await signed("GET", "settings")).json();
    assert.equal(status.keyConfigured, true);
    assert.ok(!JSON.stringify(status).includes(CANARY_KEY));
    assert.equal((await signed("DELETE", "settings/key")).status, 200);
    assert.equal((await (await signed("GET", "settings")).json()).keyConfigured, false);
    assert.equal((await signed("PUT", "settings/key", {})).status, 405);
});

test("settings key: a key saved for one portal is not visible to another", async (t) => {
    setup(t);
    await installed();
    await saveKey();
    const other = await signed("GET", "settings", undefined, { query: signedQuery("777") });
    assert.deepEqual(await other.json(), { installed: false, keyConfigured: false, keySavedAt: null });
    assert.equal((await signed("POST", "card", CARD, { query: signedQuery("777") })).status, 409);
});

// ---------- card ----------

test("card: company record gives real web and X results run with the portal's own key", async (t) => {
    const { fake } = setup(t);
    await installed();
    await saveKey();
    const res = await signed("POST", "card", CARD);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.record, { type: "company", label: "Acme Robotics" });
    assert.deepEqual(body.query, { web: '"Acme Robotics" acme.example', x: '"Acme Robotics"' });
    assert.equal(body.web[0].link, "https://acme.example/");
    assert.equal(body.x[0].url, "https://x.com/acme/status/42");
    assert.deepEqual(body.errors, {});
    const crm = fake.calls.find((c) => c.url.includes("/crm/v3/objects/"));
    assert.equal(crm.url, "https://api.hubapi.test/crm/v3/objects/companies/1001?properties=name,domain");
    assert.equal(crm.auth, `Bearer ${ACCESS}`);
    for (const call of fake.calls.filter((c) => /\/(web|twitter)\?/.test(c.url))) {
        assert.equal(call.auth, CANARY_KEY);
    }
});

test("card: contact record searches name + company", async (t) => {
    const { fake } = setup(t);
    await installed();
    await saveKey();
    fake.crmProps = { firstname: "Ada", lastname: "Lovelace", company: "Analytical Engines" };
    const body = await (await signed("POST", "card", { objectTypeId: "0-1", objectId: "5" })).json();
    assert.deepEqual(body.query, { web: '"Ada Lovelace" Analytical Engines', x: '"Ada Lovelace"' });
    assert.ok(fake.calls.some((c) => c.url.includes("/crm/v3/objects/contacts/5?properties=firstname,lastname,company")));
});

test("card: missing key, not installed, bad record, empty record spend nothing", async (t) => {
    const { fake } = setup(t);
    assert.equal((await signed("POST", "card", CARD)).status, 409);
    await installed();
    const missing = await signed("POST", "card", CARD);
    assert.equal(missing.status, 409);
    assert.equal((await missing.json()).error, "missing_key");
    await saveKey();
    assert.equal((await signed("POST", "card", { objectTypeId: "0-3", objectId: "1" })).status, 400);
    assert.equal((await signed("POST", "card", { objectTypeId: "0-2", objectId: "../x" })).status, 400);
    assert.equal((await signed("POST", "card", CARD, { query: "userId=7&appId=555" })).status, 400, "no portal id");
    fake.crmProps = { name: "", domain: "" };
    const empty = await signed("POST", "card", CARD);
    assert.equal(empty.status, 422);
    fake.crmStatus = 404;
    assert.equal((await signed("POST", "card", CARD)).status, 404);
    assert.equal(fake.calls.filter((c) => /\/(web|twitter)\?/.test(c.url)).length, 0, "no Desearch search was paid for");
});

test("card: Desearch upstream failures map to clear errors; one failing source still returns the other", async (t) => {
    const { fake } = setup(t);
    await installed();
    await saveKey();
    fake.xStatus = 500;
    const partial = await (await signed("POST", "card", CARD)).json();
    assert.equal(partial.web.length, 1);
    assert.deepEqual(partial.x, []);
    assert.deepEqual(partial.errors, { x: "unavailable" });
    fake.webStatus = 500;
    assert.equal((await signed("POST", "card", CARD)).status, 502);
    fake.webStatus = 401;
    fake.xStatus = 401;
    const rejected = await signed("POST", "card", CARD);
    assert.equal(rejected.status, 409);
    assert.equal((await rejected.json()).error, "key_rejected");
    fake.webStatus = 402;
    fake.xStatus = 402;
    assert.equal((await (await signed("POST", "card", CARD)).json()).error, "no_balance");
});

test("card: expired access token is refreshed; a refused refresh (uninstalled) deletes the portal", async (t) => {
    const { kv, fake } = setup(t);
    await installed();
    await saveKey();
    const key = `desearch:hubspot:portal:${PORTAL}`;
    const row = JSON.parse(kv.rows.get(key));
    row.accessExpiresAt = Date.now() - 1000;
    kv.rows.set(key, JSON.stringify(row));
    assert.equal((await signed("POST", "card", CARD)).status, 200);
    assert.ok(fake.calls.some((c) => c.url.includes("/crm/") && c.auth === "Bearer hs_access_refreshed"));
    const again = JSON.parse(kv.rows.get(key));
    again.accessExpiresAt = Date.now() - 1000;
    kv.rows.set(key, JSON.stringify(again));
    fake.refreshStatus = 400;
    fake.refreshBody = { status: "BAD_REFRESH_TOKEN", message: "missing or unknown refresh token" };
    const gone = await signed("POST", "card", CARD);
    assert.equal(gone.status, 409);
    assert.equal((await gone.json()).error, "not_installed");
    assert.equal(kv.rows.has(key), false);
    assert.equal(kv.rows.has("desearch:hubspot:portals"), false);
});

test("card: a refresh that fails for another reason keeps the install", async (t) => {
    const { kv, fake } = setup(t);
    await installed();
    await saveKey();
    const key = `desearch:hubspot:portal:${PORTAL}`;
    const row = JSON.parse(kv.rows.get(key));
    row.accessExpiresAt = 0;
    kv.rows.set(key, JSON.stringify(row));
    fake.refreshStatus = 503;
    fake.refreshBody = { status: "error" };
    assert.equal((await signed("POST", "card", CARD)).status, 502);
    assert.ok(kv.rows.has(key));
});

// ---------- uninstall ----------

test("uninstall webhook (signed) deletes the portal's tokens and key; other portals stay", async (t) => {
    const { kv } = setup(t);
    await installed();
    await saveKey();
    kv.rows.set("desearch:hubspot:portal:777", JSON.stringify({ portalId: "777" }));
    kv.rows.set("desearch:hubspot:portals", JSON.stringify([PORTAL, "777"]));
    const res = await signed("POST", "webhooks", {
        journalEvents: [{ type: "app_lifecycle_event", action: "APP_UNINSTALL", portalId: Number(PORTAL), eventTypeId: "4-1916193" }],
    }, { query: "" });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { removed: 1 });
    assert.equal(kv.rows.has(`desearch:hubspot:portal:${PORTAL}`), false);
    assert.ok(kv.rows.has("desearch:hubspot:portal:777"));
    assert.deepEqual(JSON.parse(kv.rows.get("desearch:hubspot:portals")), ["777"]);
    const install = await signed("POST", "webhooks", [{ action: "APP_INSTALL", portalId: 777 }], { query: "" });
    assert.deepEqual(await install.json(), { removed: 0 });
});

test("sweep: hidden without CRON_SECRET; deletes portals whose refresh HubSpot refuses", async (t) => {
    const { kv, fake } = setup(t);
    await installed();
    assert.equal((await handleMcpHttpRequest(new Request(`${ISSUER}/hubspot/sweep`))).status, 404);
    process.env.CRON_SECRET = "cron-test";
    assert.equal((await handleMcpHttpRequest(new Request(`${ISSUER}/hubspot/sweep`, { headers: { authorization: "Bearer nope" } }))).status, 404);
    const ok = await handleMcpHttpRequest(new Request(`${ISSUER}/hubspot/sweep`, { headers: { authorization: "Bearer cron-test" } }));
    assert.deepEqual(await ok.json(), { checked: 1, removed: 0 });
    fake.refreshStatus = 400;
    fake.refreshBody = { status: "BAD_REFRESH_TOKEN" };
    const swept = await handleMcpHttpRequest(new Request(`${ISSUER}/hubspot/sweep`, { headers: { authorization: "Bearer cron-test" } }));
    assert.deepEqual(await swept.json(), { checked: 1, removed: 1 });
    assert.equal(kv.rows.has(`desearch:hubspot:portal:${PORTAL}`), false);
});

// ---------- leaks ----------

test("canary: the Desearch key and HubSpot tokens never appear in responses, logs or the store", async (t) => {
    const { kv, fake, logs } = setup(t);
    const bodies = [];
    const keep = async (res) => { bodies.push(await res.clone().text()); return res; };
    const s = await install();
    await keep(await callback(s));
    await keep(await signed("POST", "settings/key", { apiKey: CANARY_KEY }));
    await keep(await signed("GET", "settings"));
    await keep(await signed("POST", "card", CARD));
    fake.webStatus = 500;
    fake.xStatus = 401;
    await keep(await signed("POST", "card", CARD));
    fake.webStatus = 401;
    await keep(await signed("POST", "card", CARD));
    fake.keyCheckStatus = 401;
    await keep(await signed("POST", "settings/key", { apiKey: CANARY_KEY + "x" }));
    fake.keyCheckStatus = 503;
    await keep(await signed("POST", "settings/key", { apiKey: CANARY_KEY }));
    fake.crmStatus = 500;
    await keep(await signed("POST", "card", CARD));
    await keep(await signed("POST", "card", CARD, { secret: "bad" }));
    const all = [bodies.join("\n"), logs.text(), kv.dump()].join("\n");
    for (const secret of [CANARY_KEY, ACCESS, REFRESH, CLIENT_SECRET]) {
        assert.ok(!all.includes(secret), `${secret.slice(0, 8)}... leaked`);
    }
});

test("buildQueries: strips quotes and URL parts", () => {
    assert.deepEqual(buildQueries("companies", { name: 'Ac"me', domain: "https://acme.io/about" }), {
        label: "Ac me",
        web: '"Ac me" acme.io',
        x: '"Ac me"',
    });
    assert.deepEqual(buildQueries("companies", { domain: "acme.io" }), { label: "acme.io", web: "acme.io", x: "acme.io" });
    assert.equal(buildQueries("contacts", { company: "X" }), null);
});

test("non-HubSpot paths are untouched", async () => {
    const res = await handleMcpHttpRequest(new Request("http://localhost/health"));
    assert.equal(res.status, 200);
    const nf = await handleMcpHttpRequest(new Request("http://localhost/hubspotx"));
    assert.equal(nf.status, 404);
});
