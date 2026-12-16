import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createDesearchMcpServer } from "./helpers/standard-server.mjs";

// Clients and directory listings read the JSON Schemas that tools/list publishes.
// These are the places where zod 4's own JSON Schema output differs from what this
// server has always published; server.ts keeps the published form.
test("tools/list publishes the same JSON Schema keywords as before zod 4", async () => {
    const server = createDesearchMcpServer("test-key", {});
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "schema-shape", version: "0.0.1" });
    try {
        await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
        // Read the schemas as a client on the wire does: as JSON text.
        const tools = JSON.parse(JSON.stringify((await client.listTools()).tools));
        assert.equal(tools.length, 52);
        const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));

        for (const tool of tools) {
            const text = JSON.stringify([tool.inputSchema, tool.outputSchema ?? null]);
            assert.equal(tool.inputSchema.additionalProperties, false, `${tool.name} additionalProperties`);
            for (const keyword of ['"propertyNames"', '"anyOf"', '"oneOf"', '"allOf"', '"$ref"', "9007199254740991"]) {
                assert.equal(text.includes(keyword), false, `${tool.name} publishes ${keyword}`);
            }
            for (const [name, property] of Object.entries(tool.inputSchema.properties ?? {})) {
                if (property.format === "uuid") {
                    assert.equal(property.pattern, undefined, `${tool.name} ${name} pattern`);
                }
            }
        }

        const create = byName["monitor-create"].inputSchema.properties;
        const { description: webCountDescription, ...webCount } = create.web_count;
        assert.equal(typeof webCountDescription, "string");
        assert.deepEqual(webCount, { type: "number", enum: [10, 15, 20] });
        assert.deepEqual(create.x_min_likes.type, "integer");
        assert.equal(create.x_min_likes.minimum, 0);
        assert.equal(create.x_min_likes.maximum, undefined);
        const { description: metadataDescription, ...metadata } = create.metadata;
        assert.equal(typeof metadataDescription, "string");
        assert.deepEqual(metadata, { type: "object", additionalProperties: { type: "string", maxLength: 500 } });
        assert.deepEqual(byName["x-trends"].inputSchema.properties.woeid.type, "integer");
        assert.equal(byName["x-trends"].inputSchema.properties.woeid.minimum, undefined);
        assert.equal(byName["monitor-get"].inputSchema.properties.monitor_id.format, "uuid");
        assert.deepEqual(byName["fetch"].outputSchema.properties.metadata, {
            type: "object",
            additionalProperties: { type: "string" },
        });
    } finally {
        await client.close();
        await server.close();
    }
});

test("IDs and whole numbers are accepted as before zod 4", async () => {
    const calls = [];
    const monitors = new Proxy(
        {},
        {
            get: (_target, name) =>
                name === "then"
                    ? undefined
                    : async (...args) => {
                          calls.push([name, args]);
                          return {};
                      },
        }
    );
    const server = createDesearchMcpServer("test-key", {}, monitors, monitors, monitors);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "schema-shape", version: "0.0.1" });
    try {
        await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
        // 8-4-4-4-12 hex in any case, whatever its version digit; zod 4's own uuid check refuses the second.
        for (const id of ["6F1D0C9E-0D55-4B8E-9A3C-3C4D9B8E2A10", "6f1d0c9e-0d55-0b8e-0a3c-3c4d9b8e2a10"]) {
            const result = await client.callTool({ name: "monitor-get", arguments: { monitor_id: id } });
            assert.equal(result.isError, undefined, id);
        }
        for (const id of ["6f1d0c9e0d554b8e9a3c3c4d9b8e2a10", "{6f1d0c9e-0d55-4b8e-9a3c-3c4d9b8e2a10}", "not-a-uuid"]) {
            const result = await client.callTool({ name: "monitor-get", arguments: { monitor_id: id } });
            assert.equal(result.isError, true, id);
            assert.match(result.content[0].text, /Input validation error/, id);
        }
        const float = await client.callTool({
            name: "monitor-items",
            arguments: { monitor_id: "6f1d0c9e-0d55-4b8e-9a3c-3c4d9b8e2a10", limit: 1.5 },
        });
        assert.equal(float.isError, true);
        assert.match(float.content[0].text, /Expected integer, received float/);
    } finally {
        await client.close();
        await server.close();
    }
});

test("agent tools publish the same JSON Schema keywords as before zod 4", async () => {
    const server = createDesearchMcpServer("test-key", {}, undefined, undefined, undefined, {});
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "schema-shape", version: "0.0.1" });
    try {
        await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
        const tools = JSON.parse(JSON.stringify((await client.listTools()).tools));
        const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool.inputSchema]));
        assert.ok(byName["agent-start"], "the agent tools are on");

        // Every object with named keys, at any depth, says additionalProperties: false.
        const visit = (schema, path) => {
            if (!schema || typeof schema !== "object") return;
            if (schema.type === "object" && Object.keys(schema.properties ?? {}).length > 0) {
                assert.equal(schema.additionalProperties, false, `${path} additionalProperties`);
            }
            for (const [key, value] of Object.entries(schema)) visit(value, `${path}.${key}`);
        };
        for (const [name, schema] of Object.entries(byName)) {
            visit(schema, name);
            assert.equal(JSON.stringify(schema).includes("9007199254740991"), false, `${name} safe-integer bound`);
        }
        const { description, ...limit } = byName["agent-leads"].properties.limit;
        assert.match(description, /Default 10/);
        assert.deepEqual(limit, { type: "integer", minimum: 1, default: 10 });
        const { description: _, ...recipient } = byName["agent-digest"].properties.recipient_email;
        assert.deepEqual(recipient, { type: "string", format: "email", maxLength: 320 });
        assert.equal(byName["agent-campaigns"].additionalProperties, undefined);
    } finally {
        await client.close();
        await server.close();
    }
});

test("a refused input is an error that names the argument; a valid one reaches the API", async () => {
    const calls = [];
    const people = new Proxy(
        {},
        { get: (_target, name) => (name === "then" ? undefined : async (...args) => (calls.push([name, args]), {})) }
    );
    const server = createDesearchMcpServer("test-key", {}, people, people, people);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "schema-shape", version: "0.0.1" });
    try {
        await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
        const refused = [
            ["company-enrich", {}, /domains/],
            ["company-enrich", { domains: "example.com" }, /expected array, received string.*domains/s],
            ["company-enrich", { domains: Array(201).fill("example.com") }, /Too big.*<=200 items.*domains/s],
            // The limit is checked before the items, so items that are wrong too add no errors of their own.
            ["company-enrich", { domains: Array(201).fill({}) }, /Too big.*<=200 items.*domains/s],
            ["monitor-create", {}, /query/],
            ["monitor-create", { query: 5 }, /expected string, received number.*query/s],
            ["monitor-create", { query: "acme", criteria: Array(6).fill("Is it news?") }, /Too big.*<=5 items.*criteria/s],
        ];
        for (const [name, args, message] of refused) {
            const result = await client.callTool({ name, arguments: args });
            const label = `${name} ${JSON.stringify(args).slice(0, 60)}`;
            assert.equal(result.isError, true, label);
            assert.match(result.content[0].text, /Input validation error: Invalid arguments for tool/, label);
            assert.match(result.content[0].text, message, label);
            assert.ok(result.content[0].text.length < 400, `${label} is short`);
        }
        assert.equal(calls.length, 0, "a refused call does not reach the API");
        await client.callTool({ name: "company-enrich", arguments: { domains: Array(200).fill("example.com") } });
        await client.callTool({ name: "monitor-create", arguments: { query: "acme", criteria: ["Is it news?"] } });
        assert.equal(calls.length, 2);
    } finally {
        await client.close();
        await server.close();
    }
});

test("webhook_url is checked and sent exactly as given", async () => {
    const calls = [];
    const monitors = new Proxy(
        {},
        { get: (_target, name) => (name === "then" ? undefined : async (...args) => (calls.push(args), {})) }
    );
    const server = createDesearchMcpServer("test-key", {}, monitors, monitors, monitors);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "schema-shape", version: "0.0.1" });
    // A URL of `length` characters with a tab inside it.
    const withTab = (length) => "https://example.com/\t".padEnd(length, "a");
    const accepted = [
        "https://example.com/hook",
        "https://example.com/a\tb",
        "https://example.com/a\nb",
        "https://example.com/a\r\nb",
        " https://example.com/hook ",
        "\thttps://example.com/hook\n",
        "https://example.com/hook\u00a0",
        withTab(2000),
    ];
    const refused = [
        [withTab(2001), /<=2000 characters.*webhook_url/s],
        [`${"https://example.com/".padEnd(2000, "a")} `, /<=2000 characters.*webhook_url/s],
        ["\u00a0https://example.com/hook", /Invalid url.*webhook_url/s],
        ["https://example.com\u00a0", /Invalid url.*webhook_url/s],
        ["example.com/hook", /Invalid url.*webhook_url/s],
        ["", /Invalid url.*webhook_url/s],
    ];
    const tools = [
        ["monitor-create", { query: "acme" }],
        ["monitor-update", { monitor_id: "6f1d0c9e-0d55-4b8e-9a3c-3c4d9b8e2a10" }],
    ];
    try {
        await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
        for (const [name, base] of tools) {
            for (const url of accepted) {
                calls.length = 0;
                const result = await client.callTool({ name, arguments: { ...base, webhook_url: url } });
                const label = `${name} ${JSON.stringify(url).slice(0, 60)}`;
                assert.equal(result.isError, undefined, label);
                assert.equal(calls.length, 1, label);
                assert.ok(JSON.stringify(calls[0]).includes(JSON.stringify(url)), `${label} is sent unchanged`);
            }
            for (const [url, message] of refused) {
                calls.length = 0;
                const result = await client.callTool({ name, arguments: { ...base, webhook_url: url } });
                const label = `${name} ${JSON.stringify(url).slice(0, 60)}`;
                assert.equal(result.isError, true, label);
                assert.match(result.content[0].text, message, label);
                assert.equal(calls.length, 0, `${label} does not reach the API`);
            }
        }
    } finally {
        await client.close();
        await server.close();
    }
});
