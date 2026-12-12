import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AgentsError } from "../build/agents-client.js";
import { createDesearchMcpServer } from "./helpers/standard-server.mjs";
import { data } from "./result-data.mjs";

// agent-account-settings: how one of the person's accounts sends, read, and changed only when they asked.

const UPSTREAM = "SupplierCo said: quota exceeded at supplier.example";
const LINKEDIN = "aaaaaaaa-aaaa-4aaa-8aaa-000000000001";
const MAILBOX = "aaaaaaaa-aaaa-4aaa-8aaa-000000000002";

const LINKEDIN_SETTINGS = {
    hourly_limit: 10,
    daily_limit: null,
    new_people_per_day: 20,
    sending_hours: { start: "09:00", end: "18:00" },
    sending_days: ["mon", "tue", "wed", "thu", "fri"],
    timezone: "Europe/Berlin",
    linkedin: { invitations_per_week: 100, messages_per_week: 100, profile_visits_per_week: 150 },
    ranges: { hourly_limit: { min: 1, max: 20 }, new_people_per_day: { min: 1, max: 100 } },
};
const ACCOUNTS = {
    accounts: [
        { id: LINKEDIN, channel: "linkedin", handle: "maya-keller", display_name: "Maya Keller", status: "connected", can_send: true, settings: LINKEDIN_SETTINGS },
        { id: MAILBOX, channel: "email", handle: "maya@studio.example", display_name: null, status: "connected", can_send: true, settings: { daily_limit: 40, warmup_enabled: false, ranges: { daily_limit: { min: 1, max: 500 } } } },
    ],
};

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
            page: async () => ({ items: [], total: 0 }),
        },
    };
}

async function withServer(agentsClient, fn) {
    const server = createDesearchMcpServer("dsr_test_key", {}, undefined, undefined, undefined, agentsClient);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "agent-account-settings", version: "0.0.1" });
    try {
        await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
        await fn(client);
    } finally {
        await client.close();
        await server.close();
    }
}

const call = (client, args) => client.callTool({ name: "agent-account-settings", arguments: args });
const text = (result) => result.content[0].text;

test("agent-account-settings reads an account's settings and their ranges, and changes nothing", async () => {
    const { client: agents, calls } = fakeAgents({ "GET /connected-accounts": ACCOUNTS });
    await withServer(agents, async (client) => {
        const result = await call(client, { account_id: LINKEDIN });
        assert.equal(result.isError, undefined, text(result));
        assert.match(text(result), /^Maya Keller \(maya-keller\) \(LinkedIn\): up to 20 new people a day; 10 an hour; Mon, Tue, Wed, Thu, Fri 09:00–18:00 Europe\/Berlin; a week: 100 connection requests, 100 messages, 150 profile visits\./);
        assert.deepEqual(data(result).settings.ranges, LINKEDIN_SETTINGS.ranges);
        assert.equal(calls.some((entry) => entry.method === "PATCH"), false);
    });
});

test("agent-account-settings changes only what the person asked for, with a fresh key each time", async () => {
    const saved = { ...LINKEDIN_SETTINGS, new_people_per_day: 15, linkedin: { invitations_per_week: 70, messages_per_week: 100, profile_visits_per_week: 150 }, provider_note: UPSTREAM };
    const { client: agents, calls } = fakeAgents({ "GET /connected-accounts": ACCOUNTS, [`PATCH /connected-accounts/${LINKEDIN}`]: { id: LINKEDIN, channel: "linkedin", settings: saved } });
    await withServer(agents, async (client) => {
        const without = await call(client, { account_id: LINKEDIN, new_people_per_day: 15 });
        assert.equal(without.isError, true);
        assert.match(text(without), /nothing changed/);
        assert.equal(calls.some((entry) => entry.method === "PATCH"), false);

        const result = await call(client, { account_id: LINKEDIN, new_people_per_day: 15, linkedin: { invitations_per_week: 70 }, sending_days: ["mon", "wed"], person_asked: true });
        assert.equal(result.isError, undefined, text(result));
        const patch = calls.find((entry) => entry.method === "PATCH");
        assert.equal(patch.path, `/connected-accounts/${LINKEDIN}`);
        assert.deepEqual(patch.body, { workspace_id: "ws-1", new_people_per_day: 15, linkedin: { invitations_per_week: 70 }, sending_days: ["mon", "wed"] });
        assert.match(patch.idempotencyKey, /^account-settings-[0-9a-f-]{36}$/);
        assert.match(text(result), /^Saved\. Maya Keller \(maya-keller\) \(LinkedIn\) now sends: up to 15 new people a day/);
        assert.equal(text(result).includes(UPSTREAM), false);
    });
});

test("agent-account-settings keeps a mailbox to its two settings and says a refused range in plain words", async () => {
    const outOfRange = new AgentsError("validation_failed", UPSTREAM, 422, { field: "hourly_limit", min: 1, max: 20 });
    const { client: agents, calls } = fakeAgents({
        "GET /connected-accounts": ACCOUNTS,
        [`PATCH /connected-accounts/${MAILBOX}`]: { id: MAILBOX, channel: "email", settings: { daily_limit: 60, warmup_enabled: true } },
        [`PATCH /connected-accounts/${LINKEDIN}`]: outOfRange,
    });
    await withServer(agents, async (client) => {
        const mailbox = await call(client, { account_id: MAILBOX, daily_limit: 60, warmup: true, person_asked: true });
        assert.equal(mailbox.isError, undefined, text(mailbox));
        assert.deepEqual(calls.find((entry) => entry.method === "PATCH").body, { workspace_id: "ws-1", daily_limit: 60, warmup_enabled: true });
        assert.match(text(mailbox), /60 emails a day; warming up/);

        const hours = await call(client, { account_id: MAILBOX, sending_days: ["mon"], person_asked: true });
        assert.equal(hours.isError, true);
        assert.match(text(hours), /a mailbox has only emails a day/);

        const refused = await call(client, { account_id: LINKEDIN, hourly_limit: 40, person_asked: true });
        assert.equal(refused.isError, true);
        assert.equal(text(refused), "Account settings: nothing changed. hourly_limit is not allowed on this account: it must be from 1 to 20. Call this without changes to read the ranges.");
        assert.equal(text(refused).includes(UPSTREAM), false);

        const missing = await call(client, { account_id: "nope", hourly_limit: 5, person_asked: true });
        assert.equal(missing.isError, true);
        assert.match(text(missing), /not found/);
    });
});

test("agent-account-settings is a write that is not destructive", async () => {
    const { client: agents } = fakeAgents();
    await withServer(agents, async (client) => {
        const tool = (await client.listTools()).tools.find((entry) => entry.name === "agent-account-settings");
        assert.ok(tool);
        assert.equal(tool.annotations.readOnlyHint, false);
        assert.equal(tool.annotations.destructiveHint, false);
        assert.deepEqual(tool.inputSchema.required, ["account_id"]);
        assert.match(tool.description, /Change only what the person asked for/);
    });
});
