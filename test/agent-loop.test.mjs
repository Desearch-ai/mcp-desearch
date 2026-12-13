import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AgentsError } from "../build/agents-client.js";
import { createDesearchMcpServer } from "./helpers/standard-server.mjs";
import { chooseSender, messageOptionOf, newPeopleLine, newPeopleOf, priceText, retryOf } from "../build/agents-tools.js";
import { data } from "./result-data.mjs";

// The campaign loop and one-to-one messages: a campaign that takes the new
// people its lead agent finds, failed sends sent again, replies on X, and a
// message to one contact (or a few) without a campaign. Nothing reaches
// another person without the person's yes.

// Text the agents service may have picked up from elsewhere. It must never reach a tool result.
const UPSTREAM = "SupplierCo said: quota exceeded at supplier.example";

function fakeAgents(given = {}) {
    const calls = [];
    const answers = { "GET /connected-accounts": { accounts: [{ id: "li-1", channel: "linkedin", can_send: true }] }, ...given };
    const answer = (method, path, entry) => {
        const found = answers[`${method} ${path}`];
        if (found instanceof Error) throw found;
        return typeof found === "function" ? found(entry) : found ?? {};
    };
    const record = (method) => async (path, second, idempotencyKey) => {
        const entry = method === "GET" || method === "DELETE" ? { method, path, query: second } : { method, path, body: second, idempotencyKey };
        calls.push(entry);
        return answer(method, path, entry);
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
    const client = new Client({ name: "agent-loop", version: "0.0.1" });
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
// The words before the answer's data (its JSON, after the last blank line).
const say = (result) => {
    const all = text(result);
    const at = all.lastIndexOf("\n\n{");
    return at < 0 ? all : all.slice(0, at);
};

const NEW_PEOPLE = { lists: [{ id: "list-1", name: "Berlin designers" }], per_day: 20, per_person_max_usd: 0, max_per_day_usd: 0, statement: UPSTREAM };
const LAUNCH = {
    ready: true,
    blockers: [],
    recipients: 12,
    steps: [{ order: 1, kind: "message", subject: "", body: "Hi {{first_name}}", delay_hours: 0 }],
    pace: { daily_cap: 20, days_to_reach_everyone: 1, sending_days: ["mon"], window: { start: "09:00", end: "17:00" }, timezone: "Europe/Berlin" },
    estimated_cost_usd: 0,
    cost: { per_message_usd: 0, first_step_usd: 0, max_total_usd: 0, basis: UPSTREAM },
    warnings: [],
    approval_token: "tok-1",
    approval_expires_at: "2026-11-27T10:00:00.000Z",
};
const DRAFT = { channel: "linkedin", name: "Designers", list_id: "list-1", message: "Hi {{first_name}}", timezone: "Europe/Berlin", no_follow_ups: true };

// ---------------------------------------------------------------------------
// D1: the new people a lead agent finds.

test("agent-draft-campaign: new_people_per_day asks for the open-ended part, and the draft says it before the yes", async () => {
    const { client: agents, calls } = fakeAgents({
        "POST /campaigns/linkedin": { id: "camp-1", status: "draft" },
        "POST /campaigns/camp-1/preview": { launch: { ...LAUNCH, new_people: NEW_PEOPLE } },
    });
    await withServer(agents, async (client) => {
        const draft = await call(client, "agent-draft-campaign", { person_saw_messages: true, no_follow_ups: true, ...DRAFT, new_people_per_day: 20 });
        assert.equal(draft.isError, undefined, text(draft));
        assert.deepEqual(calls.find((entry) => entry.path === "/campaigns/linkedin").body.follow_agent, { per_day: 20 });
        assert.deepEqual(data(draft).new_people, {
            lists: [{ list_id: "list-1", name: "Berlin designers" }],
            per_day: 20,
            per_person_max_usd: 0,
            max_per_day_usd: 0,
            first_line: null,
        });
        assert.match(say(draft), /It also writes to the new people your lead agent finds from now on, up to 20 a day, at the same price per message and the same pace/);
        assert.doesNotMatch(say(draft), /first line/);
        assert.match(say(draft), /keeps going until the campaign is paused\. The person's yes covers it too/);
        // The service's own sentence is not passed on; the numbers are said here.
        assert.equal(text(draft).includes(UPSTREAM), false);
    });
});

test("agent-draft-campaign: off by default, and a list no lead agent fills is refused in plain words", async () => {
    const { client: agents, calls } = fakeAgents({
        "POST /campaigns/linkedin": { id: "camp-1", status: "draft" },
        "POST /campaigns/camp-1/preview": { launch: LAUNCH },
    });
    await withServer(agents, async (client) => {
        const draft = await call(client, "agent-draft-campaign", { person_saw_messages: true, ...DRAFT });
        assert.equal("follow_agent" in calls.find((entry) => entry.path === "/campaigns/linkedin").body, false);
        assert.equal(data(draft).new_people, null);
        assert.doesNotMatch(say(draft), /new people your lead agent finds/);
    });
    const refused = fakeAgents({
        "POST /campaigns/linkedin": new AgentsError("validation_failed", `${UPSTREAM} (validation_failed)`, 422, { field: "follow_agent", reason: "no_agent_list" }),
    });
    await withServer(refused.client, async (client) => {
        const draft = await call(client, "agent-draft-campaign", { person_saw_messages: true, no_follow_ups: true, ...DRAFT, new_people_per_day: 5 });
        assert.equal(draft.isError, true);
        assert.match(text(draft), /Only a lead agent's list can take the new people the agent finds later/);
        assert.doesNotMatch(text(draft), /SupplierCo/);
        assert.equal(refused.calls.some((entry) => entry.path.endsWith("/preview")), false);
    });
});

test("agent-launch: the preview says the open-ended part, the yes covers it, and the start says it again", async () => {
    const { client: agents } = fakeAgents({
        "POST /campaigns/camp-1/preview": { launch: { ...LAUNCH, new_people: { ...NEW_PEOPLE, per_day: null, max_per_day_usd: null } } },
        "POST /campaigns/camp-1/run": { run_id: "run-1", launch: { ...LAUNCH, new_people: NEW_PEOPLE } },
    });
    await withServer(agents, async (client) => {
        const tool = (await client.listTools()).tools.find((entry) => entry.name === "agent-launch");
        assert.match(tool.description, /When the preview has new_people.*the yes covers it too/);
        const preview = await call(client, "agent-launch", { campaign_id: "camp-1" });
        assert.match(say(preview), /new people your lead agent finds from now on, with no daily limit/);
        const started = await call(client, "agent-launch", { campaign_id: "camp-1", approval_token: "tok-1", person_said_yes: true });
        // When it sends is said in the campaign's own time zone (agent-times.ts), before what it also does.
        assert.match(say(started), /^Started\. Messages go out at the pace below\. (Sending now|Not sending right now): it is [A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2}, \d{2}:\d{2} \([A-Za-z_/]+\)[^\n]*? It also writes to the new people your lead agent finds, up to 20 a day, until it is paused\./);
    });
});

test("agent-draft-campaign: with {{opener}}, the draft says Desearch writes the new people's first line and what it costs", async () => {
    // The assistant writes an opener for everyone on the list now; nobody writes one for the
    // people the lead agent finds later, so the service writes it at their first send.
    const follows = { ...NEW_PEOPLE, per_person_max_usd: 0.02, max_per_day_usd: 0.4, opener: { written_by: "desearch_ai", price_usd: 0.01 } };
    const { client: agents } = fakeAgents({
        "POST /campaigns/linkedin": { id: "camp-1", status: "draft" },
        "POST /campaigns/camp-1/preview": { launch: { ...LAUNCH, new_people: follows } },
    });
    await withServer(agents, async (client) => {
        const draft = await call(client, "agent-draft-campaign", { person_saw_messages: true, no_follow_ups: true, ...DRAFT, new_people_per_day: 20 });
        assert.equal(draft.isError, undefined, text(draft));
        assert.deepEqual(data(draft).new_people.first_line, { written_by: "desearch_ai", price_usd: 0.01 });
        assert.match(
            say(draft),
            /Nobody writes a first line \(\{\{opener\}\}\) for those new people, so Desearch's AI writes each one's from why the agent picked them, for \$0\.01 each, at most \$0\.40 a day for them\./
        );
        const tool = (await client.listTools()).tools.find((entry) => entry.name === "agent-draft-campaign");
        assert.match(tool.description, /Desearch's AI writes the first line of each new person/);
    });
});

test("newPeopleLine: the written first line is said only when the service says so, free when it has no price", () => {
    assert.doesNotMatch(newPeopleLine({ per_day: 3, max_per_day_usd: 0.06 }), /first line/);
    assert.doesNotMatch(newPeopleLine({ per_day: 3, max_per_day_usd: 0.06, first_line: null }), /first line/);
    assert.match(newPeopleLine({ per_day: 3, max_per_day_usd: 0.03, first_line: { written_by: "desearch_ai", price_usd: 0 } }), /Desearch's AI writes each one's from why the agent picked them, at most \$0\.03 a day for them\./);
    assert.deepEqual(newPeopleOf({ lists: [], per_day: 3, opener: { written_by: "desearch_ai", price_usd: 0.01 } }).first_line, { written_by: "desearch_ai", price_usd: 0.01 });
    assert.equal(newPeopleOf({ lists: [], per_day: 3 }).first_line, null);
    assert.equal(newPeopleOf({ lists: [], per_day: 3, opener: { written_by: "someone" } }).first_line, null);
});

test("newPeopleLine: nothing for a campaign that takes nobody new", () => {
    assert.equal(newPeopleLine(null), null);
    assert.match(newPeopleLine({ per_day: 3, max_per_day_usd: 0.06 }), /up to 3 a day, at the same price per message and the same pace, at most \$0\.06 a day for them/);
});

// ---------------------------------------------------------------------------
// D2: failed sends, sent again.

const RETRY_CHECK = {
    campaign_id: "camp-1",
    campaign_status: "running",
    dry_run: true,
    people: 3,
    kept: [{ reason: "may_have_been_sent", count: 1 }],
    sends: "now",
    cost: { per_message_usd: 0.02, max_messages: 3, max_total_usd: 0.06 },
    note: UPSTREAM,
};

test("agent-campaign-retry: without a yes it only checks and says how many, what is kept and the most it costs", async () => {
    const { client: agents, calls } = fakeAgents({ "GET /campaigns/camp-1/retry": RETRY_CHECK });
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-campaign-retry", { campaign_id: "camp-1" });
        assert.equal(result.isError, undefined);
        assert.deepEqual(calls, [{ method: "GET", path: "/campaigns/camp-1/retry", query: { workspace_id: "ws-1" } }]);
        assert.match(say(result), /^Nothing has been sent\. 3 people would get their message again, at most \$0\.06/);
        assert.match(say(result), /1 failed send is kept: it may already have reached the person/);
        assert.match(say(result), /go out at its pace right after the yes/);
        assert.equal(data(result).people, 3);
        assert.doesNotMatch(text(result), /SupplierCo/);
        // Asking with a yes but no figure sends nothing either.
        const noFigure = await call(client, "agent-campaign-retry", { campaign_id: "camp-1", person_said_yes: true });
        assert.equal(noFigure.isError, true);
        assert.equal(calls.some((entry) => entry.method === "POST"), false);
    });
});

test("agent-campaign-retry: with the yes and the figure seen, it sends them again once", async () => {
    const { client: agents, calls } = fakeAgents({
        "GET /campaigns/camp-1/retry": RETRY_CHECK,
        "POST /campaigns/camp-1/retry": { ...RETRY_CHECK, dry_run: false },
    });
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-campaign-retry", { campaign_id: "camp-1", person_said_yes: true, max_total_usd: 0.06 });
        assert.equal(result.isError, undefined, text(result));
        const post = calls.find((entry) => entry.method === "POST");
        // Desearch checks the total again.
        assert.deepEqual(post.body, { workspace_id: "ws-1", confirmed_total_usd: 0.06 });
        assert.match(post.idempotencyKey, /^retry-[0-9a-f]{40}$/);
        assert.match(say(result), /^Done\. 3 people get their message again, at most \$0\.06 \(charged per message actually sent\)\. They go out at the campaign's pace\./);
    });
});

test("agent-campaign-retry: a finished campaign is paused and must be started again; a higher cost or a draft is refused", async () => {
    const finished = fakeAgents({
        "GET /campaigns/camp-1/retry": { ...RETRY_CHECK, campaign_status: "completed", sends: "when_started", kept: [] },
        "POST /campaigns/camp-1/retry": { ...RETRY_CHECK, campaign_status: "paused", sends: "when_started", kept: [], dry_run: false },
    });
    await withServer(finished.client, async (client) => {
        const result = await call(client, "agent-campaign-retry", { campaign_id: "camp-1", person_said_yes: true, max_total_usd: 0.06 });
        assert.match(say(result), /The campaign had finished, so it is now paused: they go out only after it is started again with agent-launch/);
    });
    const dearer = fakeAgents({ "GET /campaigns/camp-1/retry": RETRY_CHECK });
    await withServer(dearer.client, async (client) => {
        const result = await call(client, "agent-campaign-retry", { campaign_id: "camp-1", person_said_yes: true, max_total_usd: 0.02 });
        assert.equal(result.isError, true);
        assert.match(text(result), /can now cost up to \$0\.06 for 3 people, more than the \$0\.02 the person saw/);
        assert.equal(dearer.calls.some((entry) => entry.method === "POST"), false);
    });
    const draft = fakeAgents({ "GET /campaigns/camp-1/retry": new AgentsError("campaign_not_started", `${UPSTREAM} (campaign_not_started)`, 409) });
    await withServer(draft.client, async (client) => {
        const result = await call(client, "agent-campaign-retry", { campaign_id: "camp-1" });
        assert.equal(result.isError, true);
        assert.match(text(result), /still a draft/);
        assert.doesNotMatch(text(result), /SupplierCo/);
    });
});

test("agent-campaign-retry: says when a retried person's first line is written for them, inside the total", async () => {
    // A person the lead agent added later failed before they had a first line: the retry writes it.
    const check = { ...RETRY_CHECK, people: 1, kept: [], cost: { per_message_usd: 0.01, max_messages: 1, first_lines: 1, per_first_line_usd: 0.01, max_total_usd: 0.02 } };
    const { client: agents } = fakeAgents({ "GET /campaigns/camp-1/retry": check });
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-campaign-retry", { campaign_id: "camp-1" });
        assert.match(say(result), /1 person would get their message again, at most \$0\.02 \(charged per message actually sent\)\. That includes the first line Desearch's AI writes for 1 of them \(\$0\.01 each\): the lead agent found them after the campaign started, so nobody wrote one\./);
        assert.deepEqual(data(result).cost, { per_message_usd: 0.01, max_messages: 1, max_total_usd: 0.02, first_lines: 1, per_first_line_usd: 0.01 });
    });
    assert.deepEqual(retryOf({ cost: { max_total_usd: 0.02, first_lines: 0, per_first_line_usd: 0.01 } }).cost, { per_message_usd: null, max_messages: null, max_total_usd: 0.02 });
});

test("retryOf: field by field, nothing else", () => {
    assert.deepEqual(retryOf({ people: 2.7, kept: [{ reason: "may_have_been_sent", count: 0 }, { reason: "<b>", count: 1 }], sends: "soon", cost: { max_total_usd: 1 }, extra: UPSTREAM }), {
        campaign_status: null,
        dry_run: false,
        people: 2,
        kept: [{ reason: "other", count: 1 }],
        sends: "when_started",
        cost: { per_message_usd: null, max_messages: null, max_total_usd: 1 },
    });
});

// ---------------------------------------------------------------------------
// D3: replies on X.

test("agent-reply: an X reply is queued, goes out within a minute, and says its price", async () => {
    const { client: agents, calls } = fakeAgents({
        "GET /conversations/conv-x/messages": [{ id: "in-1", direction: "inbound", body: "Interested" }],
        "POST /conversations/conv-x/messages": { id: "msg-1", status: "queued", queued: true, platform_sent: false, provider: "x", price_usd: 0.015, created_at: "2026-11-26T10:00:00Z", chat_id: UPSTREAM },
    });
    await withServer(agents, async (client) => {
        const tool = (await client.listTools()).tools.find((entry) => entry.name === "agent-reply");
        assert.doesNotMatch(tool.description, /Replies on X are not available/);
        assert.match(tool.description, /On X the reply goes into the account's sending queue/);
        const result = await call(client, "agent-reply", { conversation_id: "conv-x", message: "Thanks, Thursday works", price_usd: 0.015, person_said_yes: true });
        assert.equal(result.isError, undefined, text(result));
        assert.equal(calls.find((entry) => entry.method === "POST").body.confirmed_price_usd, 0.015);
        assert.match(say(result), /^Queued\. It goes out from the person's X account within about a minute, for \$0\.015, charged when it goes out\./);
        assert.equal(data(result).queued, true);
        assert.equal(data(result).price_usd, 0.015);
        assert.equal(calls.filter((entry) => entry.method === "POST").length, 1);
        assert.doesNotMatch(text(result), /SupplierCo/);
    });
});

test("agent-reply: the X refusals in plain words", async () => {
    const cases = [
        [new AgentsError("x_sending_unavailable", `${UPSTREAM} (x_sending_unavailable)`, 409), /Messages on X cannot be sent from Desearch right now/],
        [new AgentsError("validation_failed", `${UPSTREAM} (validation_failed)`, 422, { field: "recipient" }), /no address on this channel for this person/],
        [new AgentsError("x_auto_reply_unavailable", `${UPSTREAM} (x_auto_reply_unavailable)`, 409), /does not answer on X by itself/],
        [new AgentsError("reconnect_required", `${UPSTREAM} (reconnect_required)`, 409), /needs to be connected again/],
    ];
    for (const [error, said] of cases) {
        const { client: agents } = fakeAgents({
            "GET /conversations/conv-x/messages": [{ id: "in-1", direction: "inbound" }],
            "POST /conversations/conv-x/messages": error,
        });
        await withServer(agents, async (client) => {
            const result = await call(client, "agent-reply", { conversation_id: "conv-x", message: "Hi", person_said_yes: true });
            assert.equal(result.isError, true);
            assert.match(text(result), said);
            assert.doesNotMatch(text(result), /SupplierCo/);
        });
    }
});

test("agent-reply: an X reply without the price the person heard, or at another price, is not sent", async () => {
    for (const [error, said] of [
        [new AgentsError("validation_failed", `${UPSTREAM} (validation_failed)`, 422, { field: "confirmed_price_usd", price_usd: 0.02 }), /A reply on X costs \$0\.02\. Tell the person, and after their yes call again with price_usd 0\.02\./],
        [new AgentsError("price_changed", `${UPSTREAM} (price_changed)`, 409, { price_usd: 0.03 }), /now costs \$0\.03, not the price given/],
    ]) {
        const { client: agents } = fakeAgents({
            "GET /conversations/conv-x/messages": [{ id: "in-1", direction: "inbound" }],
            "POST /conversations/conv-x/messages": error,
        });
        await withServer(agents, async (client) => {
            const result = await call(client, "agent-reply", { conversation_id: "conv-x", message: "Hi", person_said_yes: true });
            assert.equal(result.isError, true);
            assert.match(text(result), said);
            assert.doesNotMatch(text(result), /SupplierCo/);
        });
    }
});

test("agent-replies: an X answer carries the reply price, the others are free", async () => {
    const { client: agents } = fakeAgents({
        "GET /conversations": [
            { id: "conv-x", platform: "x", contact: { name: "Lee" }, last_message: { body: "Interested", direction: "inbound" }, last_message_at: "2026-11-26T09:00:00Z" },
            { id: "conv-l", platform: "linkedin", contact: { name: "Ana" }, last_message: { body: "Hi", direction: "inbound" }, last_message_at: "2026-11-26T08:00:00Z" },
        ],
        "GET /campaigns/setup": { prices: { per_message_usd: { x: 0.02, linkedin: 0 } } },
    });
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-replies", { campaign_id: "camp-1" });
        assert.deepEqual(data(result).replies.map((reply) => reply.reply_price_usd), [0.02, 0]);
        assert.match(say(result), /A reply on X costs \$0\.02 \(charged when it goes out, within about a minute\); replies on the other channels are free\./);
    });
});

// ---------------------------------------------------------------------------
// D4: a message to one contact, or a few, without a campaign.

const MAYA = "aaaaaaaa-aaaa-4aaa-8aaa-000000000001";
const OMAR = "aaaaaaaa-aaaa-4aaa-8aaa-000000000002";
const LEE = "aaaaaaaa-aaaa-4aaa-8aaa-000000000003";
const option = (overrides = {}) => ({ account_id: "li-1", channel: "linkedin", display_name: "Giga", handle: "giga", can_send: true, reason: null, price_usd: 0, conversation_id: null, ...overrides });
const OPTIONS = {
    [MAYA]: { contact_id: MAYA, name: "Maya Keller", note: UPSTREAM, options: [option(), option({ account_id: "x-1", channel: "x", display_name: "Giga on X", handle: "giga_x", price_usd: 0.015, last_error: UPSTREAM })] },
    [OMAR]: { contact_id: OMAR, name: "Omar", options: [option({ can_send: false, reason: "not_reachable" }), option({ account_id: "x-1", channel: "x", handle: "giga_x", price_usd: 0.015 })] },
    [LEE]: { contact_id: LEE, name: "Lee", options: [option(), option({ account_id: "x-1", channel: "x", handle: "giga_x", can_send: false, reason: "not_reachable", price_usd: 0.015 })] },
};
const optionsAnswers = Object.fromEntries(Object.entries(OPTIONS).map(([id, value]) => [`GET /contacts/${id}/message-options`, value]));

test("agent-message: without a yes nothing is sent; it shows who, from which account and the price", async () => {
    const { client: agents, calls } = fakeAgents(optionsAnswers);
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-message", { contact_id: MAYA, message: "Hi Maya, saw your post", channel: "x" });
        assert.equal(result.isError, undefined, text(result));
        assert.deepEqual(calls, [{ method: "GET", path: `/contacts/${MAYA}/message-options`, query: { workspace_id: "ws-1" } }]);
        assert.match(say(result), /^Nothing has been sent\. Show the person the exact message, who gets it and from which account, and the price: \$0\.015, charged only if it goes out\./);
        assert.match(say(result), /Call again with person_said_yes true and price_usd 0\.015/);
        assert.equal(data(result).account.account_id, "x-1");
        assert.equal(data(result).sent, false);
        assert.doesNotMatch(text(result), /SupplierCo/);
    });
});

test("agent-message: a yes without the price, or with another price, sends nothing", async () => {
    const { client: agents, calls } = fakeAgents(optionsAnswers);
    await withServer(agents, async (client) => {
        const noPrice = await call(client, "agent-message", { contact_id: MAYA, message: "Hi Maya", channel: "x", person_said_yes: true });
        assert.equal(noPrice.isError, true);
        const otherPrice = await call(client, "agent-message", { contact_id: MAYA, message: "Hi Maya", channel: "x", person_said_yes: true, price_usd: 0.01 });
        assert.equal(otherPrice.isError, true);
        assert.match(text(otherPrice), /The price is now \$0\.015, not the \$0\.01 the person saw/);
        assert.equal(calls.some((entry) => entry.method === "POST"), false);
    });
});

test("agent-message: sends one message after the yes, with the price seen, and links the Inbox", async () => {
    const { client: agents, calls } = fakeAgents({
        ...optionsAnswers,
        [`POST /contacts/${MAYA}/messages`]: { contact_id: MAYA, conversation_id: "conv-9", status: "sent", platform_sent: true, price_usd: 0, message: { id: "m-1", body: UPSTREAM } },
    });
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-message", { contact_id: MAYA, message: "Hi Maya, saw your post", person_said_yes: true, price_usd: 0 });
        assert.equal(result.isError, undefined, text(result));
        const post = calls.find((entry) => entry.method === "POST");
        assert.deepEqual(post.body, { workspace_id: "ws-1", account_id: "li-1", body: "Hi Maya, saw your post", confirmed_price_usd: 0 });
        assert.match(post.idempotencyKey, /^message-[0-9a-f-]{36}$/);
        assert.match(say(result), /^Sent from LinkedIn \(Giga\)\. The conversation is in the Desearch Inbox/);
        assert.match(say(result), /\[Open it in the Inbox\]\(https:\/\/console\.desearch\.ai\/inbox\/conv-9\)/);
        assert.equal(data(result).conversation_id, "conv-9");
        assert.doesNotMatch(text(result), /SupplierCo/);
    });
});

test("agent-message: several people get the same message from the account that reaches most; the others are named", async () => {
    const { client: agents, calls } = fakeAgents({
        ...optionsAnswers,
        "POST /contacts/messages": {
            results: [
                { contact_id: MAYA, status: "queued", code: null, conversation_id: "conv-1" },
                { contact_id: OMAR, status: "failed", code: "send_failed", conversation_id: null, error: UPSTREAM },
            ],
            sent: 0,
            queued: 1,
            failed: 1,
            price_usd: 0.015,
        },
    });
    await withServer(agents, async (client) => {
        const preview = await call(client, "agent-message", { contact_ids: [MAYA, OMAR, LEE], message: "Hi {{first_name}}" });
        // X reaches Maya and Omar, LinkedIn reaches Maya and Lee: a tie goes to the first account seen.
        assert.equal(data(preview).account.account_id, "li-1");
        const onX = await call(client, "agent-message", { contact_ids: [MAYA, OMAR, LEE], message: "Hi {{first_name}}", channel: "x" });
        assert.equal(data(onX).total_usd, 0.03);
        assert.match(say(onX), /\$0\.015 a message, \$0\.03 in all/);
        assert.match(say(onX), /1 cannot be reached from this account and will not get it: Lee \(has no address for them on that channel\)/);
        const sent = await call(client, "agent-message", { contact_ids: [MAYA, OMAR, LEE], message: "Hi {{first_name}}", channel: "x", person_said_yes: true, price_usd: 0.03 });
        assert.equal(sent.isError, undefined, text(sent));
        const post = calls.find((entry) => entry.method === "POST");
        assert.equal(post.path, "/contacts/messages");
        assert.deepEqual(post.body, { workspace_id: "ws-1", account_id: "x-1", contact_ids: [MAYA, OMAR], body: "Hi {{first_name}}", confirmed_total_usd: 0.03 });
        assert.match(say(sent), /Sent 0, queued 1, not sent 1/);
        assert.match(data(sent).table_markdown, /\| 2 \| Omar \| not sent: It could not be delivered\. Try again in a few minutes\. \| — \|/);
        assert.doesNotMatch(text(sent), /SupplierCo/);
        // B8 I3: the same message to the same people, sent again on purpose, is a new request with its own key.
        await call(client, "agent-message", { contact_ids: [MAYA, OMAR, LEE], message: "Hi {{first_name}}", channel: "x", person_said_yes: true, price_usd: 0.03 });
        const keys = calls.filter((entry) => entry.method === "POST").map((entry) => entry.idempotencyKey);
        assert.equal(keys.length, 2);
        assert.match(keys[0], /^messages-[0-9a-f-]{36}$/);
        assert.notEqual(keys[0], keys[1]);
    });
});

test("agent-message: refusals before anything is asked of the service, and its refusals in plain words", async () => {
    const { client: agents, calls } = fakeAgents(optionsAnswers);
    await withServer(agents, async (client) => {
        const filled = await call(client, "agent-message", { contact_id: MAYA, message: "Hi {{first_name}}" });
        assert.match(text(filled), /A message to one person is sent as written/);
        const unknown = await call(client, "agent-message", { contact_ids: [MAYA, OMAR], message: "Hi {{company}}" });
        assert.match(text(unknown), /Only \{\{first_name\}\} and \{\{name\}\} are filled in/);
        const both = await call(client, "agent-message", { contact_id: MAYA, contact_ids: [OMAR], message: "Hi" });
        assert.equal(both.isError, true);
        assert.equal(calls.length, 0);
        const noEmail = await call(client, "agent-message", { contact_id: MAYA, message: "Hi", channel: "email" });
        assert.match(text(noEmail), /No connected Email account yet\. Call agent-channel-check with channel email/);
        const unreachable = await call(client, "agent-message", { contact_id: OMAR, message: "Hi", account_id: "li-1" });
        assert.match(text(unreachable), /This person cannot be reached from a connected account/);
    });
    const cases = [
        [new AgentsError("sender_cannot_send", `${UPSTREAM} (sender_cannot_send)`, 409, { reason: "account_needs_attention" }), /That account cannot send now: it needs to be connected again/],
        [new AgentsError("sender_cannot_send", `${UPSTREAM} (sender_cannot_send)`, 409, { reason: "account_paused" }), /That account cannot send now: it is paused for now and sends again by itself later/],
        [new AgentsError("not_reachable", `${UPSTREAM} (not_reachable)`, 422, { channel: "linkedin" }), /no address for this person on that channel/],
        [new AgentsError("price_changed", `${UPSTREAM} (price_changed)`, 409, { price_usd: 0.02 }), /The price changed since the person saw it/],
        [new AgentsError("invite_required", `${UPSTREAM} (invite_required)`, 409), /not a connection yet/],
        [new AgentsError("insufficient_balance", "Your Desearch balance is too low for this step (insufficient_balance). Top up at https://console.desearch.ai/billing and try again.", 402), /Top up at https:\/\/console\.desearch\.ai\/billing/],
    ];
    for (const [error, said] of cases) {
        const { client: refused } = fakeAgents({ ...optionsAnswers, [`POST /contacts/${MAYA}/messages`]: error });
        await withServer(refused, async (client) => {
            const result = await call(client, "agent-message", { contact_id: MAYA, message: "Hi Maya", person_said_yes: true, price_usd: 0 });
            assert.equal(result.isError, true);
            assert.match(text(result), said);
            assert.doesNotMatch(text(result), /SupplierCo/);
        });
    }
});

test("agent-message and agent-campaign-retry are listed as tools that reach other people", async () => {
    await withServer(fakeAgents().client, async (client) => {
        const tools = Object.fromEntries((await client.listTools()).tools.map((tool) => [tool.name, tool]));
        for (const name of ["agent-message", "agent-campaign-retry"]) {
            assert.equal(tools[name].annotations.destructiveHint, true, name);
            assert.equal(tools[name].annotations.readOnlyHint, false, name);
        }
    });
});

test("helpers: options and prices field by field", () => {
    assert.equal(messageOptionOf({ account_id: "a", channel: "fax" }), null);
    assert.deepEqual(messageOptionOf({ account_id: "a", channel: "email", can_send: "yes", reason: "Bad Words", price_usd: 0.01, extra: UPSTREAM }), {
        account_id: "a",
        channel: "email",
        display_name: null,
        handle: null,
        can_send: false,
        reason: null,
        price_usd: 0.01,
        conversation_id: null,
    });
    assert.equal(priceText(0.015), "$0.015");
    assert.equal(priceText(0.02), "$0.02");
    assert.equal(priceText(0), "free");
    assert.deepEqual(chooseSender([{ contact_id: "c", name: null, options: [] }], "nope"), {
        refusal: "That account is not one of the person's sending accounts. Call agent-channel-check to see them and to connect one.",
    });
});
