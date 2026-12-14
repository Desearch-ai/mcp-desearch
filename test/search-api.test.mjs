import assert from "node:assert/strict";
import test from "node:test";
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher } from "undici";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createDesearchMcpServer } from "./helpers/standard-server.mjs";

const API = "https://api.desearch.ai";

// SearchResponse in the production OpenAPI spec.
const SEARCH_RESPONSE = {
    results: [
        {
            url: "https://www.nobelprize.org/prizes/physics/2024/summary/",
            title: "The Nobel Prize in Physics 2024",
            published_date: "2024-10-08",
            highlights: ["The Nobel Prize in Physics 2024 was awarded jointly to John J. Hopfield and Geoffrey Hinton."],
        },
    ],
    cost_usd: 0.004,
    usage_count: 1,
    service: "Search API",
    currency: "USD",
};

function textOf(result) {
    assert.equal(result.content[0].type, "text");
    return result.content[0].text;
}

function installMock() {
    const previous = getGlobalDispatcher();
    const agent = new MockAgent();
    agent.disableNetConnect();
    setGlobalDispatcher(agent);
    const seen = [];
    const pool = agent.get(API);
    return {
        seen,
        reply(status, body, contentType = "application/json") {
            pool.intercept({ method: () => true, path: () => true }).reply(
                status,
                (opts) => {
                    const raw = opts.body;
                    seen.push({
                        method: opts.method,
                        path: opts.path,
                        body: raw == null ? undefined : JSON.parse(typeof raw === "string" ? raw : Buffer.from(raw).toString("utf8")),
                    });
                    return body;
                },
                { headers: { "content-type": contentType } }
            );
        },
        async restore() {
            setGlobalDispatcher(previous);
            await agent.close();
        },
    };
}

async function withServer(fn) {
    const mock = installMock();
    const server = createDesearchMcpServer("test-key");
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "search-api", version: "0.0.1" });
    try {
        await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
        await fn(client, mock);
    } finally {
        await client.close();
        await server.close();
        await mock.restore();
    }
}

test("search-api posts to /search with only the fields the caller set and returns the API body", async () => {
    await withServer(async (client, mock) => {
        mock.reply(200, SEARCH_RESPONSE);
        const plain = await client.callTool({
            name: "search-api",
            arguments: { query: "Who won the 2024 Nobel Prize in Physics?" },
        });
        assert.equal(plain.isError, undefined, textOf(plain));
        assert.deepEqual(JSON.parse(textOf(plain)), SEARCH_RESPONSE);

        mock.reply(200, SEARCH_RESPONSE);
        await client.callTool({
            name: "search-api",
            arguments: {
                query: "bittensor subnets",
                mode: "fast",
                count: 15,
                start_date: "2026-01-01",
                end_date: "2026-09-17",
                highlights: false,
                page_text: true,
            },
        });

        // CrewAI-style nulls are the same as leaving the argument out.
        mock.reply(200, SEARCH_RESPONSE);
        await client.callTool({
            name: "search-api",
            arguments: { query: "desearch", mode: null, count: null, start_date: null, page_text: null },
        });

        assert.deepEqual(
            mock.seen.map((call) => [call.method, call.path, call.body]),
            [
                ["POST", "/search", { query: "Who won the 2024 Nobel Prize in Physics?" }],
                [
                    "POST",
                    "/search",
                    {
                        query: "bittensor subnets",
                        mode: "fast",
                        count: 15,
                        start_date: "2026-01-01",
                        end_date: "2026-09-17",
                        highlights: false,
                        page_text: true,
                    },
                ],
                ["POST", "/search", { query: "desearch" }],
            ]
        );
    });
});

test("search-api sends summary and domain fields and lists the summary first", async () => {
    await withServer(async (client, mock) => {
        const summary = {
            text: "John Hopfield and Geoffrey Hinton won it [1].",
            citations: [{ index: 1, url: SEARCH_RESPONSE.results[0].url, title: SEARCH_RESPONSE.results[0].title }],
        };
        mock.reply(200, { ...SEARCH_RESPONSE, meta: { notices: [] }, summary });
        const args = {
            query: "Who won the 2024 Nobel Prize in Physics?",
            include_domains: ["nobelprize.org"],
            exclude_domains: ["pinterest.com"],
            summary: true,
        };
        const result = await client.callTool({ name: "search-api", arguments: args });
        assert.equal(result.isError, undefined, textOf(result));
        const body = JSON.parse(textOf(result));
        assert.deepEqual(Object.keys(body).slice(0, 2), ["summary", "results"]);
        assert.deepEqual(body.summary, summary);
        assert.deepEqual(mock.seen[0].body, args);

        mock.reply(200, { ...SEARCH_RESPONSE, meta: { notices: ["Summary unavailable."] }, summary: null });
        const missing = JSON.parse(textOf(await client.callTool({ name: "search-api", arguments: { query: "q", summary: true } })));
        assert.equal(Object.keys(missing)[0], "summary");
        assert.equal(missing.summary, null);
        assert.deepEqual(missing.meta.notices, ["Summary unavailable."]);
    });
});

test("search-api rejects out-of-range input before the request", async () => {
    await withServer(async (client, mock) => {
        for (const args of [
            {},
            { query: "" },
            { query: "x".repeat(2001) },
            { query: "desearch", count: 12 },
            { query: "desearch", count: 5 },
            { query: "desearch", count: 25 },
            { query: "desearch", mode: "slow" },
            { query: "desearch", start_date: "01/02/2026" },
            { query: "desearch", end_date: "2026-1-2" },
        ]) {
            const rejected = await client.callTool({ name: "search-api", arguments: args });
            assert.equal(rejected.isError, true, JSON.stringify(args).slice(0, 80));
            assert.match(textOf(rejected), /Input validation error/, JSON.stringify(args).slice(0, 80));
        }
        assert.equal(mock.seen.length, 0);
    });
});

test("search-api maps API errors to a tool error with the status and detail", async () => {
    await withServer(async (client, mock) => {
        mock.reply(503, { detail: "Search is temporarily unavailable." });
        const down = await client.callTool({ name: "search-api", arguments: { query: "desearch" } });
        assert.equal(down.isError, true);
        assert.equal(textOf(down), "Search API error: HTTP 503: Search is temporarily unavailable.");

        mock.reply(402, { detail: "Insufficient balance" });
        const broke = await client.callTool({ name: "search-api", arguments: { query: "desearch" } });
        assert.equal(textOf(broke), "Search API error: HTTP 402: Insufficient balance");
    });
});

test("the MCP catalog labels the legacy tools for existing customers and names their replacements", async () => {
    await withServer(async (client) => {
        const { tools } = await client.listTools();
        for (const [name, replacements] of [
            ["ai-search", ["search-api", "x-search"]],
            ["web-links-search", ["search-api"]],
            ["x-links-search", ["x-search"]],
        ]) {
            const tool = tools.find((entry) => entry.name === name);
            assert.ok(tool, name);
            for (const text of [tool.title, tool.description]) {
                assert.match(text, /^Existing customers only\b/);
                for (const replacement of replacements) assert.ok(text.includes(replacement), text);
            }
        }
    });
});

test("legacy search restrictions reach the MCP user as readable zero-charge 403 errors", async () => {
    await withServer(async (client, mock) => {
        const web = "For web results use POST /search with summary: true.";
        const posts = "For posts use GET /twitter.";
        const scenarios = [
            ["ai-search", "/desearch/ai/search", `${web} ${posts}`],
            ["web-links-search", "/desearch/ai/search/links/web", web],
            ["x-links-search", "/desearch/ai/search/links/twitter", posts],
        ];

        for (const [name, path, replacement] of scenarios) {
            const detail = `AI Search is available to existing customers only. ${replacement}`;
            mock.reply(403, { error_code: "legacy_ai_search_restricted", detail, cost_usd: 0, usage_count: 0 });
            const denied = await client.callTool({ name, arguments: { prompt: "fixture query" } });
            assert.equal(denied.isError, true, name);
            const text = textOf(denied);
            assert.ok(text.endsWith(`HTTP 403: ${detail} No charge.`), text);
            assert.equal(mock.seen.at(-1)?.path, path);
            assert.doesNotMatch(text, /error_code|usage_count/);
        }

        mock.reply(403, { detail: "This key cannot use the route." });
        const unrelated = await client.callTool({ name: "x-links-search", arguments: { prompt: "fixture query" } });
        assert.equal(unrelated.isError, true);
        assert.match(textOf(unrelated), /HTTP 403:.*This key cannot use the route/);
        assert.doesNotMatch(textOf(unrelated), /No charge/);
    });
});
