import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher } from "undici";
import { createDesearchMcpServer } from "../build/server.js";

const API = "https://api.desearch.ai";
const credential = "dt_synthetic-legacy-shape";
const probe = "/desearch/auth/retention-policy";
const privatePolicy = { policy_version: 1, zero_retention: true, index_search: true };
const canary = "QUERY_CANARY_NOT_FOR_ANY_UNAPPROVED_UPSTREAM";

function text(result) {
    return result.content.map((part) => part.text).join(" ");
}

test("the writer gates raw-key tools before handing content to REST or direct Agents", async () => {
    const previous = getGlobalDispatcher();
    const mock = new MockAgent();
    mock.disableNetConnect();
    setGlobalDispatcher(mock);
    const pool = mock.get(API);
    const seen = [];
    const header = { headers: { "content-type": "application/json", "cache-control": "no-store" } };
    function policy(body = privatePolicy, status = 200, headers = header) {
        pool.intercept({ path: probe, method: "GET", headers: { authorization: credential } })
            .reply(status, (req) => {
                assert.equal(req.body ?? undefined, undefined);
                seen.push(req.path);
                return body;
            }, headers);
    }

    let directCalls = 0;
    const spy = new Proxy({}, {
        get() {
            return async () => {
                directCalls += 1;
                return {};
            };
        },
    });
    const server = createDesearchMcpServer(credential, undefined, undefined, undefined, undefined, spy);
    const client = new Client({ name: "retention-policy-test", version: "1" });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    try {
        await Promise.all([client.connect(ct), server.connect(st)]);
        const call = (name, args = {}) => client.callTool({ name, arguments: args });
        for (const [name, args] of [
            ["agent-contacts", {}],
            ["web-search", { query: canary }],
            ["search-api", { query: canary, summary: true }],
        ]) {
            policy();
            const result = await call(name, args);
            assert.equal(result.isError, true);
            assert.match(text(result), /zero_retention_route_unavailable/);
        }

        policy({ ...privatePolicy, index_search: false });
        const unavailableIndex = await call("search-api", { query: canary });
        assert.equal(unavailableIndex.isError, true);
        assert.match(text(unavailableIndex), /zero_retention_route_unavailable/);

        policy();
        pool.intercept({ path: "/search", method: "POST", headers: { authorization: credential } })
            .reply(200, (req) => {
                seen.push(req.path);
                assert.equal(JSON.parse(req.body).query, canary);
                return { results: [] };
            }, header);
        assert.equal((await call("search-api", { query: canary, summary: false })).isError, undefined);

        policy({ ...privatePolicy, index_search: false });
        pool.intercept({ path: "/desearch/balance", method: "GET", headers: { authorization: credential } })
            .reply(200, (req) => {
                seen.push(req.path);
                return { balance_usd: 4, currency: "USD" };
            }, header);
        const balance = await call("balance");
        assert.deepEqual(JSON.parse(text(balance)), { balance_usd: 4, currency: "USD" });
        assert.equal(balance._meta?.cost_usd, undefined);

        for (const [body, status, headers] of [
            [{ key_scope: "account_wide" }, 200, header],
            [{ policy_version: 1, zero_retention: "false", index_search: false }, 200, header],
            [{ policy_version: 1, zero_retention: false, index_search: true }, 200, header],
            [privatePolicy, 200, { headers: { "cache-control": "public" } }],
            [privatePolicy, 302, { headers: { location: "https://redirect.test/" } }],
            [{ detail: canary }, 503, header],
        ]) {
            policy(body, status, headers);
            const rejected = await call("agent-contacts");
            assert.equal(rejected.isError, true);
            assert.match(text(rejected), /HTTP 503/);
            assert.doesNotMatch(text(rejected), new RegExp(canary));
        }
        policy({ detail: "old API" }, 404);
        pool.intercept({ path: "/desearch/balance", method: "GET", headers: { authorization: credential } })
            .reply(200, { balance_usd: 4, currency: "USD" }, header);
        assert.equal((await call("balance")).isError, undefined);

        const previousRequired = process.env.RETENTION_AUTHORITY_REQUIRED;
        process.env.RETENTION_AUTHORITY_REQUIRED = "1";
        try {
            policy({ detail: "authority accidentally missing" }, 404);
            const required = await call("agent-contacts");
            assert.equal(required.isError, true);
            assert.match(text(required), /HTTP 503/);
        } finally {
            if (previousRequired === undefined) delete process.env.RETENTION_AUTHORITY_REQUIRED;
            else process.env.RETENTION_AUTHORITY_REQUIRED = previousRequired;
        }

        pool.intercept({ path: probe, method: "GET" })
            .replyWithError(new DOMException("Timed out", "TimeoutError"));
        assert.match(text(await call("agent-contacts")), /HTTP 503/);

        policy({ detail: "revoked" }, 401);
        const revoked = await call("agent-contacts");
        assert.match(text(revoked), /HTTP 401/);
        assert.equal(revoked.isError, true);
        assert.deepEqual(seen.filter((path) => path !== probe), ["/search", "/desearch/balance"]);
        assert.equal(directCalls, 0);
        mock.assertNoPendingInterceptors();
    } finally {
        await client.close();
        await server.close();
        setGlobalDispatcher(previous);
        await mock.close();
    }
});
