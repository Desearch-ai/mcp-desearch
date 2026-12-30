import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher } from "undici";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createDesearchMcpServer } from "../build/server.js";
import { startHttpServer } from "../build/http.js";
import { FULL_PROFILE_TOOLS, SOCIAL_DOMAINS, SOCIAL_PROFILE_TOOLS, STANDARD_PROFILE_TOOLS, WEB_PROFILE_TOOLS, isSocialUrl } from "../build/web-profile.js";
import webHandler from "../api/mcp-web.js";
import storeHandler from "../api/mcp-search.js";
import xHandler from "../api/mcp-x.js";
import socialHandler from "../api/mcp-social.js";
import fullHandler from "../api/mcp-full.js";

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
// /mcp/social: reads only. The X read tools but x-links-search (deprecated, takes a free prompt), and the six social tools.
const SOCIAL_NETWORKS = ["facebook", "instagram", "reddit", "threads", "tiktok", "youtube"];
const SOCIAL_TOOLS = [...X_READ.filter((name) => name !== "x-links-search"), ...SOCIAL_NETWORKS].sort();
// /mcp/full: /mcp, the social tools, the 12 monitor tools, balance and web-search. Not the four deprecated tools.
const MONITOR_TOOLS = ["monitor-create","monitor-estimate","monitor-list","monitor-get","monitor-update","monitor-delete","monitor-trigger","monitor-runs","monitor-run","monitor-items","monitor-webhook-test","monitor-webhook-rotate-secret"];
const DEPRECATED = ["ai-search", "web-links-search", "x-links-search", "web-crawl"];
const FULL_TOOLS = [...STANDARD_TOOLS, ...SOCIAL_TOOLS, ...MONITOR_TOOLS, "balance", "web-search"].sort();
// The Desearch Agents tools and prompts, where the agents service is configured (/mcp and /mcp/x only).
const AGENT_TOOLS = ["agent-account-disconnect","agent-account-settings","agent-board","agent-brief","agent-campaign-pause","agent-campaign-report","agent-campaign-retry","agent-campaigns","agent-channel-check","agent-connect-link","agent-contact-timeline","agent-contact-update","agent-contacts","agent-contacts-delete","agent-digest","agent-domain-buy","agent-domain-mailbox-cancel","agent-domain-mailboxes-add","agent-domains","agent-domains-search","agent-draft-campaign","agent-group-delete","agent-group-update","agent-import-link","agent-keep-finding","agent-launch","agent-lead-agents","agent-lead-create","agent-lead-propose","agent-lead-run","agent-lead-update","agent-leads","agent-message","agent-replies","agent-reply","agent-reply-instructions","agent-reply-mode","agent-reply-suggest","agent-save-list","agent-signals","agent-spend","agent-start","agent-status"];
const AGENT_PROMPT_NAMES = ["what-can-desearch-do","find-customers","check-answers","outreach-agent","b2b-sales-agent","local-business-agent","creators-agent","social-listening-agent","competitor-crowd-agent","partnerships-agent","backlinks-agent","buying-signals-agent","recruiting-agent","investors-agent"];
// Every address: the exact tools and prompts with the agents service on and off. A change to any list fails here.
const ADDRESSES = {
    customer: { path: "/mcp", on: [...STANDARD_TOOLS, ...AGENT_TOOLS].sort(), off: STANDARD_TOOLS, prompts: AGENT_PROMPT_NAMES },
    store: { path: "/mcp/search", on: STANDARD_TOOLS, off: STANDARD_TOOLS, prompts: [] },
    web: { path: "/mcp/web", on: WEB_TOOLS, off: WEB_TOOLS, prompts: [] },
    x: { path: "/mcp/x", on: [...X_TOOLS, ...AGENT_TOOLS].sort(), off: X_TOOLS, prompts: AGENT_PROMPT_NAMES },
    social: { path: "/mcp/social", on: SOCIAL_TOOLS, off: SOCIAL_TOOLS, prompts: [] },
    full: { path: "/mcp/full", on: [...FULL_TOOLS, ...AGENT_TOOLS].sort(), off: FULL_TOOLS, prompts: AGENT_PROMPT_NAMES },
};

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

for (const [profile, refused] of [["customer", LEFT_OUT.filter((n) => !n.startsWith("agent-"))], ["store", LEFT_OUT], ["web", [...LEFT_OUT, ...CONTACT_TOOLS]], ["social", [...LEFT_OUT.filter((n) => !SOCIAL_TOOLS.includes(n)), ...CONTACT_TOOLS, ...WEB_TOOLS, "x-links-search", "balance", "monitor-items", "web-search", "ai-search"]], ["full", DEPRECATED]]) test(`${profile} profile refuses every left-out tool called by name, before any API call`, async () => {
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
            assert.deepEqual(await list("/mcp/social"), SOCIAL_TOOLS);
            assert.deepEqual(await list("/mcp/social/"), SOCIAL_TOOLS);
            assert.deepEqual(await list("/mcp/full"), FULL_TOOLS);
            assert.deepEqual(await list("/mcp/full/"), FULL_TOOLS);
            process.env.DESEARCH_MCP_LEGACY_TOOLS = "0";
            assert.deepEqual(await list("/mcp/full"), FULL_TOOLS);
            assert.deepEqual(await list("/mcp/social"), SOCIAL_TOOLS);
            assert.deepEqual(await list("/mcp"), STANDARD_TOOLS);
            process.env.DESEARCH_MCP_LEGACY_TOOLS = "1";
            const full = await list("/mcp");
            assert.ok(full.length >= 52);
            assert.ok(full.includes("x-search") && full.includes("balance") && full.includes("monitor-create"));
            assert.deepEqual(await list("/mcp/web"), WEB_TOOLS);
            assert.deepEqual(await list("/mcp/search"), STANDARD_TOOLS);
            assert.deepEqual(await list("/mcp/x"), X_TOOLS);
            assert.deepEqual(await list("/mcp/social"), SOCIAL_TOOLS);
            assert.deepEqual(await list("/mcp/full"), FULL_TOOLS);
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

        for (const path of ["/mcp/web", "/mcp/search", "/mcp/x", "/mcp/social", "/mcp/full"]) {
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

test("Vercel /api/mcp-social function serves the social profile", async () => {
    const previous = process.env.DESEARCH_MCP_LEGACY_TOOLS;
    process.env.DESEARCH_MCP_LEGACY_TOOLS = "1";
    try {
        const response = await socialHandler.fetch(
            new Request("https://mcp.desearch.ai/api/mcp-social", {
                method: "POST",
                headers: MCP_HEADERS,
                body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
            })
        );
        assert.equal(response.status, 200);
        assert.deepEqual((await response.json()).result.tools.map((tool) => tool.name).sort(), SOCIAL_TOOLS);
    } finally {
        if (previous === undefined) delete process.env.DESEARCH_MCP_LEGACY_TOOLS;
        else process.env.DESEARCH_MCP_LEGACY_TOOLS = previous;
    }
});

test("vercel.json routes /mcp/social, with and without the slash, and its OAuth metadata, to the right functions", () => {
    const config = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
    const to = (source) => config.rewrites.find((rewrite) => rewrite.source === source)?.destination;
    assert.equal(to("/mcp/social"), "/api/mcp-social");
    assert.equal(to("/mcp/social/"), "/api/mcp-social");
    assert.equal(to("/mcp/full"), "/api/mcp-full");
    assert.equal(to("/mcp/full/"), "/api/mcp-full");
    assert.equal(to("/.well-known/oauth-protected-resource/mcp/full"), "/api/oauth-protected-resource-mcp");
    assert.equal(config.functions["api/mcp-full.js"].maxDuration, config.functions["api/mcp-x.js"].maxDuration);
    assert.equal(to("/mcp/social"), "/api/mcp-social");
    assert.equal(to("/.well-known/oauth-protected-resource/mcp/social"), "/api/oauth-protected-resource-mcp");
    assert.equal(config.functions["api/mcp-social.js"].maxDuration, config.functions["api/mcp-x.js"].maxDuration);
    // The four older addresses keep their routes.
    for (const [source, destination] of [["/mcp/x", "/api/mcp-x"], ["/mcp/search", "/api/mcp-search"], ["/mcp/web", "/api/mcp-web"]]) {
        assert.equal(to(source), destination);
    }
});

test("every address lists exactly its tools and prompts, with the agents service on and off (in-process)", async () => {
    for (const [profile, expected] of Object.entries(ADDRESSES)) {
        await connect(webServer({}, fakeAgents, profile), async (client) => {
            assert.deepEqual((await client.listTools()).tools.map((tool) => tool.name).sort(), expected.on, `${profile} agents on`);
            assert.deepEqual((await client.listPrompts()).prompts.map((prompt) => prompt.name), expected.prompts, `${profile} prompts, agents on`);
        });
        await connect(webServer({}, null, profile), async (client) => {
            assert.deepEqual((await client.listTools()).tools.map((tool) => tool.name).sort(), expected.off, `${profile} agents off`);
            assert.deepEqual((await client.listPrompts()).prompts, [], `${profile} prompts, agents off`);
        });
    }
});

test("every address lists exactly its tools and prompts over HTTP, with the agents service configured and not, with a key", async () => {
    const saved = Object.fromEntries(["DESEARCH_AGENTS_LINK_URL", "DESEARCH_AGENTS_API_BASE", "DESEARCH_MCP_LEGACY_TOOLS"].map((name) => [name, process.env[name]]));
    const server = await startHttpServer({ port: 0 });
    try {
        const base = `http://127.0.0.1:${server.port}`;
        const rpc = async (path, method) => {
            const response = await fetch(`${base}${path}`, {
                method: "POST",
                headers: { ...MCP_HEADERS, "x-api-key": "canary-not-a-real-key" },
                body: JSON.stringify({ jsonrpc: "2.0", id: 1, method }),
            });
            assert.equal(response.status, 200, `${path} ${method}`);
            return (await response.json()).result;
        };
        delete process.env.DESEARCH_MCP_LEGACY_TOOLS;
        for (const agentsOn of [true, false]) {
            if (agentsOn) {
                process.env.DESEARCH_AGENTS_LINK_URL = "https://agents.example.com/link";
                process.env.DESEARCH_AGENTS_API_BASE = "https://agents.example.com/api";
            } else {
                delete process.env.DESEARCH_AGENTS_LINK_URL;
                delete process.env.DESEARCH_AGENTS_API_BASE;
            }
            for (const [profile, expected] of Object.entries(ADDRESSES)) {
                for (const path of [expected.path, `${expected.path}/`].filter((p) => p !== "/mcp/")) {
                    assert.deepEqual((await rpc(path, "tools/list")).tools.map((tool) => tool.name).sort(), agentsOn ? expected.on : expected.off, `${path} tools, agents ${agentsOn}`);
                    assert.deepEqual((await rpc(path, "prompts/list")).prompts.map((prompt) => prompt.name), agentsOn ? expected.prompts : [], `${path} prompts, agents ${agentsOn}`);
                }
            }
        }
    } finally {
        for (const [name, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
        await server.close();
    }
});

test("HTTP: every address answers a keyless tools/call with 401 and refuses a left-out tool by name before any API call", async () => {
    const legacySetting = process.env.DESEARCH_MCP_LEGACY_TOOLS;
    delete process.env.DESEARCH_MCP_LEGACY_TOOLS; // npm test sets it to 1; /mcp then has the old tools
    const server = await startHttpServer({ port: 0 });
    const previous = getGlobalDispatcher();
    const agent = new MockAgent();
    agent.disableNetConnect();
    // Only the local server may be reached; any call to the Desearch API would fail the mock.
    agent.get(`http://127.0.0.1:${server.port}`).intercept({ path: () => true, method: () => true }).reply(200, "{}").persist();
    try {
        const base = `http://127.0.0.1:${server.port}`;
        const call = (path, name, key) =>
            fetch(`${base}${path}`, {
                method: "POST",
                headers: key ? { ...MCP_HEADERS, "x-api-key": key } : MCP_HEADERS,
                body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, arguments: { query: "x", prompt: "x" } } }),
            });
        const left = {
            "/mcp": ["x-search", "x-links-search", "balance", "tiktok", "ai-search"],
            "/mcp/search": ["x-search", "balance", "agent-start", "people-search-extra"],
            "/mcp/web": ["x-search", "people-search", "agent-start"],
            "/mcp/x": ["balance", "tiktok", "monitor-create", "ai-search"],
            "/mcp/full": ["ai-search", "web-links-search", "x-links-search", "web-crawl", "agent-nope"],
            "/mcp/social": ["x-links-search", "search-api", "search", "fetch", "extract", "web-search", "ai-search", "balance", "people-search", "company-search", "monitor-create", "agent-start", "agent-launch"],
        };
        for (const [path, names] of Object.entries(left)) {
            for (const suffix of path === "/mcp" ? [""] : ["", "/"]) {
                const keyless = await call(`${path}${suffix}`, "x-search");
                assert.equal(keyless.status, 401, `${path}${suffix} keyless`);
                assert.match(keyless.headers.get("www-authenticate") ?? "", /resource_metadata="[^"]*\/\.well-known\/oauth-protected-resource\/mcp"/);
            }
            for (const name of names) {
                const response = await call(path, name, "canary-not-a-real-key");
                const text = JSON.stringify(await response.json());
                assert.match(text, /not found/i, `${path} ${name}`);
                assert.doesNotMatch(text, /canary-not-a-real-key/);
            }
        }
    } finally {
        if (legacySetting === undefined) delete process.env.DESEARCH_MCP_LEGACY_TOOLS;
        else process.env.DESEARCH_MCP_LEGACY_TOOLS = legacySetting;
        setGlobalDispatcher(previous);
        await agent.close();
        await server.close();
    }
});

test("social profile (/mcp/social): reads only, no tool points to one it lacks, instructions name only its tools", async () => {
    assert.deepEqual([...SOCIAL_PROFILE_TOOLS].sort(), SOCIAL_TOOLS);
    let legacyNames;
    await connect(createDesearchMcpServer("test-key", {}, undefined, undefined, undefined, fakeAgents, standardPolicy, "legacy"), async (client) => {
        legacyNames = (await client.listTools()).tools.map((tool) => tool.name);
    });
    const absent = legacyNames.filter((name) => !SOCIAL_TOOLS.includes(name));
    assert.ok(absent.includes("x-links-search") && absent.includes("search-api") && absent.includes("agent-start"));
    const mentions = (text, name) => new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(text);
    // Plain words that are also tool names: only the tool use counts as a pointer.
    const plain = new Set(["search", "fetch", "extract", "balance"]); // "balance" is also "from the Desearch balance"
    await connect(webServer({}, fakeAgents, "social"), async (client) => {
        const { tools } = await client.listTools();
        assert.deepEqual(tools.map((tool) => tool.name).sort(), SOCIAL_TOOLS);
        for (const tool of tools) {
            const text = JSON.stringify([tool.title, tool.description, tool.inputSchema]);
            for (const name of absent.filter((n) => !plain.has(n))) {
                assert.ok(!mentions(text, name), `${tool.name} points to ${name}`);
            }
            assert.doesNotMatch(text, /\b(use|call|with|then|see|try|via)\s+(the\s+)?(fetch|extract|balance)\b|\b(fetch|extract|balance) tool\b/i, `${tool.name} points to a plain-named tool`);
            assert.doesNotMatch(text, /web-crawl|People Search|Company Search|Track mentions|monitor/i, tool.name);
            assert.equal(tool.annotations?.readOnlyHint, true, `${tool.name} is read only`);
        }
        assert.deepEqual((await client.listPrompts()).prompts, []);
        const info = client.getInstructions() ?? "";
        for (const name of absent.filter((n) => !plain.has(n))) {
            assert.ok(!mentions(info, name), `instructions point to ${name}`);
        }
        for (const word of ["fetch", "extract", "search-api", "x-links-search", "balance returns"]) {
            assert.ok(!mentions(info, word), `instructions mention ${word}`);
        }
        assert.doesNotMatch(info, /agent|monitor|People Search|Company Search|ai-search|web search/i);
        for (const name of SOCIAL_TOOLS) {
            assert.ok(mentions(info, name), `instructions name ${name}`);
        }
    });
});

test("social profile: an X read runs and a social read reaches the API on /mcp/social", async () => {
    const desearch = { xPostById: async ({ id }) => ({ id, text: "post about bittensor" }) };
    await connect(webServer(desearch, fakeAgents, "social"), async (client) => {
        const result = await client.callTool({ name: "x-post-by-id", arguments: { id: "123" } });
        assert.ok(!result.isError, textOf(result));
        assert.match(textOf(result), /bittensor/);
        // The same page tools still refuse nothing they did not refuse before: unknown tools stay unknown.
        const refused = await client.callTool({ name: "x-links-search", arguments: { prompt: "anything" } }).catch((error) => ({ isError: true, content: [{ text: String(error) }] }));
        assert.equal(refused.isError, true);
    });
});

test("Vercel /api/mcp-full function serves the full profile", async () => {
    const previous = process.env.DESEARCH_MCP_LEGACY_TOOLS;
    process.env.DESEARCH_MCP_LEGACY_TOOLS = "1";
    try {
        const response = await fullHandler.fetch(
            new Request("https://mcp.desearch.ai/api/mcp-full", {
                method: "POST",
                headers: MCP_HEADERS,
                body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
            })
        );
        assert.equal(response.status, 200);
        assert.deepEqual((await response.json()).result.tools.map((tool) => tool.name).sort(), FULL_TOOLS);
    } finally {
        if (previous === undefined) delete process.env.DESEARCH_MCP_LEGACY_TOOLS;
        else process.env.DESEARCH_MCP_LEGACY_TOOLS = previous;
    }
});

test("full profile (/mcp/full): 48 tools, 91 with Agents; no tool text or instruction names a deprecated tool; instructions cover what it has", async () => {
    assert.equal(FULL_TOOLS.length, 48);
    assert.equal(AGENT_TOOLS.length, 43);
    assert.deepEqual([...FULL_PROFILE_TOOLS].sort(), FULL_TOOLS);
    const mentions = (text, name) => new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(text);
    for (const agents of [fakeAgents, null]) {
        await connect(webServer({}, agents, "full"), async (client) => {
            const { tools } = await client.listTools();
            assert.equal(tools.length, agents ? 91 : 48);
            const info = client.getInstructions() ?? "";
            for (const tool of tools) {
                const text = JSON.stringify([tool.title, tool.description, tool.inputSchema]);
                for (const name of DEPRECATED) {
                    assert.ok(!mentions(text, name), `${tool.name} names ${name}`);
                }
            }
            for (const name of DEPRECATED) {
                assert.ok(!mentions(info, name), `instructions name ${name}`);
            }
            for (const name of ["search-api", "web-search", "extract", "people-search", "company-search", "balance", "x-search", "tiktok", "youtube", "threads", "monitor-create", "monitor-estimate"]) {
                assert.ok(mentions(info, name), `instructions name ${name}`);
            }
            for (const name of MONITOR_TOOLS) {
                assert.ok(mentions(info, name), `instructions name ${name}`);
            }
            assert.doesNotMatch(info, /do not search or read X or social network pages/);
            assert.equal(/agent-start/.test(info), Boolean(agents));
        });
    }
});

test("full profile keeps X and social pages: extract, fetch and search neither refuse nor drop them, like legacy", async () => {
    const calls = [];
    const fake = {
        async extract(payload) {
            calls.push(payload.url);
            return { content: "page text" };
        },
        async webSearch() {
            return { data: [{ title: "Desearch", link: "https://desearch.ai/" }, { title: "A post", link: "https://x.com/a/status/1" }] };
        },
    };
    await connect(webServer(fake, null, "full"), async (client) => {
        for (const [name, args] of [["extract", { url: "https://x.com/a" }], ["fetch", { id: "https://www.linkedin.com/in/someone" }]]) {
            const result = await client.callTool({ name, arguments: args });
            assert.equal(result.isError, undefined, name);
        }
        assert.deepEqual(calls, ["https://x.com/a", "https://www.linkedin.com/in/someone"]);
        const search = await client.callTool({ name: "search", arguments: { query: "desearch" } });
        assert.deepEqual(search.structuredContent.results.map((r) => r.url), ["https://desearch.ai/", "https://x.com/a/status/1"]);
    });
});

test("HTTP: /mcp* responses carry Cache-Control: no-store and malformed JSON bodies never log query text to stderr", async () => {
    const canary = "QUERY_CANARY_MUST_NEVER_APPEAR_IN_STDERR_9f3c";
    const keyCanary = "dt_secret_canary_key_never_logged";
    const server = await startHttpServer({ port: 0 });
    const lines = [];
    const originalError = console.error;
    console.error = (...args) => lines.push(args.join(" "));
    try {
        const base = `http://127.0.0.1:${server.port}`;

        for (const path of ["/mcp", "/mcp/web", "/mcp/search", "/mcp/x", "/mcp/social", "/mcp/full"]) {
            const list = await fetch(`${base}${path}`, {
                method: "POST",
                headers: MCP_HEADERS,
                body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
            });
            assert.equal(list.status, 200, path);
            assert.equal(list.headers.get("cache-control"), "no-store", `${path} tools/list`);

            const keyless = await fetch(`${base}${path}`, {
                method: "POST",
                headers: MCP_HEADERS,
                body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "search-api", arguments: { query: canary } } }),
            });
            assert.equal(keyless.status, 401, path);
            assert.equal(keyless.headers.get("cache-control"), "no-store", `${path} 401`);

            const methodNotAllowed = await fetch(`${base}${path}`, {
                method: "GET",
                headers: { "x-api-key": keyCanary },
            });
            assert.equal(methodNotAllowed.status, 405, path);
            assert.equal(methodNotAllowed.headers.get("cache-control"), "no-store", `${path} 405`);
        }

        // Malformed JSON POST with a key reaches the Streamable HTTP transport parser and triggers transport.onerror.
        const malformed = await fetch(`${base}/mcp/web`, {
            method: "POST",
            headers: { ...MCP_HEADERS, "x-api-key": keyCanary },
            body: `{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"search-api","arguments":{"query":"${canary}"`,
        });
        assert.ok(malformed.status >= 400 && malformed.status < 500, `malformed status ${malformed.status}`);
        assert.equal(malformed.headers.get("cache-control"), "no-store");

        // Static icons and OAuth discovery metadata keep their own cache headers.
        const icon = await fetch(`${base}/icon-64.png`);
        assert.equal(icon.status, 200);
        assert.equal(icon.headers.get("cache-control"), "public, max-age=86400");
        const meta = await fetch(`${base}/.well-known/oauth-protected-resource/mcp`);
        assert.equal(meta.status, 200);
        assert.equal(meta.headers.get("cache-control"), "public, max-age=300");

        for (const line of lines) {
            assert.equal(line.includes(canary), false, `stderr leaked query canary: ${line}`);
            assert.equal(line.includes(keyCanary), false, `stderr leaked key canary: ${line}`);
        }
    } finally {
        console.error = originalError;
        await server.close();
    }
});
