import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AgentsError } from "../build/agents-client.js";
import { createDesearchMcpServer, } from "./helpers/standard-server.mjs";
import { suggest } from "../build/agents-tools.js";
import { data } from "./result-data.mjs";

// agent-account-disconnect: one of the person's sending accounts is disconnected, only after their yes.

// Text the agents service may have picked up from elsewhere. It must never reach a tool result.
const UPSTREAM = "SupplierCo said: quota exceeded at supplier.example";
const ACCOUNT = "aaaaaaaa-aaaa-4aaa-8aaa-000000000001";

function fakeAgents(answers = {}) {
    const calls = [];
    const answer = (method, path) => {
        const found = answers[`${method} ${path}`];
        if (found instanceof Error) throw found;
        return typeof found === "function" ? found(calls.at(-1)) : found ?? {};
    };
    const record = (method) => async (path, second, idempotencyKey) => {
        calls.push(method === "GET" || method === "DELETE" ? { method, path, query: second } : { method, path, body: second, idempotencyKey });
        return answer(method, path);
    };
    return {
        calls,
        client: {
            workspaceId: async () => "ws-1",
            get: record("GET"),
            post: record("POST"),
            patch: record("PATCH"),
            put: record("PUT"),
            delete: record("DELETE"),
            page: async (path, query) => {
                calls.push({ method: "PAGE", path, query });
                return { items: [], total: 0 };
            },
        },
    };
}

async function withServer(agentsClient, fn) {
    const server = createDesearchMcpServer("dsr_test_key", {}, undefined, undefined, undefined, agentsClient);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "agent-disconnect", version: "0.0.1" });
    try {
        await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
        await fn(client);
    } finally {
        await client.close();
        await server.close();
    }
}

const call = (client, name, args = {}) => client.callTool({ name, arguments: args });
const text = (result) => result.content[0].text;

const DISCONNECTED = {
    account_id: ACCOUNT,
    channel: "linkedin",
    handle: "maya-keller",
    display_name: UPSTREAM,
    disconnected: true,
    already_disconnected: false,
    disconnected_at: "2026-11-25T15:00:00.000Z",
    campaigns: {
        paused: [{ id: "camp-1", name: "Berlin designers", connected_account_id: ACCOUNT, note: UPSTREAM }],
        sender_removed: [{ id: "camp-2", name: "Two mailboxes" }],
    },
    reply_automation: { turned_off: 1, suggestions_withdrawn: 2 },
    daily_fee: { stopped_after: "2026-11-25", paid: true, provider_note: UPSTREAM },
    kept: ["conversations", "contacts"],
};

test("agent-account-disconnect: nothing happens without the person's yes", async () => {
    const { client: agents, calls } = fakeAgents();
    await withServer(agents, async (client) => {
        for (const person_said_yes of [false]) {
            const result = await call(client, "agent-account-disconnect", { account_id: ACCOUNT, person_said_yes });
            assert.equal(result.isError, true);
            assert.match(text(result), /nothing changed/);
            assert.match(text(result), /conversations and contacts stay/);
        }
        assert.equal(calls.length, 0);
    });
});

test("agent-account-disconnect: disconnects the account and says what stopped and what stays, field by field", async () => {
    const { client: agents, calls } = fakeAgents({ [`DELETE /connected-accounts/${ACCOUNT}`]: DISCONNECTED });
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-account-disconnect", { account_id: ACCOUNT, person_said_yes: true });
        assert.equal(result.isError, undefined);
        assert.deepEqual(calls, [{ method: "DELETE", path: `/connected-accounts/${ACCOUNT}`, query: { workspace_id: "ws-1" } }]);
        assert.deepEqual(data(result), {
            account_id: ACCOUNT,
            channel: "linkedin",
            handle: "maya-keller",
            disconnected: true,
            already_disconnected: false,
            paused: [{ campaign_id: "camp-1", name: "Berlin designers" }],
            sender_removed: [{ campaign_id: "camp-2", name: "Two mailboxes" }],
            replies_stopped: true,
            fee_stops_after: "2026-11-25",
            kept: ["conversations", "contacts"],
        });
        assert.match(text(result), /^Disconnected\. Nothing more is sent from this account\. Paused 1 campaign/);
        assert.match(text(result), /Its daily fee stops after 2026-11-25\. Conversations and contacts stay\./);
        assert.doesNotMatch(text(result), /SupplierCo|supplier\.example/);
    });
});

test("agent-account-disconnect: a repeat says it was already disconnected", async () => {
    const { client: agents } = fakeAgents({
        [`DELETE /connected-accounts/${ACCOUNT}`]: { ...DISCONNECTED, already_disconnected: true, campaigns: { paused: [], sender_removed: [] }, daily_fee: null },
    });
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-account-disconnect", { account_id: ACCOUNT, person_said_yes: true });
        assert.match(text(result), /^This account was already disconnected; nothing more changed\. Conversations and contacts stay\./);
        assert.equal(data(result).fee_stops_after, null);
    });
});

test("agent-account-disconnect: refusals in plain words, never the service's own text", async () => {
    const cases = [
        [new AgentsError("domain_mailbox", `${UPSTREAM} (domain_mailbox)`, 409), /came with a domain the person bought in Desearch/],
        [new AgentsError("not_found", `${UPSTREAM} (not_found)`, 404), /was not found\. Check agent-status/],
        [new AgentsError("try_again", "Desearch Agents is not available right now.", 503), /nothing changed this time\. Try again in a minute/],
    ];
    for (const [error, said] of cases) {
        const { client: agents } = fakeAgents({ [`DELETE /connected-accounts/${ACCOUNT}`]: error });
        await withServer(agents, async (client) => {
            const result = await call(client, "agent-account-disconnect", { account_id: ACCOUNT, person_said_yes: true });
            assert.equal(result.isError, true);
            assert.match(text(result), said);
            assert.doesNotMatch(text(result), /SupplierCo/);
        });
    }
});

test("agent-account-disconnect is listed as destructive, and agent-status offers it once an account is connected", async () => {
    const { client: agents } = fakeAgents();
    await withServer(agents, async (client) => {
        const tool = (await client.listTools()).tools.find((entry) => entry.name === "agent-account-disconnect");
        assert.ok(tool);
        assert.equal(tool.annotations.destructiveHint, true);
        assert.match(tool.description, /What stops: nothing more is sent from it/);
        assert.match(tool.description, /daily account fee, if it has one \(a mailbox has none\), stops after today/);
        assert.match(tool.description, /What stays: conversations and contacts/);
        assert.deepEqual(tool.inputSchema.required.sort(), ["account_id", "person_said_yes"]);
        const status = (await client.listTools()).tools.find((entry) => entry.name === "agent-status");
        assert.match(status.description, /agent-account-disconnect/);
    });
    const base = { hasBrief: true, peopleSaved: 0, drafts: 0, running: 0, waiting: 0, canSend: true, blocked: false };
    assert.ok(suggest({ ...base, accounts: 1 }).some((offer) => offer.do === "disconnect_account"));
    assert.ok(!suggest({ ...base, accounts: 0 }).some((offer) => offer.do === "disconnect_account"));
});
