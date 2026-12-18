import assert from "node:assert/strict";
import test from "node:test";
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher } from "undici";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createDesearchMcpServer } from "../build/server.js";
import { startHttpServer } from "../build/http.js";
import { SOCIAL_DOMAINS, STANDARD_PROFILE_TOOLS, WEB_PROFILE_TOOLS, isSocialUrl } from "../build/web-profile.js";
import webHandler from "../api/mcp-web.js";
import storeHandler from "../api/mcp-search.js";
import xHandler from "../api/mcp-x.js";

const WEB_TOOLS = ["extract", "fetch", "search", "search-api"];
const CONTACT_TOOLS = [
    "company-enrich",
    "company-search",
    "company-search-cancel",
    "company-search-pause",
    "company-search-resume",
    "company-search-status",
    "company-search-tasks",
    "people-profiles",
    "people-search",
    "people-search-cancel",
    "people-search-export",
    "people-search-pause",
    "people-search-resume",
    "people-search-status",
    "people-search-tasks",
];
const STANDARD_TOOLS = [...WEB_TOOLS, ...CONTACT_TOOLS].sort();
// The X read tools PR 127 took off /mcp; /mcp/x lists /mcp plus these.
const X_READ = [
    "x-links-search",
    "x-post-by-id",
    "x-post-replies",
    "x-post-retweeters",
    "x-posts-by-urls",
    "x-posts-by-user",
    "x-search",
    "x-trends",
    "x-user-posts",
    "x-user-replies",
];
const X_TOOLS = [...STANDARD_TOOLS, ...X_READ].sort();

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
    "web-links-search",
    "web-crawl",
    "tiktok",
    "facebook",
    "instagram",
    "youtube",
    "reddit",
    "threads",
    "balance",
    "monitor-create",
    "monitor-items",
    "agent-start",
];

const standardPolicy = async () => ({ kind: "standard" });

function webServer(client, agents, profile = "web") {
    return createDesearchMcpServer("test-key", client, undefined, undefined, undefined, agents, standardPolicy, profile);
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

test("customer profile (/mcp) has the four products and the Desearch Agents tools, nothing else", async () => {
    await connect(webServer({}, fakeAgents, "customer"), async (client) => {
        const names = (await client.listTools()).tools.map((tool) => tool.name);
        const agentTools = names.filter((name) => name.startsWith("agent-"));
        assert.ok(agentTools.length > 10, `agent tools: ${agentTools.length}`);
        assert.deepEqual(names.filter((name) => !name.startsWith("agent-")).sort(), STANDARD_TOOLS);
        for (const name of LEFT_OUT.filter((n) => !n.startsWith("agent-"))) {
            assert.ok(!names.includes(name), name);
        }
        assert.ok((await client.listPrompts()).prompts.length > 0);
        assert.match(client.getInstructions() ?? "", /People Search/);
    });
    // Without the agents service (or without a key) /mcp is the four products only.
    await connect(webServer({}, null, "customer"), async (client) => {
        assert.deepEqual((await client.listTools()).tools.map((tool) => tool.name).sort(), STANDARD_TOOLS);
    });
});

test("store profile (/mcp/search) lists only Web Search, Extract, People Search and Company Search, even with agents configured", async () => {
    await connect(webServer({}, fakeAgents, "store"), async (client) => {
        const { tools } = await client.listTools();
        assert.deepEqual(tools.map((tool) => tool.name).sort(), STANDARD_TOOLS);
        assert.deepEqual([...STANDARD_PROFILE_TOOLS].sort(), STANDARD_TOOLS);
        const text = JSON.stringify(tools);
        assert.doesNotMatch(text, /web-crawl|web-search|monitor|agent-|x-search|ai-search|Track mentions/);
        assert.deepEqual((await client.listPrompts()).prompts, []);
        const info = client.getInstructions() ?? "";
        assert.doesNotMatch(info, /monitor|agent|ai-search|x-search|balance returns|Threads|Reddit/i);
        assert.match(info, /People Search/);
        assert.match(info, /do not search or read X or social network pages/);
    });
});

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
        assert.match(info, /do not search or read X or social network pages/);
    });
});

for (const [profile, refused] of [["customer", LEFT_OUT.filter((n) => !n.startsWith("agent-"))], ["store", LEFT_OUT], ["web", [...LEFT_OUT, ...CONTACT_TOOLS]]]) test(`${profile} profile refuses every left-out tool called by name, before any API call`, async () => {
    const calls = [];
    const spy = new Proxy({}, { get: (_t, method) => async () => { calls.push(method); return {}; } });
    await connect(webServer(spy, fakeAgents, profile), async (client) => {
        for (const name of refused) {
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

test("legacy profile (server setting on) still lists every old tool", async () => {
    await connect(createDesearchMcpServer("test-key", {}, undefined, undefined, undefined, null, standardPolicy, "legacy"), async (client) => {
        const names = new Set((await client.listTools()).tools.map((tool) => tool.name));
        assert.equal(names.size, 52);
        for (const name of [...LEFT_OUT.filter((n) => !n.startsWith("agent-")), ...CONTACT_TOOLS]) {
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

for (const profile of ["web", "store", "customer"]) test(`${profile} profile page reading refuses X and social pages without calling the API`, async () => {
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
    await connect(webServer(fake, null, profile), async (client) => {
        for (const [name, args] of [
            ["fetch", { id: "https://x.com/desearch_ai/status/1" }],
            ["extract", { url: "https://www.linkedin.com/in/someone" }],
            ["extract", { url: "instagram.com/someone" }],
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

test("legacy profile page reading is unchanged for social URLs", async () => {
    const calls = [];
    const fake = {
        async extract(payload) {
            calls.push(payload.url);
            return { content: "text" };
        },
    };
    await connect(createDesearchMcpServer("test-key", fake, undefined, undefined, undefined, null, standardPolicy, "legacy"), async (client) => {
        const result = await client.callTool({ name: "extract", arguments: { url: "https://x.com/a" } });
        assert.equal(result.isError, undefined);
    });
    assert.deepEqual(calls, ["https://x.com/a"]);
});

test("web profile search drops X and social links", async () => {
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
    };
    await connect(webServer(fake, null), async (client) => {
        const search = await client.callTool({ name: "search", arguments: { query: "desearch" } });
        assert.deepEqual(search.structuredContent.results.map((r) => r.url), ["https://desearch.ai/"]);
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
        // The server setting is read per request: off is the default, on brings the old tools back on /mcp only.
        const previous = process.env.DESEARCH_MCP_LEGACY_TOOLS;
        try {
            delete process.env.DESEARCH_MCP_LEGACY_TOOLS;
            assert.deepEqual(await list("/mcp/web"), WEB_TOOLS);
            assert.deepEqual(await list("/mcp/web/"), WEB_TOOLS);
            assert.deepEqual(await list("/mcp"), STANDARD_TOOLS);
            assert.deepEqual(await list("/mcp/search"), STANDARD_TOOLS);
            assert.deepEqual(await list("/mcp/search/"), STANDARD_TOOLS);
            assert.deepEqual(await list("/mcp/x"), X_TOOLS);
            assert.deepEqual(await list("/mcp/x/"), X_TOOLS);
            process.env.DESEARCH_MCP_LEGACY_TOOLS = "0";
            assert.deepEqual(await list("/mcp"), STANDARD_TOOLS);
            process.env.DESEARCH_MCP_LEGACY_TOOLS = "1";
            const full = await list("/mcp");
            assert.ok(full.length >= 52);
            assert.ok(full.includes("x-search") && full.includes("balance") && full.includes("monitor-create"));
            assert.deepEqual(await list("/mcp/web"), WEB_TOOLS);
            assert.deepEqual(await list("/mcp/search"), STANDARD_TOOLS);
            assert.deepEqual(await list("/mcp/x"), X_TOOLS);
        } finally {
            if (previous === undefined) delete process.env.DESEARCH_MCP_LEGACY_TOOLS;
            else process.env.DESEARCH_MCP_LEGACY_TOOLS = previous;
        }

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

        for (const path of ["/mcp/web", "/mcp/search", "/mcp/x"]) {
            const metadata = await fetch(`${base}/.well-known/oauth-protected-resource${path}`);
            assert.equal(metadata.status, 200);
            assert.match((await metadata.json()).resource, /\/mcp$/);
        }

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

test("Vercel /api/mcp-search function serves the store profile", async () => {
    const previous = process.env.DESEARCH_MCP_LEGACY_TOOLS;
    process.env.DESEARCH_MCP_LEGACY_TOOLS = "1";
    try {
        const response = await storeHandler.fetch(
            new Request("https://mcp.desearch.ai/api/mcp-search", {
                method: "POST",
                headers: MCP_HEADERS,
                body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
            })
        );
        assert.equal(response.status, 200);
        assert.deepEqual((await response.json()).result.tools.map((tool) => tool.name).sort(), STANDARD_TOOLS);
    } finally {
        if (previous === undefined) delete process.env.DESEARCH_MCP_LEGACY_TOOLS;
        else process.env.DESEARCH_MCP_LEGACY_TOOLS = previous;
    }
});

test("Vercel /api/mcp-x function serves /mcp plus the X read tools", async () => {
    const previous = process.env.DESEARCH_MCP_LEGACY_TOOLS;
    process.env.DESEARCH_MCP_LEGACY_TOOLS = "1";
    try {
        const response = await xHandler.fetch(
            new Request("https://mcp.desearch.ai/api/mcp-x", {
                method: "POST",
                headers: MCP_HEADERS,
                body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
            })
        );
        assert.equal(response.status, 200);
        assert.deepEqual((await response.json()).result.tools.map((tool) => tool.name).sort(), X_TOOLS);
    } finally {
        if (previous === undefined) delete process.env.DESEARCH_MCP_LEGACY_TOOLS;
        else process.env.DESEARCH_MCP_LEGACY_TOOLS = previous;
    }
});

test("x profile (/mcp/x): everything /mcp lists, Agents included, plus exactly the X read tools; an X read runs", async () => {
    let customer;
    await connect(webServer({}, fakeAgents, "customer"), async (client) => {
        customer = (await client.listTools()).tools.map((tool) => tool.name).sort();
    });
    const desearch = { xPostById: async ({ id }) => ({ id, text: "post about bittensor", url: `https://x.com/someone/status/${id}` }) };
    await connect(webServer(desearch, fakeAgents, "x"), async (client) => {
        const names = (await client.listTools()).tools.map((tool) => tool.name).sort();
        assert.ok(names.some((name) => name.startsWith("agent-")));
        assert.deepEqual(names, [...customer, ...X_READ].sort());
        for (const name of LEFT_OUT.filter((n) => !n.startsWith("x-") && !n.startsWith("agent-"))) {
            assert.ok(!names.includes(name), name);
        }
        assert.ok((await client.listPrompts()).prompts.length > 0);
        assert.match(client.getInstructions() ?? "", /x-search/);
        const result = await client.callTool({ name: "x-post-by-id", arguments: { id: "123" } });
        assert.ok(!result.isError, textOf(result));
        assert.match(textOf(result), /bittensor/);
    });
    // Without the agents service /mcp/x is the four products plus the X read tools.
    await connect(webServer({}, null, "x"), async (client) => {
        assert.deepEqual((await client.listTools()).tools.map((tool) => tool.name).sort(), X_TOOLS);
    });
});
