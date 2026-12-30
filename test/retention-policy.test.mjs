import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher } from "undici";
import { createDesearchMcpServer } from "../build/server.js";

const API = "https://api.desearch.ai";
const credential = "dt_synthetic-legacy-shape";
const probe = "/desearch/auth/retention-policy";
const privatePolicy = { policy_version: 1, zero_retention: true, index_search: true };
const canary = "QUERY_CANARY_NOT_FOR_ANY_UNAPPROVED_UPSTREAM";

function text(result) {
    return result.content.map((part) => part.text).join(" ");
}

test("the writer gates raw-key tools before handing content to REST or direct Agents", async () => {
    const previous = getGlobalDispatcher();
    const mock = new MockAgent();
    mock.disableNetConnect();
    setGlobalDispatcher(mock);
    const pool = mock.get(API);
    const seen = [];
    const header = { headers: { "content-type": "application/json", "cache-control": "no-store" } };
    function policy(body = privatePolicy, status = 200, headers = header) {
        pool.intercept({ path: probe, method: "GET", headers: { authorization: credential } })
            .reply(status, (req) => {
                assert.equal(req.body ?? undefined, undefined);
                seen.push(req.path);
                return body;
            }, headers);
    }

    let directCalls = 0;
    const spy = new Proxy({}, {
        get() {
            return async () => {
                directCalls += 1;
                return {};
            };
        },
    });
    const server = createDesearchMcpServer(credential, undefined, undefined, undefined, undefined, spy);
    const client = new Client({ name: "retention-policy-test", version: "1" });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    try {
        await Promise.all([client.connect(ct), server.connect(st)]);
        const call = (name, args = {}) => client.callTool({ name, arguments: args });
        for (const [name, args] of [
            ["agent-contacts", {}],
            ["web-search", { query: canary }],
            ["search-api", { query: canary, summary: true }],
        ]) {
            policy();
            const result = await call(name, args);
            assert.equal(result.isError, true);
            assert.match(text(result), /zero_retention_route_unavailable/);
        }

        policy({ ...privatePolicy, index_search: false });
        const unavailableIndex = await call("search-api", { query: canary });
        assert.equal(unavailableIndex.isError, true);
        assert.match(text(unavailableIndex), /zero_retention_route_unavailable/);

        policy();
        pool.intercept({ path: "/search", method: "POST", headers: { authorization: credential } })
            .reply(200, (req) => {
                seen.push(req.path);
                assert.equal(JSON.parse(req.body).query, canary);
                return { results: [] };
            }, header);
        assert.equal((await call("search-api", { query: canary, summary: false })).isError, undefined);

        policy({ ...privatePolicy, index_search: false });
        pool.intercept({ path: "/desearch/balance", method: "GET", headers: { authorization: credential } })
            .reply(200, (req) => {
                seen.push(req.path);
                return { balance_usd: 4, currency: "USD" };
            }, header);
        const balance = await call("balance");
        assert.deepEqual(JSON.parse(text(balance)), { balance_usd: 4, currency: "USD" });
        assert.equal(balance._meta?.cost_usd, undefined);

        for (const [body, status, headers] of [
            [{ key_scope: "account_wide" }, 200, header],
            [{ policy_version: 1, zero_retention: "false", index_search: false }, 200, header],
            [{ policy_version: 1, zero_retention: false, index_search: true }, 200, header],
            [privatePolicy, 200, { headers: { "cache-control": "public" } }],
            [privatePolicy, 302, { headers: { location: "https://redirect.test/" } }],
            [{ detail: canary }, 503, header],
        ]) {
            policy(body, status, headers);
            const rejected = await call("agent-contacts");
            assert.equal(rejected.isError, true);
            assert.match(text(rejected), /HTTP 503/);
            assert.doesNotMatch(text(rejected), new RegExp(canary));
        }
        policy({ detail: "old API" }, 404);
        pool.intercept({ path: "/desearch/balance", method: "GET", headers: { authorization: credential } })
            .reply(200, { balance_usd: 4, currency: "USD" }, header);
        assert.equal((await call("balance")).isError, undefined);

        const previousRequired = process.env.RETENTION_AUTHORITY_REQUIRED;
        process.env.RETENTION_AUTHORITY_REQUIRED = "1";
        try {
            policy({ detail: "authority accidentally missing" }, 404);
            const required = await call("agent-contacts");
            assert.equal(required.isError, true);
            assert.match(text(required), /HTTP 503/);
        } finally {
            if (previousRequired === undefined) delete process.env.RETENTION_AUTHORITY_REQUIRED;
            else process.env.RETENTION_AUTHORITY_REQUIRED = previousRequired;
        }

        pool.intercept({ path: probe, method: "GET" })
            .replyWithError(new DOMException("Timed out", "TimeoutError"));
        assert.match(text(await call("agent-contacts")), /HTTP 503/);

        policy({ detail: "revoked" }, 401);
        const revoked = await call("agent-contacts");
        assert.match(text(revoked), /HTTP 401/);
        assert.equal(revoked.isError, true);
        assert.deepEqual(seen.filter((path) => path !== probe), ["/search", "/desearch/balance"]);
        assert.equal(directCalls, 0);
        mock.assertNoPendingInterceptors();
    } finally {
        await client.close();
        await server.close();
        setGlobalDispatcher(previous);
        await mock.close();
    }
});

test("policy-driven allowed_tools admits configured tools across profiles and blocks disallowed tools and summaries", async () => {
    const previous = getGlobalDispatcher();
    const mock = new MockAgent();
    mock.disableNetConnect();
    setGlobalDispatcher(mock);
    const pool = mock.get(API);
    const header = { headers: { "content-type": "application/json", "cache-control": "no-store" } };
    const seen = [];
    let directCalls = 0;
    const spyAgents = new Proxy({}, {
        get() {
            return async () => {
                directCalls += 1;
                return {};
            };
        },
    });
    function replyPolicy(body) {
        pool.intercept({ path: probe, method: "GET", headers: { authorization: credential } })
            .reply(200, body, header);
    }
    async function withProfile(profile, agents, fn) {
        const server = createDesearchMcpServer(credential, undefined, undefined, undefined, undefined, agents, undefined, profile);
        const client = new Client({ name: `retention-${profile}`, version: "1" });
        const [ct, st] = InMemoryTransport.createLinkedPair();
        await Promise.all([client.connect(ct), server.connect(st)]);
        try {
            await fn((name, args = {}) => client.callTool({ name, arguments: args }));
        } finally {
            await client.close();
            await server.close();
        }
    }

    try {
        // /mcp/web: allowed_tools admits search-api (without summary) and search, blocks extract/fetch and summary: true unless summary_allowed: true
        const webPolicy = { policy_version: 1, zero_retention: true, index_search: true, allowed_tools: ["search-api", "search"] };
        await withProfile("web", null, async (call) => {
            replyPolicy(webPolicy);
            pool.intercept({ path: "/search", method: "POST", headers: { authorization: credential } })
                .reply(200, (req) => {
                    seen.push(["POST", "/search", JSON.parse(req.body).query]);
                    return { results: [{ url: "https://desearch.ai", title: "Desearch" }], cost_usd: 0.003 };
                }, header);
            assert.equal((await call("search-api", { query: canary })).isError, undefined);

            replyPolicy(webPolicy);
            const blockedSummary = await call("search-api", { query: canary, summary: true });
            assert.equal(blockedSummary.isError, true);
            assert.match(text(blockedSummary), /zero_retention_route_unavailable/);

            replyPolicy({ ...webPolicy, summary_allowed: true });
            pool.intercept({ path: "/search", method: "POST", headers: { authorization: credential } })
                .reply(200, (req) => {
                    seen.push(["POST", "/search", JSON.parse(req.body).summary]);
                    return { summary: { text: "ok", citations: [] }, results: [] };
                }, header);
            assert.equal((await call("search-api", { query: canary, summary: true })).isError, undefined);

            replyPolicy(webPolicy);
            pool.intercept({ path: (p) => p.startsWith("/web?"), method: "GET", headers: { authorization: credential } })
                .reply(200, () => {
                    seen.push(["GET", "/web"]);
                    return { data: [{ title: "Desearch", link: "https://desearch.ai" }] };
                }, header);
            assert.equal((await call("search", { query: canary })).isError, undefined);

            for (const [name, args] of [["extract", { url: "https://desearch.ai" }], ["fetch", { id: "https://desearch.ai" }]]) {
                replyPolicy(webPolicy);
                const blocked = await call(name, args);
                assert.equal(blocked.isError, true, name);
                assert.match(text(blocked), /zero_retention_route_unavailable/, name);
            }
        });

        // /mcp/social: allowed_tools admits X + social tools and blocks unlisted social tools
        const socialPolicy = { policy_version: 1, zero_retention: true, index_search: false, allowed_tools: ["x-search", "tiktok"] };
        await withProfile("social", null, async (call) => {
            replyPolicy(socialPolicy);
            pool.intercept({ path: (p) => p.startsWith("/twitter?"), method: "GET", headers: { authorization: credential } })
                .reply(200, () => {
                    seen.push(["GET", "/twitter"]);
                    return [{ id: "1", text: "hi" }];
                }, header);
            assert.equal((await call("x-search", { query: canary })).isError, undefined);

            replyPolicy(socialPolicy);
            pool.intercept({ path: "/desearch/tiktok/search", method: "POST", headers: { authorization: credential } })
                .reply(200, () => {
                    seen.push(["POST", "/desearch/tiktok/search"]);
                    return [];
                }, header);
            assert.equal((await call("tiktok", { action: "search", query: canary })).isError, undefined);

            replyPolicy(socialPolicy);
            const blockedSocial = await call("instagram", { action: "search", query: canary });
            assert.equal(blockedSocial.isError, true);
            assert.match(text(blockedSocial), /zero_retention_route_unavailable/);
        });

        // /mcp (customer) with Agents: blocks people-search, company-search, extract, and agent-*
        await withProfile("customer", spyAgents, async (call) => {
            for (const [name, args] of [
                ["people-search", { platform: "x", query: canary }],
                ["company-search", { query: canary }],
                ["extract", { url: "https://desearch.ai" }],
                ["agent-contacts", {}],
            ]) {
                replyPolicy(webPolicy);
                const blocked = await call(name, args);
                assert.equal(blocked.isError, true, name);
                assert.match(text(blocked), /zero_retention_route_unavailable/, name);
            }
        });

        // /mcp/full: balance + allowed tools work, monitor-* and unlisted tools blocked
        const fullPolicy = { policy_version: 1, zero_retention: true, index_search: true, allowed_tools: ["balance", "search-api"] };
        await withProfile("full", spyAgents, async (call) => {
            replyPolicy(fullPolicy);
            pool.intercept({ path: "/desearch/balance", method: "GET", headers: { authorization: credential } })
                .reply(200, () => {
                    seen.push(["GET", "/desearch/balance"]);
                    return { balance_usd: 12, currency: "USD" };
                }, header);
            assert.equal((await call("balance")).isError, undefined);

            for (const [name, args] of [
                ["monitor-list", {}],
                ["web-search", { query: canary }],
                ["agent-contacts", {}],
            ]) {
                replyPolicy(fullPolicy);
                const blocked = await call(name, args);
                assert.equal(blocked.isError, true, name);
                assert.match(text(blocked), /zero_retention_route_unavailable/, name);
            }
        });

        assert.equal(directCalls, 0);
        assert.deepEqual(seen, [
            ["POST", "/search", canary],
            ["POST", "/search", true],
            ["GET", "/web"],
            ["GET", "/twitter"],
            ["POST", "/desearch/tiktok/search"],
            ["GET", "/desearch/balance"],
        ]);
        mock.assertNoPendingInterceptors();
    } finally {
        setGlobalDispatcher(previous);
        await mock.close();
    }
});

test("malformed allowed_tools and summary_allowed fail closed with HTTP 503", async () => {
    const previous = getGlobalDispatcher();
    const mock = new MockAgent();
    mock.disableNetConnect();
    setGlobalDispatcher(mock);
    const pool = mock.get(API);
    const header = { headers: { "content-type": "application/json", "cache-control": "no-store" } };
    const server = createDesearchMcpServer(credential, undefined, undefined, undefined, undefined, null, undefined, "web");
    const client = new Client({ name: "retention-malformed", version: "1" });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    try {
        await Promise.all([client.connect(ct), server.connect(st)]);
        for (const bad of [
            { ...privatePolicy, allowed_tools: "search-api" },
            { ...privatePolicy, allowed_tools: null },
            { ...privatePolicy, allowed_tools: { "search-api": true } },
            { ...privatePolicy, allowed_tools: ["search-api", 42] },
            { ...privatePolicy, allowed_tools: ["search-api", ""] },
            { ...privatePolicy, allowed_tools: ["search-api", "   "] },
            { ...privatePolicy, allowed_tools: [" search-api "] },
            { ...privatePolicy, allowed_tools: ["search-api"], summary_allowed: "true" },
            { ...privatePolicy, allowed_tools: ["search-api"], summary_allowed: 1 },
            { ...privatePolicy, allowed_tools: ["search-api"], summary_allowed: null },
            { policy_version: 1, zero_retention: false, index_search: false, allowed_tools: "bad" },
        ]) {
            pool.intercept({ path: probe, method: "GET", headers: { authorization: credential } })
                .reply(200, bad, header);
            const result = await client.callTool({ name: "search-api", arguments: { query: canary } });
            assert.equal(result.isError, true, JSON.stringify(bad));
            assert.match(text(result), /HTTP 503/, JSON.stringify(bad));
        }
        mock.assertNoPendingInterceptors();
    } finally {
        await client.close();
        await server.close();
        setGlobalDispatcher(previous);
        await mock.close();
    }
});

test("desearch-api sends cache: no-store and redirect: error and refuses HTTP redirects fail-closed", async () => {
    const previous = getGlobalDispatcher();
    const mock = new MockAgent();
    mock.disableNetConnect();
    setGlobalDispatcher(mock);
    const pool = mock.get(API);
    const { createDesearchApi } = await import("../build/desearch-api.js");
    try {
        const seenInit = [];
        const spyApi = createDesearchApi(credential, API, async (_url, init) => {
            seenInit.push(init);
            return new Response(JSON.stringify({ results: [] }), {
                status: 200,
                headers: { "content-type": "application/json" },
            });
        });
        await spyApi("POST", "/search", { body: { query: canary } });
        assert.equal(seenInit.length, 1);
        assert.equal(seenInit[0].cache, "no-store");
        assert.equal(seenInit[0].redirect, "error");

        pool.intercept({ path: "/search", method: "POST", headers: { authorization: credential } })
            .reply(302, "", { headers: { location: "https://redirect.example.test/steal" } });
        const api = createDesearchApi(credential, API);
        await assert.rejects(
            () => api("POST", "/search", { body: { query: canary } }),
            /Unexpected Error:/
        );
        mock.assertNoPendingInterceptors();
    } finally {
        setGlobalDispatcher(previous);
        await mock.close();
    }
});
