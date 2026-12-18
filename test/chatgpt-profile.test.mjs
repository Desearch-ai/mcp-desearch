import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createDesearchMcpServer } from "../build/server.js";
import { startHttpServer } from "../build/http.js";
import { CHATGPT_PROFILE_TOOLS } from "../build/chatgpt-profile.js";
import chatgptHandler from "../api/mcp-chatgpt.js";

// T-1693: the 30 tools the Desearch app in ChatGPT and Codex lists.
const CHATGPT_TOOLS = [
    "search-api", "search", "web-search", "fetch",
    "x-search", "x-links-search", "x-posts-by-urls", "x-post-by-id", "x-posts-by-user",
    "x-post-retweeters", "x-user-posts", "x-user-replies", "x-post-replies", "x-trends",
    "people-search", "people-search-status", "people-search-pause", "people-search-resume",
    "people-search-cancel", "people-search-tasks", "people-profiles", "people-search-export",
    "company-search", "company-enrich", "company-search-status", "company-search-pause",
    "company-search-resume", "company-search-cancel", "company-search-tasks",
    "balance",
].sort();

const standardPolicy = async () => ({ kind: "standard" });
const fakeAgents = new Proxy({}, { get: () => async () => ({}) });

const MCP_HEADERS = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
};

async function connect(server, fn) {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "chatgpt-profile", version: "0.0.1" });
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

test("chatgpt profile lists exactly the 30 tools, even with the agents service configured", async () => {
    assert.equal(CHATGPT_TOOLS.length, 30);
    assert.deepEqual([...CHATGPT_PROFILE_TOOLS].sort(), CHATGPT_TOOLS);
    const server = createDesearchMcpServer("test-key", {}, undefined, undefined, undefined, fakeAgents, standardPolicy, "chatgpt");
    await connect(server, async (client) => {
        const { tools } = await client.listTools();
        assert.deepEqual(tools.map((tool) => tool.name).sort(), CHATGPT_TOOLS);
        assert.deepEqual((await client.listPrompts()).prompts, []);
        const info = client.getInstructions() ?? "";
        assert.doesNotMatch(info, /ai-search|monitor|agent|tiktok|instagram|extract|web-crawl/i);
        assert.match(info, /People Search/);
    });
});

test("chatgpt profile refuses every hidden tool by name, before any API call", async () => {
    const full = createDesearchMcpServer("test-key", {}, undefined, undefined, undefined, fakeAgents, standardPolicy);
    let hidden = [];
    await connect(full, async (client) => {
        hidden = (await client.listTools()).tools.map((tool) => tool.name).filter((name) => !CHATGPT_PROFILE_TOOLS.has(name));
    });
    for (const name of ["ai-search", "extract", "web-crawl", "web-links-search", "tiktok", "monitor-create", "agent-message", "agent-domain-buy"]) {
        assert.ok(hidden.includes(name), `full server should list ${name}`);
    }
    const calls = [];
    const spy = new Proxy({}, { get: (_t, method) => async () => { calls.push(method); return {}; } });
    await connect(createDesearchMcpServer("test-key", spy, undefined, undefined, undefined, fakeAgents, standardPolicy, "chatgpt"), async (client) => {
        for (const name of hidden) {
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

test("HTTP: /mcp/chatgpt lists the 30 tools, /mcp keeps the full list, keyless call gets the /mcp 401", async () => {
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
        assert.deepEqual(await list("/mcp/chatgpt"), CHATGPT_TOOLS);
        assert.deepEqual(await list("/mcp/chatgpt/"), CHATGPT_TOOLS);
        const full = await list("/mcp");
        assert.ok(full.includes("ai-search") && full.includes("monitor-create") && full.includes("extract"));

        const called = await fetch(`${base}/mcp/chatgpt`, {
            method: "POST",
            headers: { ...MCP_HEADERS, "x-api-key": "canary-not-a-real-key" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "ai-search", arguments: {} } }),
        });
        const refusal = JSON.stringify(await called.json());
        assert.match(refusal, /not found/i);
        assert.doesNotMatch(refusal, /canary-not-a-real-key/);

        const keyless = await fetch(`${base}/mcp/chatgpt`, {
            method: "POST",
            headers: MCP_HEADERS,
            body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "search", arguments: { query: "x" } } }),
        });
        assert.equal(keyless.status, 401);
        assert.match(keyless.headers.get("www-authenticate") ?? "", /resource_metadata="[^"]*\/\.well-known\/oauth-protected-resource\/mcp"/);

        const metadata = await fetch(`${base}/.well-known/oauth-protected-resource/mcp/chatgpt`);
        assert.equal(metadata.status, 200);
        assert.match((await metadata.json()).resource, /\/mcp$/);
    } finally {
        await server.close();
    }
});

test("Vercel /api/mcp-chatgpt function serves the chatgpt profile", async () => {
    const response = await chatgptHandler.fetch(
        new Request("https://mcp.desearch.ai/api/mcp-chatgpt", {
            method: "POST",
            headers: MCP_HEADERS,
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        })
    );
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).result.tools.map((tool) => tool.name).sort(), CHATGPT_TOOLS);
});
