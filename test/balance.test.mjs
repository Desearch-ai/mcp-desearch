import assert from "node:assert/strict";
import test from "node:test";
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher } from "undici";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createDesearchMcpServer } from "./helpers/standard-server.mjs";

const API = "https://api.desearch.ai";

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
        reply(status, body) {
            pool.intercept({ method: () => true, path: () => true }).reply(
                status,
                (opts) => {
                    seen.push({ method: opts.method, path: opts.path, headers: opts.headers, body: opts.body });
                    return body;
                },
                { headers: { "content-type": "application/json" } }
            );
        },
        async restore() {
            setGlobalDispatcher(previous);
            await agent.close();
        },
    };
}

async function withServer(fn, apiKey = "test-key") {
    const mock = installMock();
    const server = createDesearchMcpServer(apiKey);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "balance", version: "0.0.1" });
    try {
        await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
        await fn(client, mock);
    } finally {
        await client.close();
        await server.close();
        await mock.restore();
    }
}

function header(headers, name) {
    if (Array.isArray(headers)) {
        for (let i = 0; i < headers.length; i += 2) {
            if (String(headers[i]).toLowerCase() === name) {
                return headers[i + 1];
            }
        }
        return undefined;
    }
    for (const [key, value] of Object.entries(headers ?? {})) {
        if (key.toLowerCase() === name) {
            return value;
        }
    }
    return undefined;
}

test("balance GETs /desearch/balance with the caller's key and returns the API body", async () => {
    await withServer(async (client, mock) => {
        mock.reply(200, { balance_usd: 12.5, currency: "USD" });
        const result = await client.callTool({ name: "balance", arguments: {} });

        assert.equal(result.isError, undefined);
        assert.deepEqual(JSON.parse(textOf(result)), { balance_usd: 12.5, currency: "USD" });
        assert.equal(mock.seen.length, 1);
        assert.equal(mock.seen[0].method, "GET");
        assert.equal(mock.seen[0].path, "/desearch/balance");
        assert.equal(mock.seen[0].body ?? undefined, undefined);
        assert.equal(header(mock.seen[0].headers, "authorization"), "test-key");
        // Free: no cost in the result's _meta.
        assert.equal(result._meta?.cost_usd, undefined);
    });
});

test("balance reports API errors as 'Get Balance error: HTTP <status>: <detail>'", async () => {
    await withServer(async (client, mock) => {
        mock.reply(503, { detail: "Balance is temporarily unavailable. Try again in a minute." });
        const result = await client.callTool({ name: "balance", arguments: {} });

        assert.equal(result.isError, true);
        assert.equal(
            textOf(result),
            "Get Balance error: HTTP 503: Balance is temporarily unavailable. Try again in a minute."
        );
    });
});

test("balance refuses unknown arguments without calling the API", async () => {
    await withServer(async (client, mock) => {
        const result = await client.callTool({ name: "balance", arguments: { company_id: "someone-else" } });

        assert.equal(result.isError, true);
        assert.match(textOf(result), /company_id/);
        assert.equal(mock.seen.length, 0);
    });
});

test("balance forwards an isolated credential as-is and leaves admission to the API", async () => {
    const credential = "dsr_synthetic_isolated";
    await withServer(async (client, mock) => {
        mock.reply(200, { balance_usd: 12.5, currency: "USD" });
        mock.reply(403, { detail: "API key scope is not permitted on this endpoint." });
        mock.reply(401, { detail: "Invalid API key" });

        const balance = await client.callTool({ name: "balance", arguments: {} });
        assert.deepEqual(JSON.parse(textOf(balance)), { balance_usd: 12.5, currency: "USD" });
        for (const status of [403, 401]) {
            const result = await client.callTool({ name: "balance", arguments: {} });
            assert.equal(result.isError, true);
            assert.match(textOf(result), new RegExp(`HTTP ${status}`));
        }

        assert.equal(mock.seen.length, 3);
        for (const request of mock.seen) {
            assert.equal(request.path, "/desearch/balance");
            assert.equal(header(request.headers, "authorization"), credential);
        }
    }, credential);
});

test("balance without an API key asks for one and calls nothing", async () => {
    await withServer(async (client, mock) => {
        const result = await client.callTool({ name: "balance", arguments: {} });

        assert.equal(result.isError, true);
        assert.match(textOf(result), /Desearch API key required/);
        assert.equal(mock.seen.length, 0);
    }, "");
});

test("balance is listed as a free read-only lookup with no input fields", async () => {
    await withServer(async (client) => {
        const { tools } = await client.listTools();
        const tool = tools.find((entry) => entry.name === "balance");

        assert.ok(tool);
        assert.equal(tool.title, "Get Balance");
        assert.deepEqual(Object.keys(tool.inputSchema.properties ?? {}), []);
        assert.equal(tool.annotations.readOnlyHint, true);
        assert.equal(tool.annotations.destructiveHint, false);
        assert.equal(tool.annotations.openWorldHint, true);
        assert.match(tool.description, /Free/);
        assert.match(tool.description, /account-wide and admitted isolated keys/);
        assert.match(tool.description, /HTTP 402: Insufficient balance/);
    });
});
