import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createDesearchMcpServer } from "../build/server.js";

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
