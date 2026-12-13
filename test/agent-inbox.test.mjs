import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AgentsError } from "../build/agents-client.js";
import { createDesearchMcpServer } from "./helpers/standard-server.mjs";
import { data } from "./result-data.mjs";

// Answers: how Desearch handles them on each account (reply mode), and the
// replies it suggests.

const UPSTREAM = "SupplierCo said: quota exceeded at supplier.example";

function fakeAgents(answers = {}) {
    const calls = [];
    const answer = (method, path) => {
        const found = answers[`${method} ${path}`];
        if (found instanceof Error) throw found;
        return typeof found === "function" ? found() : found ?? {};
    };
    return {
        calls,
        client: {
            workspaceId: async () => "ws-1",
            get: async (path, query) => {
                calls.push({ method: "GET", path, query });
                return answer("GET", path);
            },
            post: async (path, body, idempotencyKey) => {
                calls.push({ method: "POST", path, body, idempotencyKey });
                return answer("POST", path);
            },
            patch: async (path, body, idempotencyKey) => {
                calls.push({ method: "PATCH", path, body, idempotencyKey });
                return answer("PATCH", path);
            },
            delete: async (path, query) => {
                calls.push({ method: "DELETE", path, query });
                return answer("DELETE", path);
            },
            page: async (path, query) => {
                calls.push({ method: "PAGE", path, query });
                const value = answer("PAGE", path);
                return Array.isArray(value) ? { items: value, total: value.length } : { items: [], total: 0 };
            },
        },
    };
}

async function withServer(agentsClient, fn) {
    const server = createDesearchMcpServer("dsr_test_key", {}, undefined, undefined, undefined, agentsClient);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "agent-inbox", version: "0.0.1" });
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

const ACCOUNTS = {
    accounts: [
        { id: "acc-1", channel: "linkedin", handle: "maya-keller", status: "connected", can_send: true, last_error: UPSTREAM },
        { id: "mail-1", channel: "email", handle: "maya@billo.example", status: "connected", can_send: true },
        { id: "tg-1", channel: "telegram", handle: "maya_k", status: "connected", can_send: true },
    ],
};
const POLICIES = [
    {
        id: "pol-1",
        channel: "linkedin",
        account_kind: "connected",
        account_id: "acc-1",
        mode: "suggest",
        enabled: true,
        max_replies_per_hour: 20,
        max_replies_per_day: 160,
        business_timezone: "Europe/Berlin",
        business_hour_start: 8,
        business_hour_end: 17,
        min_confidence: 0.9,
        require_review_below_confidence: 0.97,
        prompt_context: "Always offer a call on Thursday.",
        safety: { block_links: true },
    },
    {
        id: "pol-2",
        channel: "email",
        account_kind: "workspace",
        account_id: null,
        mode: "auto_reply",
        enabled: true,
        max_replies_per_hour: 0,
        max_replies_per_day: 30,
        business_timezone: "UTC",
        business_hour_start: 9,
        business_hour_end: 18,
    },
];

test("agent-reply-mode shows every connected account's reply mode in one table", async () => {
    const { client: agents, calls } = fakeAgents({ "GET /connected-accounts": ACCOUNTS, "GET /inbox-automation/policies": POLICIES });
    await withServer(agents, async (client) => {
        const listed = await call(client, "agent-reply-mode");
        assert.equal(listed.isError, undefined);
        assert.equal(
            data(listed).table_markdown,
            [
                "| Account | Channel | Reply mode | Most answers sent | Business hours |",
                "|---|---|---|---|---|",
                "| maya-keller | LinkedIn | Suggest | — | — |",
                "| maya@billo.example | Email | Auto-reply (all accounts) | no limit an hour, 30 a day | 09:00–18:00 UTC |",
                "| maya_k | Telegram | Off | — | — |",
            ].join("\n")
        );
        const [linkedin, email, telegram] = data(listed).accounts;
        assert.equal(linkedin.reply_mode, "suggest");
        assert.equal(linkedin.set_for, "this account");
        assert.deepEqual(linkedin.business_hours, { from: "08:00", to: "17:00", timezone: "Europe/Berlin" });
        assert.equal(email.set_for, "all accounts");
        assert.deepEqual(email.limits, { per_hour: null, per_day: 30, note: "null is no limit" });
        assert.equal(telegram.reply_mode, "off");
        assert.equal(telegram.limits, null);
        assert.equal(text(listed).includes(UPSTREAM), false);
        assert.equal(calls.some((entry) => entry.method === "POST"), false);
        assert.deepEqual(calls.find((entry) => entry.path === "/inbox-automation/policies").query, { workspace_id: "ws-1", limit: 100 });
    });
});

test("agent-reply-mode sets suggest for one account and keeps the rest of its setting", async () => {
    const { client: agents, calls } = fakeAgents({
        "GET /connected-accounts": ACCOUNTS,
        "GET /inbox-automation/policies": POLICIES,
        "POST /inbox-automation/policies": () => ({ ...POLICIES[0], ...calls.at(-1).body, id: "pol-1" }),
    });
    await withServer(agents, async (client) => {
        const set = await call(client, "agent-reply-mode", { account_id: "acc-1", mode: "suggest" });
        assert.equal(set.isError, undefined);
        assert.match(text(set), /suggested reply to each answer on this LinkedIn account/);
        const sent = calls.find((entry) => entry.method === "POST");
        assert.deepEqual(sent.body, {
            workspace_id: "ws-1",
            channel: "linkedin",
            account_kind: "connected",
            account_id: "acc-1",
            mode: "suggest",
            enabled: true,
            max_replies_per_hour: 20,
            max_replies_per_day: 160,
            business_timezone: "Europe/Berlin",
            business_hour_start: 8,
            business_hour_end: 17,
            min_confidence: 0.9,
            require_review_below_confidence: 0.97,
            prompt_context: "Always offer a call on Thursday.",
            safety: { block_links: true },
        });
        assert.match(sent.idempotencyKey, /^reply-mode-/);
        assert.equal(data(set).reply_mode, "suggest");

        // A new account starts from the app's limits; off turns it off.
        await call(client, "agent-reply-mode", { account_id: "tg-1", mode: "off" });
        const off = calls.filter((entry) => entry.method === "POST").at(-1).body;
        assert.deepEqual(
            { channel: off.channel, kind: off.account_kind, id: off.account_id, mode: off.mode, enabled: off.enabled, hour: off.max_replies_per_hour, day: off.max_replies_per_day, zone: off.business_timezone, from: off.business_hour_start, to: off.business_hour_end },
            { channel: "telegram", kind: "connected", id: "tg-1", mode: "off", enabled: false, hour: 20, day: 160, zone: "UTC", from: 9, to: 18 }
        );
        assert.equal("prompt_context" in off, false);
        // Each change is applied, never answered from an earlier request.
        const keys = calls.filter((entry) => entry.method === "POST").map((entry) => entry.idempotencyKey);
        assert.notEqual(keys[0], keys[1]);
    });
});

test("agent-reply-mode turns on auto-reply only after a yes, and says the limits and hours", async () => {
    const { client: agents, calls } = fakeAgents({
        "GET /connected-accounts": ACCOUNTS,
        "GET /inbox-automation/policies": POLICIES,
        "POST /inbox-automation/policies": () => ({ ...calls.at(-1).body, id: "pol-9" }),
    });
    await withServer(agents, async (client) => {
        for (const yes of [undefined, false]) {
            const refused = await call(client, "agent-reply-mode", { account_id: "mail-1", mode: "auto_reply", ...(yes === undefined ? {} : { person_said_yes: yes }) });
            assert.equal(refused.isError, true);
            assert.match(text(refused), /not changed/);
            assert.match(text(refused), /at most 5 answers an hour and 25 a day, sent only between 09:00 and 18:00 \(UTC\)/);
        }
        assert.equal(calls.some((entry) => entry.method === "POST"), false);

        const on = await call(client, "agent-reply-mode", {
            account_id: "mail-1",
            mode: "auto_reply",
            replies_per_hour: 4,
            timezone: "Europe/Berlin",
            hours_from: 8,
            hours_to: 20,
            person_said_yes: true,
        });
        assert.equal(on.isError, undefined);
        assert.match(text(on), /at most 4 answers an hour and 25 a day, sent only between 08:00 and 20:00 \(Europe\/Berlin\)/);
        assert.match(text(on), /turn it off any time/);
        const sent = calls.find((entry) => entry.method === "POST").body;
        // A mailbox has a setting of its own.
        assert.deepEqual(
            { channel: sent.channel, kind: sent.account_kind, id: sent.account_id, mode: sent.mode, enabled: sent.enabled, hour: sent.max_replies_per_hour, day: sent.max_replies_per_day },
            { channel: "email", kind: "email", id: "mail-1", mode: "auto_reply", enabled: true, hour: 4, day: 25 }
        );
        assert.deepEqual(data(on).limits, { per_hour: 4, per_day: 25, note: "null is no limit" });
        assert.deepEqual(data(on).business_hours, { from: "08:00", to: "20:00", timezone: "Europe/Berlin" });
    });
});

test("agent-reply-mode refuses what it cannot do before writing anything", async () => {
    const { client: agents, calls } = fakeAgents({ "GET /connected-accounts": ACCOUNTS, "GET /inbox-automation/policies": [] });
    await withServer(agents, async (client) => {
        const cases = [
            [{ mode: "suggest" }, /say which account/],
            [{ replies_per_day: 10 }, /Send the mode/],
            [{ account_id: "acc-1", mode: "suggest", timezone: "Mars/Olympus" }, /is not a time zone/],
            [{ account_id: "acc-1", mode: "suggest", hours_from: 18, hours_to: 9 }, /must start before they end/],
            [{ account_id: "acc-404", mode: "suggest" }, /not connected to Desearch/],
            [{ account_id: "acc-1", mode: "monitor" }, null],
        ];
        for (const [args, words] of cases) {
            const refused = await call(client, "agent-reply-mode", args);
            assert.equal(refused.isError, true, JSON.stringify(args));
            if (words) assert.match(text(refused), words);
        }
        assert.equal(calls.some((entry) => entry.method === "POST"), false);
    });
    const down = fakeAgents({ "GET /connected-accounts": new AgentsError("unavailable", "Desearch Agents is not available right now. Try again in a moment.", 503) });
    await withServer(down.client, async (client) => {
        const result = await call(client, "agent-reply-mode");
        assert.equal(result.isError, true);
        assert.match(text(result), /^Reply mode: Desearch Agents is not available right now/);
    });
});

test("agent-replies adds the reply Desearch suggests: shortened in the table, whole in the data", async () => {
    const long = `Thanks Anna! Thursday works. ${"I can walk you through bookings, deposits and reminders. ".repeat(4)}Does 15:00 suit you?`;
    const { client: agents, calls } = fakeAgents({
        "GET /campaigns/camp-1": { id: "camp-1", name: "Restaurants" },
        "GET /conversations": [
            { id: "conv-1", platform: "linkedin", contact: { name: "Anna Schmidt" }, last_message: { body: "Can you show me on Thursday?", created_at: "2026-11-24T09:00:00Z" } },
            { id: "conv-2", platform: "email", contact: { email: "omar@example.com" }, last_message: { body: "And the price?", created_at: "2026-11-24T08:30:00Z" } },
            { id: "conv-3", platform: "email", contact: { email: "lea@example.com" }, last_message: { body: "Hello?", created_at: "2026-11-24T08:00:00Z" } },
        ],
        "GET /inbox-automation/candidates": [
            { id: "cand-1", conversation_id: "conv-1", status: "drafted", classification: "meeting_request", proposed_reply: long, latest_inbound_at: "2026-11-24T09:00:00+00:00", reason: UPSTREAM },
            // An older one for the same conversation: the newest wins.
            { id: "cand-0", conversation_id: "conv-1", status: "drafted", proposed_reply: "Old draft", latest_inbound_at: "2026-11-20T09:00:00Z" },
            // Written before Omar's latest message.
            { id: "cand-2", conversation_id: "conv-2", status: "drafted", proposed_reply: "Here is the deck.", latest_inbound_at: "2026-11-23T10:00:00Z" },
            { id: "cand-3", conversation_id: "conv-3", status: "drafted", proposed_reply: null },
            { id: "cand-9", conversation_id: "conv-other", status: "drafted", proposed_reply: "Not shown" },
        ],
    });
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-replies", { campaign_id: "camp-1" });
        const [anna, omar, lea] = data(result).replies;
        assert.equal(anna.suggested_reply, long);
        assert.equal(anna.suggested_reply_kind, "meeting_request");
        assert.equal(omar.suggested_reply, null);
        assert.equal(lea.suggested_reply, null);
        const row = data(result).table_markdown.split("\n")[2];
        assert.ok(row.endsWith(`| ${long.slice(0, 159).trimEnd()}… | [Open](https://console.desearch.ai/inbox/conv-1) |`), row);
        assert.match(text(result), /the suggested reply when there is one/);
        assert.equal(text(result).includes("Not shown"), false);
        assert.equal(text(result).includes("Old draft"), false);
        assert.equal(text(result).includes(UPSTREAM), false);
        assert.deepEqual(calls.find((entry) => entry.path === "/inbox-automation/candidates").query, { workspace_id: "ws-1", status: "drafted", limit: 100 });
    });

    // No suggestions to read: the replies are still shown; nobody waiting: nothing is read.
    const quiet = fakeAgents({
        "GET /conversations": [{ id: "conv-1", platform: "email", contact: { email: "a@example.com" }, last_message: { body: "Hi" } }],
        "GET /inbox-automation/candidates": new AgentsError("forbidden_scope", "Missing scope (forbidden_scope)", 403),
    });
    await withServer(quiet.client, async (client) => {
        const result = await call(client, "agent-replies", { campaign_id: "camp-1" });
        assert.equal(data(result).waiting, 1);
        assert.equal(data(result).replies[0].suggested_reply, null);
    });
    const none = fakeAgents({ "GET /conversations": [] });
    await withServer(none.client, async (client) => {
        await call(client, "agent-replies", { campaign_id: "camp-1" });
        assert.equal(none.calls.some((entry) => entry.path === "/inbox-automation/candidates"), false);
    });
});

test("agent-replies source direct: the accounts' own direct messages waiting, no campaign and no pitch; the campaign list says how many wait", async () => {
    const { client: agents, calls } = fakeAgents({
        "GET /inbox": {
            conversations: [
                { id: "conv-dm-1", platform: "telegram", source: "direct", badge: true, read_status: "unread", account: { kind: "connected", id: "acct-tg" }, contact: { name: "Nika" }, last_message: { direction: "inbound", body: "Free for a call tomorrow?", created_at: "2026-11-30T08:00:00Z" } },
                // An older chat the account already had when it was connected: listed in the Inbox, not waiting here.
                { id: "conv-dm-old", platform: "linkedin", source: "direct", badge: false, account: { kind: "connected", id: "acct-li" }, contact: { name: "Old Friend" }, last_message: { direction: "inbound", body: "Long time", created_at: "2024-05-01T08:00:00Z" } },
                { id: "conv-dm-x", platform: "x", source: "direct", badge: true, account: { kind: "connected", id: "acct-x" }, contact: { handle: "inesd" }, last_message: { direction: "inbound", body: "Coffee in Lisbon?", created_at: "2026-11-29T08:00:00Z" } },
            ],
            counts: { all: 3, needs_reply: 3 },
            badge: 2,
        },
        "GET /campaigns/setup": { prices: { per_message_usd: { x: 0.02 } } },
        "GET /inbox/counts": { counts: { needs_reply: 0 }, direct: { all: 120, unread: 9, badge: 2 }, badge: 2 },
        "PAGE /campaigns": [],
    });
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-replies", { source: "direct" });
        const request = calls.find((entry) => entry.path === "/inbox");
        assert.equal(request.query.source, "direct");
        assert.equal(request.query.view, "needs_reply");
        const { replies, waiting } = data(result);
        assert.equal(waiting, 2);
        assert.deepEqual(replies.map((reply) => [reply.conversation_id, reply.channel, reply.direct, reply.campaign]), [["conv-dm-1", "telegram", true, null], ["conv-dm-x", "x", true, null]]);
        assert.equal(replies[1].reply_price_usd, 0.02);
        assert.equal(replies[0].suggested_reply, null);
        assert.match(text(result), /not answers to a campaign/);
        assert.match(text(result), /do not pitch/);
        assert.match(text(result), /A reply on X costs \$0\.02/);
        assert.equal(text(result).includes("Old Friend"), false);
        // Desearch writes no suggestions for direct messages: none are read.
        assert.equal(calls.some((entry) => entry.path.startsWith("/inbox-automation")), false);
    });

    // The campaigns' list (the default) says in one line that direct messages wait too.
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-replies", {});
        assert.equal(data(result).direct_waiting, 2);
        assert.match(text(result), /2 direct messages on the person's connected accounts also wait for a reply/);
        assert.match(text(result), /source direct/);
    });
});
