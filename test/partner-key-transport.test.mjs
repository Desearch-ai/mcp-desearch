import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const owners = [
    { key: "test-credential-alpha", company: "shared", name: "alpha", id: "11111111-1111-4111-8111-111111111111" },
    { key: "test-credential-bravo", company: "shared", name: "bravo", id: "22222222-2222-4222-8222-222222222222" },
    { key: "test-credential-charlie", company: "other", name: "charlie", id: "33333333-3333-4333-8333-333333333333" },
];
const [alpha, bravo, charlie] = owners;
const accountKey = "test-account-wide";
const zeroRetentionAccountKey = "test-zero-retention-account";
const people = "/desearch/people";
const companies = "/desearch/companies";
const monitors = "/desearch/monitors";

async function fakeApi(t) {
    const seen = [];
    const policySeen = [];
    const revoked = new Set();
    const api = createServer(async (req, res) => {
        let raw = "";
        for await (const chunk of req) raw += chunk;
        const url = new URL(req.url, "http://localhost");
        const key = req.headers.authorization;
        const body = raw ? JSON.parse(raw) : undefined;
        const owner = owners.find((candidate) => candidate.key === key);
        if (url.pathname === "/desearch/auth/retention-policy") {
            policySeen.push(key);
            assert.equal(raw, "");
            const known = Boolean(owner) || key === accountKey || key === zeroRetentionAccountKey;
            const denied = !known || revoked.has(key);
            const policyBody = denied
                ? { detail: "Credential rejected" }
                : key === zeroRetentionAccountKey
                    ? { policy_version: 1, zero_retention: true, index_search: true, allowed_tools: ["search-api", "search"] }
                    : { policy_version: 1, zero_retention: false, index_search: false };
            res.writeHead(denied ? 401 : 200, { "content-type": "application/json", "cache-control": "no-store" })
                .end(JSON.stringify(policyBody));
            return;
        }
        seen.push({ key, method: req.method, path: url.pathname, query: url.searchParams, body, headers: req.headers });

        function json(status, data) {
            res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data));
        }

        if ((!owner && key !== accountKey && key !== zeroRetentionAccountKey) || revoked.has(key)) {
            return json(401, { detail: "Credential rejected" });
        }
        if (url.pathname === "/desearch/auth/key-scope") {
            return json(200, { key_scope: owner ? "isolated" : "account_wide" });
        }
        if (url.pathname === "/search") {
            return json(200, { results: [{ url: "https://desearch.ai", title: "Desearch" }], cost_usd: 0.003 });
        }
        if (url.pathname === "/desearch/balance") {
            return key === accountKey
                ? json(200, { balance_usd: 22, currency: "USD" })
                : json(403, { detail: "Balance unavailable for this credential" });
        }

        if (!owner) return json(403, { detail: "No fixture for account-wide calls on this route" });

        const ids = owners.filter(({ id }) => url.pathname.includes(id) || body?.continue_from === id);
        if (ids.some((candidate) => candidate.id !== owner.id)) {
            return json(403, { detail: "Owner refused" });
        }
        if (url.searchParams.get("cursor") === "revoked-between-reads" && url.pathname.endsWith("/results")) {
            return json(401, { detail: "Credential rejected between reads" });
        }

        const task = { task_id: owner.id, status: "completed", result_count: 2, query: owner.name };
        const profile = { handle: owner.name };
        const monitor = { monitor_id: owner.id, query: owner.name };
        const next_cursor = url.searchParams.has("cursor") ? null : "2";
        if (url.pathname.endsWith("/export")) {
            res.writeHead(200, { "content-type": "text/csv" }).end(`handle\n${owner.name}\n`);
        } else if (url.pathname.endsWith("/results")) {
            json(200, { results: [{ ...profile, domain: `${owner.name}.example` }], next_cursor, has_more: next_cursor !== null });
        } else if (url.pathname.endsWith("/tasks")) {
            json(200, { tasks: [task], next_cursor });
        } else if (url.pathname.endsWith("/profiles")) {
            json(200, { profiles: [profile], next_cursor });
        } else if (url.pathname.startsWith(monitors)) {
            json(200, {
                ...monitor, monitor, monitors: [monitor], runs: [{ run_id: owner.id }], items: [{ item_id: owner.id }],
                run_id: owner.id, next_cursor, webhook_secret: `synthetic-${owner.name}`,
            });
        } else {
            json(req.method === "POST" && !url.pathname.includes("/tasks/") ? 201 : 200, task);
        }
    });
    api.listen(0, "127.0.0.1");
    await once(api, "listening");
    t.after(() => new Promise((resolve) => api.close(resolve)));
    return { base: `http://127.0.0.1:${api.address().port}`, seen, policySeen, revoked };
}

function operations(id) {
    const task = { task_id: id };
    const monitor = { monitor_id: id };
    return [
        ...["x", "youtube", "linkedin", "tiktok"].map((platform) =>
            ["people-search", { platform, query: "A synthetic query", idempotency_key: "same" }, [`POST ${people}/search/${platform}`]]),
        ["people-search-tasks", {}, [`GET ${people}/tasks`]],
        ["people-search-status", task, [`GET ${people}/tasks/${id}`, `GET ${people}/tasks/${id}/results`]],
        ["people-profiles", { platform: "x" }, [`GET ${people}/profiles`]],
        ["people-search-export", task, [`GET ${people}/tasks/${id}/export`]],
        ["people-search-export", { platform: "x" }, [`GET ${people}/profiles/export`]],
        ["company-search", { query: "A synthetic company query", continue_from: id, idempotency_key: "same" }, [`POST ${companies}/search`]],
        ["company-enrich", { domains: ["synthetic.example"], idempotency_key: "same" }, [`POST ${companies}/enrich`]],
        ["company-search-tasks", {}, [`GET ${companies}/tasks`]],
        ["company-search-status", task, [`GET ${companies}/tasks/${id}`, `GET ${companies}/tasks/${id}/results`]],
        ...["pause", "resume", "cancel"].flatMap((action) => [
            [`people-search-${action}`, task, [`POST ${people}/tasks/${id}/${action}`]],
            [`company-search-${action}`, task, [`POST ${companies}/tasks/${id}/${action}`]],
        ]),
        ["monitor-create", { query: "A synthetic monitor" }, [`POST ${monitors}`]],
        ["monitor-estimate", {}, [`POST ${monitors}/estimate`]],
        ["monitor-list", {}, [`GET ${monitors}`]],
        ["monitor-get", monitor, [`GET ${monitors}/${id}`]],
        ["monitor-update", { ...monitor, status: "paused" }, [`PATCH ${monitors}/${id}`]],
        ["monitor-delete", monitor, [`DELETE ${monitors}/${id}`]],
        ["monitor-trigger", monitor, [`POST ${monitors}/${id}/trigger`]],
        ["monitor-runs", monitor, [`GET ${monitors}/${id}/runs`]],
        ["monitor-run", { ...monitor, run_id: id }, [`GET ${monitors}/${id}/runs/${id}`]],
        ["monitor-items", monitor, [`GET ${monitors}/${id}/items`]],
        ["monitor-webhook-test", monitor, [`POST ${monitors}/${id}/webhook/test`]],
        ["monitor-webhook-rotate-secret", monitor, [`POST ${monitors}/${id}/webhook/rotate-secret`]],
    ];
}

const pagedTools = new Set([
    "people-search-status", "company-search-status", "people-search-tasks", "company-search-tasks",
    "people-profiles", "monitor-list", "monitor-runs", "monitor-items",
]);

function resultText(result) {
    return result.content.map(({ text }) => text).join("\n");
}

async function checkForwarding(call, owner, api) {
    for (const [name, args] of operations(owner.id)) {
        const result = await call(name, args);
        assert.equal(result.isError, undefined, `${name}: ${resultText(result)}`);

        if (pagedTools.has(name)) {
            const page = JSON.parse(result.content[0].text);
            assert.match(resultText(result), new RegExp(owner.name + "|" + owner.id));
            assert.equal(page.next_cursor, "2");
            const next = await call(name, { ...args, cursor: page.next_cursor });
            assert.equal(next.isError, undefined, resultText(next));
        }
    }

    const expected = operations(owner.id).flatMap(([name, , paths]) =>
        pagedTools.has(name) ? [...paths, ...paths] : paths);
    const captured = api.seen.filter(({ key }) => key === owner.key);
    assert.deepEqual(captured.map(({ method, path }) => `${method} ${path}`), expected);
    assert.equal(captured.filter(({ query }) => query.get("cursor") === "2").length, 8);
    for (const { body, headers } of captured.filter(({ headers }) => headers["idempotency-key"])) {
        assert.equal(headers["idempotency-key"], "same");
        assert.equal(body.owner_id ?? body.api_key, undefined);
    }
    assert.equal(captured.filter(({ headers }) => headers["idempotency-key"]).length, 6);
    const continued = captured.find(({ path }) => path === `${companies}/search`);
    assert.equal(continued.body.continue_from, owner.id);
}

test("compiled MCP HTTP aliases and stdio keep API calls bound to their caller", async (t) => {
    const api = await fakeApi(t);
    process.env.DESEARCH_API_BASE = api.base;
    process.env.DESEARCH_API_KEY = accountKey;
    process.env.OAUTH_STORE = "memory";
    process.env.OAUTH_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64url");
    delete process.env.OAUTH_ISSUER;
    delete process.env.OAUTH_RESOURCE;
    delete process.env.DESEARCH_AGENTS_LINK_URL;
    delete process.env.DESEARCH_AGENTS_API_BASE;
    const { handleMcpHttpRequest } = await import("../build/http.js");
    const { default: vercel } = await import("../api/mcp.js");

    const origin = "http://127.0.0.1:12345";
    let id = 0;
    function http(alias, headers, handle = handleMcpHttpRequest) {
        return async (name, args) => {
            const response = await handle(new Request(`${origin}${alias}?api_key=${accountKey}`, {
                method: "POST",
                headers: { accept: "application/json, text/event-stream", "content-type": "application/json", ...headers },
                body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } }),
            }));
            assert.equal(response.status, 200);
            return (await response.json()).result;
        };
    }

    const callAlpha = http("/mcp", { authorization: `Bearer ${alpha.key}`, "x-api-key": accountKey });
    const callBravo = http("/mcp/", { "x-api-key": bravo.key });
    const callCharlie = http("/api/mcp", { authorization: charlie.key }, vercel.fetch);
    await Promise.all([
        checkForwarding(callAlpha, alpha, api),
        checkForwarding(callBravo, bravo, api),
        checkForwarding(callCharlie, charlie, api),
    ]);

    const rawAlias = http("/api/mcp", { authorization: alpha.key });
    const foreignCalls = [
        ["people-search-status", { task_id: bravo.id }],
        ["people-search-export", { task_id: bravo.id }],
        ["company-search-status", { task_id: charlie.id }],
        ["company-search", { query: "A synthetic query", continue_from: bravo.id }],
        ["company-search-cancel", { task_id: bravo.id }],
        ["monitor-webhook-test", { monitor_id: bravo.id }],
        ["monitor-webhook-rotate-secret", { monitor_id: charlie.id }],
    ];
    for (const [name, args] of foreignCalls) {
        const before = api.seen.length;
        const result = await rawAlias(name, args);
        assert.equal(result.isError, true);
        assert.match(resultText(result), /HTTP 403: Owner refused/);
        assert.equal(api.seen.length, before + 1);
        assert.equal(api.seen.at(-1).key, alpha.key);
    }

    const beforeSpoof = api.seen.length;
    const spoof = await callAlpha("people-search", {
        query: "A synthetic query", platform: "x", api_key: accountKey, owner_id: bravo.id, company_id: alpha.company,
    });
    assert.equal(spoof.isError, true);
    assert.equal(api.seen.length, beforeSpoof);

    for (const name of ["people-search-status", "company-search-status"]) {
        const before = api.seen.length;
        const interrupted = await callAlpha(name, { task_id: alpha.id, cursor: "revoked-between-reads" });
        assert.equal(interrupted.isError, true);
        assert.match(resultText(interrupted), /HTTP 401: Credential rejected between reads/);
        assert.equal(resultText(interrupted).includes(alpha.id), false);
        assert.deepEqual(api.seen.slice(before).map(({ key }) => key), [alpha.key, alpha.key]);
    }

    const isolatedBalance = await callAlpha("balance", {});
    assert.equal(isolatedBalance.isError, true);
    assert.match(resultText(isolatedBalance), /HTTP 403/);
    const accountBalance = await http("/mcp", { "x-api-key": accountKey })("balance", {});
    assert.deepEqual(JSON.parse(resultText(accountBalance)), { balance_usd: 22, currency: "USD" });

    const redirectUri = "https://chatgpt.com/connector/oauth/callback-isolation-test";
    const registration = await handleMcpHttpRequest(new Request(`${origin}/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ redirect_uris: [redirectUri], client_name: "Synthetic OAuth client" }),
    }));
    assert.equal(registration.status, 201);
    const { client_id } = await registration.json();
    const verifier = "v".repeat(64);
    const resource = `${origin}/mcp`;
    const postForm = (path, fields) => handleMcpHttpRequest(new Request(`${origin}${path}`, {
        method: "POST",
        headers: { origin },
        body: new URLSearchParams(fields),
    }));
    const authorize = (apiKey) => postForm("/authorize", {
        response_type: "code",
        client_id,
        redirect_uri: redirectUri,
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
        resource,
        state: "synthetic",
        api_key: apiKey,
        decision: "allow",
    });

    const beforeOAuth = api.seen.length;
    for (const owner of [alpha, bravo]) {
        const denied = await authorize(owner.key);
        assert.equal(denied.status, 400);
        assert.equal(denied.headers.get("location"), null);
        assert.equal((await denied.text()).includes(owner.key), false);
    }
    const deniedZr = await authorize(zeroRetentionAccountKey);
    assert.equal(deniedZr.status, 400);
    assert.equal(deniedZr.headers.get("location"), null);
    const deniedZrHtml = await deniedZr.text();
    assert.match(deniedZrHtml, /Zero-retention/i);
    assert.match(deniedZrHtml, /Authorization: Bearer/);
    assert.equal(deniedZrHtml.includes(zeroRetentionAccountKey), false);

    const allowed = await authorize(accountKey);
    assert.equal(allowed.status, 302);
    const code = new URL(allowed.headers.get("location")).searchParams.get("code");
    assert.ok(code);
    assert.deepEqual(api.seen.slice(beforeOAuth).map(({ key, path }) => [key, path]),
        [alpha.key, bravo.key, zeroRetentionAccountKey, accountKey].map((key) => [key, "/desearch/auth/key-scope"]));

    // Zero-retention account-wide key works via direct Authorization: Bearer on /mcp/web with Cache-Control: no-store.
    const zrWebResponse = await handleMcpHttpRequest(new Request(`${origin}/mcp/web`, {
        method: "POST",
        headers: { accept: "application/json, text/event-stream", "content-type": "application/json", authorization: `Bearer ${zeroRetentionAccountKey}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name: "search-api", arguments: { query: "desearch" } } }),
    }));
    assert.equal(zrWebResponse.status, 200);
    assert.equal(zrWebResponse.headers.get("cache-control"), "no-store");
    assert.equal((await zrWebResponse.json()).result.isError, undefined);

    const beforeZrExtract = api.seen.length;
    const zrExtract = await http("/mcp/web", { authorization: `Bearer ${zeroRetentionAccountKey}` })("extract", { url: "https://desearch.ai" });
    assert.equal(zrExtract.isError, true);
    assert.match(resultText(zrExtract), /zero_retention_route_unavailable/);
    assert.equal(api.seen.length, beforeZrExtract);
    const exchanged = await postForm("/token", {
        grant_type: "authorization_code",
        client_id,
        redirect_uri: redirectUri,
        code_verifier: verifier,
        resource,
        code,
    });
    assert.equal(exchanged.status, 200);
    const { access_token } = await exchanged.json();
    const oauthTool = http("/mcp", { authorization: `Bearer ${access_token}` });
    const oauthBalance = await oauthTool("balance", {});
    assert.deepEqual(JSON.parse(resultText(oauthBalance)), { balance_usd: 22, currency: "USD" });
    assert.equal(api.seen.at(-1).key, accountKey);
    api.revoked.add(accountKey);
    const deniedOAuth = await oauthTool("balance", {});
    assert.match(resultText(deniedOAuth), /HTTP 401: Credential rejected/);
    assert.equal(api.policySeen.at(-1), accountKey);

    api.seen.length = 0;
    const transport = new StdioClientTransport({
        command: process.execPath,
        args: ["build/index.js"],
        env: { DESEARCH_API_KEY: alpha.key, DESEARCH_API_BASE: api.base, DESEARCH_MCP_LEGACY_TOOLS: process.env.DESEARCH_MCP_LEGACY_TOOLS ?? "" },
        stderr: "pipe",
    });
    const client = new Client({ name: "isolation-test", version: "1.0" });
    await client.connect(transport);
    try {
        await checkForwarding((name, args) => client.callTool({ name, arguments: args }), alpha, api);
        api.revoked.add(alpha.key);
        const before = api.seen.length;
        const denied = await client.callTool({ name: "monitor-webhook-rotate-secret", arguments: { monitor_id: alpha.id } });
        assert.match(resultText(denied), /HTTP 401: Credential rejected/);
        assert.equal(api.seen.length, before);
        assert.equal(api.policySeen.at(-1), alpha.key);
    } finally {
        await client.close();
    }
});
