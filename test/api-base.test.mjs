import assert from "node:assert/strict";
import test from "node:test";
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher } from "undici";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

// DESEARCH_API_BASE is read when the build loads, so it is set before the import. node --test runs
// each file in its own process, so this host stays in this file. With the variable unset, the other
// test files mock https://api.desearch.ai for the same tools.
const STAGING = "https://api-staging.example.test";
process.env.DESEARCH_API_BASE = `${STAGING}/`;
const { createDesearchMcpServer } = await import("./helpers/standard-server.mjs");

function textOf(result) {
    assert.equal(result.content[0].type, "text");
    return result.content[0].text;
}

function header(headers, name) {
    if (Array.isArray(headers)) {
        for (let i = 0; i < headers.length; i += 2) {
            if (String(headers[i]).toLowerCase() === name) return headers[i + 1];
        }
        return undefined;
    }
    for (const [key, value] of Object.entries(headers ?? {})) {
        if (key.toLowerCase() === name) return value;
    }
    return undefined;
}

async function withStagingServer(fn) {
    const previous = getGlobalDispatcher();
    const agent = new MockAgent();
    // Nothing reaches the network: a request to any other host fails the tool call.
    agent.disableNetConnect();
    setGlobalDispatcher(agent);
    const seen = [];
    const bodies = {
        "/desearch/ai/search": { search: [{ title: "Bittensor", link: "https://bittensor.com", snippet: "Subnets" }] },
        "/desearch/ai/search/links/web": { search_results: [{ title: "Bittensor", link: "https://bittensor.com", snippet: "Subnets" }] },
        "/desearch/balance": { balance_usd: 3.5, currency: "USD" },
    };
    agent
        .get(STAGING)
        .intercept({ method: () => true, path: () => true })
        .reply(
            200,
            (opts) => {
                const path = opts.path.split("?")[0];
                seen.push({ method: opts.method, path, headers: opts.headers });
                return bodies[path] ?? {};
            },
            { headers: { "content-type": "application/json" } }
        )
        .persist();
    const server = createDesearchMcpServer("staging-key");
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "api-base", version: "0.0.1" });
    try {
        await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
        await fn(client, seen);
    } finally {
        await client.close();
        await server.close();
        setGlobalDispatcher(previous);
        await agent.close();
    }
}

test("DESEARCH_API_BASE moves the desearch-js tools to that host, with the caller's key", async () => {
    await withStagingServer(async (client, seen) => {
        const ai = await client.callTool({ name: "ai-search", arguments: { prompt: "What is Bittensor?", tools: ["web"] } });
        assert.equal(ai.isError, undefined, textOf(ai));
        const links = await client.callTool({
            name: "web-links-search",
            arguments: { prompt: "What is Bittensor?", tools: ["web"] },
        });
        assert.equal(links.isError, undefined, textOf(links));

        assert.deepEqual(
            seen.map((s) => `${s.method} ${s.path}`),
            ["POST /desearch/ai/search", "POST /desearch/ai/search/links/web"]
        );
        for (const s of seen) assert.equal(header(s.headers, "authorization"), "staging-key");
    });
});

test("DESEARCH_API_BASE keeps the direct routes on the same host as the desearch-js tools", async () => {
    await withStagingServer(async (client, seen) => {
        const balance = await client.callTool({ name: "balance", arguments: {} });
        assert.equal(balance.isError, undefined, textOf(balance));
        const ai = await client.callTool({ name: "ai-search", arguments: { prompt: "What is Bittensor?", tools: ["web"] } });
        assert.equal(ai.isError, undefined, textOf(ai));

        assert.deepEqual(
            seen.map((s) => `${s.method} ${s.path}`),
            ["GET /desearch/balance", "POST /desearch/ai/search"]
        );
    });
});
