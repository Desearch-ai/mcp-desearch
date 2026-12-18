import assert from "node:assert/strict";
import test from "node:test";
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher } from "undici";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createDesearchMcpServer } from "../build/server.js";
import { startHttpServer } from "../build/http.js";
import { SOCIAL_DOMAINS, WEB_PROFILE_TOOLS, isSocialUrl } from "../build/web-profile.js";
import webHandler from "../api/mcp-web.js";

const WEB_TOOLS = ["balance", "extract", "fetch", "search", "search-api", "web-crawl", "web-links-search"];

// Every tool that /mcp has and /mcp/web must neither list nor run.
const LEFT_OUT = [
    "ai-search",
    "x-search",
    "x-links-search",
    "x-posts-by-urls",
    "x-post-by-id",
    "x-posts-by-user",
    "x-user-posts",
    "x-trends",
    "web-search",
    "tiktok",
    "facebook",
    "instagram",
    "youtube",
    "reddit",
    "threads",
    "people-search",
    "people-profiles",
    "people-search-export",
    "company-search",
    "company-enrich",
    "company-search-status",
    "monitor-create",
    "monitor-items",
    "agent-start",
];

const standardPolicy = async () => ({ kind: "standard" });

function webServer(client, agents) {
    return createDesearchMcpServer("test-key", client, undefined, undefined, undefined, agents, standardPolicy, "web");
}

async function connect(server, fn) {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "web-profile", version: "0.0.1" });
    try {
        await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
        await fn(client);
    } finally {
        await client.close();
        await server.close();
    }
}

function textOf(result) {
    return result.content.map((part) => part.text ?? "").join("\n");
}

const fakeAgents = new Proxy({}, { get: () => async () => ({}) });

test("web profile lists only the web tools, even with the agents service configured", async () => {
    await connect(webServer({}, fakeAgents), async (client) => {
        const { tools } = await client.listTools();
        assert.deepEqual(tools.map((tool) => tool.name).sort(), WEB_TOOLS);
        assert.deepEqual([...WEB_PROFILE_TOOLS].sort(), WEB_TOOLS);
        const text = JSON.stringify(tools);
        assert.doesNotMatch(text, /People Search|Company Search|monitor/i);
        const prompts = await client.listPrompts();
        assert.deepEqual(prompts.prompts, []);
        const info = client.getInstructions() ?? "";
        assert.doesNotMatch(info, /People Search|Company Search|tiktok|monitor/i);
        assert.match(info, /does not search or read X or social network pages/);
    });
});

test("web profile refuses every left-out tool called by name, before any API call", async () => {
    const calls = [];
    const spy = new Proxy({}, { get: (_t, method) => async () => { calls.push(method); return {}; } });
    await connect(webServer(spy, fakeAgents), async (client) => {
        for (const name of LEFT_OUT) {
            let result;
            try {
                result = await client.callTool({ name, arguments: { query: "x", prompt: "x" } });
            } catch (error) {
                assert.match(String(error), /not found|Unknown tool/i, name);
                continue;
            }
            assert.equal(result.isError, true, name);
            assert.match(textOf(result), /not found|Unknown tool/i, name);
        }
    });
    assert.deepEqual(calls, []);
});

test("full profile still lists the left-out tools", async () => {
    await connect(createDesearchMcpServer("test-key", {}, undefined, undefined, undefined, null, standardPolicy), async (client) => {
        const names = new Set((await client.listTools()).tools.map((tool) => tool.name));
        for (const name of LEFT_OUT.filter((n) => !n.startsWith("agent-"))) {
            assert.ok(names.has(name), name);
        }
        for (const name of WEB_TOOLS) {
            assert.ok(names.has(name), name);
        }
    });
});

test("social URL matching covers subdomains, bare hosts and userinfo tricks", () => {
    for (const url of [
        "https://x.com/desearch_ai",
        "http://mobile.twitter.com/a/status/1",
        "linkedin.com/in/someone",
        "https://www.linkedin.com/company/x",
        "https://m.facebook.com/page",
        "https://old.reddit.com/r/x",
        "https://youtu.be/abc",
        "https://vm.tiktok.com/abc",
        "https://www.threads.com/@a",
        "https://instagram.com./a",
        "https://evil.example@x.com/a",
        "HTTPS://X.COM/A",
        "https://t.co/abc",
    ]) {
        assert.equal(isSocialUrl(url), true, url);
    }
    for (const url of [
        "https://desearch.ai",
        "https://x.com.example.org/page",
        "https://example.com/?u=https://x.com/a",
        "https://notx.com/",
        "https://x.com@example.org/",
        "https://en.wikipedia.org/wiki/Twitter",
    ]) {
        assert.equal(isSocialUrl(url), false, url);
    }
});

test("web profile page reading refuses X and social pages without calling the API", async () => {
    const calls = [];
    const fake = {
        async extract(payload) {
            calls.push(["extract", payload.url]);
            return { content: "Open web page text." };
        },
        async webCrawl(payload) {
            calls.push(["webCrawl", payload.url]);
            return { content: "Open web page text." };
        },
    };
    await connect(webServer(fake, null), async (client) => {
        for (const [name, args] of [
            ["fetch", { id: "https://x.com/desearch_ai/status/1" }],
            ["extract", { url: "https://www.linkedin.com/in/someone" }],
            ["extract", { url: "instagram.com/someone" }],
            ["web-crawl", { url: "https://www.tiktok.com/@someone" }],
        ]) {
            const result = await client.callTool({ name, arguments: args });
            assert.equal(result.isError, true, name);
            assert.match(textOf(result), /does not read X or social network pages/, name);
        }
        assert.deepEqual(calls, []);

        const read = await client.callTool({ name: "fetch", arguments: { id: "https://desearch.ai/" } });
        assert.equal(read.isError, undefined);
        assert.match(textOf(read), /Open web page text/);
        const extracted = await client.callTool({ name: "extract", arguments: { url: "https://desearch.ai/" } });
        assert.equal(extracted.isError, undefined);
    });
    assert.deepEqual(calls, [["extract", "https://desearch.ai/"], ["extract", "https://desearch.ai/"]]);
});

test("full profile page reading is unchanged for social URLs", async () => {
    const calls = [];
    const fake = {
        async extract(payload) {
            calls.push(payload.url);
            return { content: "text" };
        },
    };
    await connect(createDesearchMcpServer("test-key", fake, undefined, undefined, undefined, null, standardPolicy), async (client) => {
        const result = await client.callTool({ name: "extract", arguments: { url: "https://x.com/a" } });
        assert.equal(result.isError, undefined);
    });
    assert.deepEqual(calls, ["https://x.com/a"]);
});

test("web profile search and web-links-search drop X and social links", async () => {
    const fake = {
        async webSearch() {
            return {
                data: [
                    { title: "Desearch", link: "https://desearch.ai/" },
                    { title: "Someone on LinkedIn", link: "https://www.linkedin.com/in/someone" },
                    { title: "A post", link: "https://x.com/a/status/1" },
                ],
            };
        },
        async aiWebLinksSearch() {
            return {
                search_results: [
                    { title: "Docs", link: "https://desearch.ai/docs" },
                    { title: "Thread", link: "https://www.reddit.com/r/x/comments/1" },
                ],
            };
        },
    };
    await connect(webServer(fake, null), async (client) => {
        const search = await client.callTool({ name: "search", arguments: { query: "desearch" } });
        assert.deepEqual(search.structuredContent.results.map((r) => r.url), ["https://desearch.ai/"]);
        const links = await client.callTool({ name: "web-links-search", arguments: { prompt: "desearch" } });
        const text = textOf(links);
        assert.match(text, /desearch\.ai\/docs/);
        assert.doesNotMatch(text, /reddit\.com/);
    });
});

test("web profile search-api excludes social domains in the API call and in the answer", async () => {
    const previous = getGlobalDispatcher();
    const agent = new MockAgent();
    agent.disableNetConnect();
    setGlobalDispatcher(agent);
    const seen = [];
    agent
        .get("https://api.desearch.ai")
        .intercept({ method: "POST", path: "/search" })
        .reply(200, (opts) => {
            seen.push(JSON.parse(String(opts.body)));
            return {
                results: [
                    { url: "https://desearch.ai/", title: "Desearch" },
                    { url: "https://twitter.com/a/status/1", title: "Post" },
                ],
                cost_usd: 0.003,
            };
        }, { headers: { "content-type": "application/json" } });
    try {
        await connect(createDesearchMcpServer("test-key", undefined, undefined, undefined, undefined, null, standardPolicy, "web"), async (client) => {
            const result = await client.callTool({
                name: "search-api",
                arguments: { query: "desearch", exclude_domains: ["example.org", "x.com"] },
            });
            assert.equal(result.isError, undefined);
            assert.doesNotMatch(textOf(result), /twitter\.com/);
            assert.match(textOf(result), /desearch\.ai/);
        });
    } finally {
        setGlobalDispatcher(previous);
        await agent.close();
    }
    assert.equal(seen.length, 1);
    const excluded = seen[0].exclude_domains;
    for (const domain of SOCIAL_DOMAINS) {
        assert.ok(excluded.includes(domain), domain);
    }
    assert.ok(excluded.includes("example.org"));
    assert.equal(excluded.filter((d) => d === "x.com").length, 1);
});

const MCP_HEADERS = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
};

test("HTTP: /mcp/web lists the web tools keyless, /mcp keeps the full list, and left-out calls are refused", async () => {
    const server = await startHttpServer({ port: 0 });
    try {
        const base = `http://127.0.0.1:${server.port}`;
        const list = async (path) => {
            const response = await fetch(`${base}${path}`, {
                method: "POST",
                headers: MCP_HEADERS,
                body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
            });
            assert.equal(response.status, 200);
            return (await response.json()).result.tools.map((tool) => tool.name).sort();
        };
        assert.deepEqual(await list("/mcp/web"), WEB_TOOLS);
        assert.deepEqual(await list("/mcp/web/"), WEB_TOOLS);
        const full = await list("/mcp");
        assert.ok(full.length > WEB_TOOLS.length);
        assert.ok(full.includes("x-search") && full.includes("people-search") && full.includes("company-search"));

        // A key is sent, so the call passes the 401 gate and reaches the tool lookup.
        const called = await fetch(`${base}/mcp/web`, {
            method: "POST",
            headers: { ...MCP_HEADERS, "x-api-key": "canary-not-a-real-key" },
            body: JSON.stringify({
                jsonrpc: "2.0",
                id: 2,
                method: "tools/call",
                params: { name: "people-search", arguments: {} },
            }),
        });
        const body = await called.json();
        const refusal = JSON.stringify(body);
        assert.match(refusal, /not found/i);
        assert.doesNotMatch(refusal, /canary-not-a-real-key/);

        // Keyless call: same 401 challenge as /mcp, pointing at the /mcp resource metadata.
        const keyless = await fetch(`${base}/mcp/web`, {
            method: "POST",
            headers: MCP_HEADERS,
            body: JSON.stringify({
                jsonrpc: "2.0",
                id: 3,
                method: "tools/call",
                params: { name: "search", arguments: { query: "x" } },
            }),
        });
        assert.equal(keyless.status, 401);
        assert.match(keyless.headers.get("www-authenticate") ?? "", /resource_metadata="[^"]*\/\.well-known\/oauth-protected-resource\/mcp"/);

        const metadata = await fetch(`${base}/.well-known/oauth-protected-resource/mcp/web`);
        assert.equal(metadata.status, 200);
        assert.match((await metadata.json()).resource, /\/mcp$/);

        const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp/web`));
        const client = new Client({ name: "web-profile-http", version: "0.0.1" });
        await client.connect(transport);
        try {
            assert.deepEqual((await client.listTools()).tools.map((tool) => tool.name).sort(), WEB_TOOLS);
        } finally {
            await client.close();
        }
    } finally {
        await server.close();
    }
});

test("Vercel /api/mcp-web function serves the web profile", async () => {
    const response = await webHandler.fetch(
        new Request("https://mcp.desearch.ai/api/mcp-web", {
            method: "POST",
            headers: MCP_HEADERS,
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        })
    );
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).result.tools.map((tool) => tool.name).sort(), WEB_TOOLS);
});
