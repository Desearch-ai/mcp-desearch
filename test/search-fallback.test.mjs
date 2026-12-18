import assert from "node:assert/strict";
import test from "node:test";
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher } from "undici";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createDesearchMcpServer } from "../build/server.js";

// `search` asks GET /web first ($0.001). When /web is down (503 or no answer in time) it asks
// POST /search once with the same query and answers in the same shape; the cost line is what was
// billed. Both down: one plain error.

const API = "https://api.desearch.ai";
const JSON_TYPE = { "content-type": "application/json" };
const cost = (usd) => ({ "x-desearch-cost-usd": String(usd), "x-desearch-usage-count": "1" });

function installMock() {
    const previous = getGlobalDispatcher();
    const agent = new MockAgent();
    agent.disableNetConnect();
    setGlobalDispatcher(agent);
    const pool = agent.get(API);
    const seen = [];
    return {
        seen,
        reply(path, status, body, headers = {}, delayMs = 0) {
            const interceptor = pool
                .intercept({ method: () => true, path: (p) => new URL(p, API).pathname === path })
                .reply(
                    status,
                    (opts) => {
                        const raw = opts.body;
                        seen.push({
                            method: opts.method,
                            path: opts.path,
                            body: raw == null ? undefined : JSON.parse(typeof raw === "string" ? raw : Buffer.from(raw).toString("utf8")),
                        });
                        return JSON.stringify(body);
                    },
                    { headers: { ...JSON_TYPE, ...headers } }
                );
            if (delayMs) {
                interceptor.delay(delayMs);
            }
        },
        async restore() {
            setGlobalDispatcher(previous);
            await agent.close();
        },
    };
}

const standard = async () => ({ kind: "standard" });

// The three live addresses: /mcp (customer), /mcp/search (store), /mcp/web (web).
async function withServer(fn, profile = "customer") {
    const mock = installMock();
    const server = createDesearchMcpServer("test-key", undefined, undefined, undefined, undefined, null, standard, profile);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "search-fallback", version: "0.0.1" });
    try {
        await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
        await fn(client, mock);
    } finally {
        await client.close();
        await server.close();
        await mock.restore();
    }
}

const SEARCH_BODY = {
    results: [
        { url: "https://desearch.ai/", title: "Desearch", highlights: [] },
        { url: "https://x.com/desearch_ai", title: "Desearch on X" },
        { url: "https://www.linkedin.com/company/desearch", title: "Desearch on LinkedIn" },
        { url: "https://docs.desearch.ai/", title: "Docs" },
    ],
    cost_usd: 0.003,
    usage_count: 1,
};

const ask = (client) => client.callTool({ name: "search", arguments: { query: "desearch twitter linkedin" } });

test("search: /web answers, /search is not asked and the cost is /web's", async () => {
    await withServer(async (client, mock) => {
        mock.reply("/web", 200, { data: [{ title: "Desearch", link: "https://desearch.ai/" }] }, cost("0.001"));
        const result = await ask(client);
        assert.equal(result.isError, undefined);
        assert.deepEqual(result.structuredContent.results, [{ id: "https://desearch.ai/", title: "Desearch", url: "https://desearch.ai/" }]);
        assert.deepEqual(result._meta, { cost_usd: 0.001, usage_count: 1 });
        assert.deepEqual(mock.seen.map((call) => call.method), ["GET"]);
    });
});

for (const profile of ["customer", "store", "web"]) test(`search (${profile}): /web 503 falls back to POST /search once, same shape, social left out, cost is /search's`, async () => {
    await withServer(async (client, mock) => {
        mock.reply("/web", 503, { detail: "Service Unavailable" });
        mock.reply("/search", 200, SEARCH_BODY, cost("0.003"));
        const result = await ask(client);
        assert.equal(result.isError, undefined);
        assert.deepEqual(result.structuredContent.results, [
            { id: "https://desearch.ai/", title: "Desearch", url: "https://desearch.ai/" },
            { id: "https://docs.desearch.ai/", title: "Docs", url: "https://docs.desearch.ai/" },
        ]);
        assert.deepEqual(result._meta, { cost_usd: 0.003, usage_count: 1 });
        assert.equal(mock.seen.length, 2);
        assert.equal(mock.seen[1].method, "POST");
        assert.equal(mock.seen[1].body.query, "desearch twitter linkedin");
        assert.equal(mock.seen[1].body.count, 10);
        assert.ok(mock.seen[1].body.exclude_domains.includes("x.com"));
    }, profile);
});

test("search: /web with no answer in time falls back to POST /search", async () => {
    const before = process.env.DESEARCH_SEARCH_TIMEOUT_MS;
    process.env.DESEARCH_SEARCH_TIMEOUT_MS = "200";
    try {
        await withServer(async (client, mock) => {
            mock.reply("/web", 200, { data: [{ title: "Late", link: "https://late.example/" }] }, cost("0.001"), 2_000);
            mock.reply("/search", 200, SEARCH_BODY, cost("0.003"));
            const result = await ask(client);
            assert.equal(result.isError, undefined);
            assert.equal(result.structuredContent.results[0].url, "https://desearch.ai/");
            assert.deepEqual(result._meta, { cost_usd: 0.003, usage_count: 1 });
        });
    } finally {
        if (before === undefined) delete process.env.DESEARCH_SEARCH_TIMEOUT_MS;
        else process.env.DESEARCH_SEARCH_TIMEOUT_MS = before;
    }
});

test("search: /web and /search both down give one plain error and no cost", async () => {
    await withServer(async (client, mock) => {
        mock.reply("/web", 503, { detail: "Service Unavailable" });
        mock.reply("/search", 503, { detail: "Search is temporarily unavailable." });
        const result = await ask(client);
        assert.equal(result.isError, true);
        assert.equal(result.content.length, 1);
        assert.match(result.content[0].text, /^Search error: web search is unavailable right now, please try again in a minute/);
        assert.equal(result._meta, undefined);
        assert.equal(mock.seen.length, 2);
    });
});

test("search: a caller error on /web (402) is returned as it is, with no fallback", async () => {
    await withServer(async (client, mock) => {
        mock.reply("/web", 402, { detail: "Insufficient balance" });
        const result = await ask(client);
        assert.equal(result.isError, true);
        assert.match(result.content[0].text, /^Search error: HTTP 402/);
        assert.equal(mock.seen.length, 1);
    });
});
