import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { AgentsError } from "../build/agents-client.js";
import { AGENT_TOOL_NAMES, registerAgentTools } from "../build/agents-tools.js";
import { AGENTS } from "../build/agents/index.js";
import { data } from "./result-data.mjs";

// The prices of 2 December 2026, decided by the product owner and already live on the agents service:
// email is free, a connected account has no daily fee, domains are paid once for one year and do not
// renew, and messages written by AI and suggested replies are turned off for now. The tools follow the
// service's `prices`: a feature is off while its price is null, so it comes back by itself.

const TOPUP = "https://console.desearch.ai/billing";
// Text the agents service may have picked up from elsewhere. It must never reach a tool result.
const UPSTREAM = "SupplierCo said: quota exceeded at supplier.example";

// The old product name and the suppliers behind the service, kept only as SHA-256 hashes (as in
// agent-pricing.test.mjs): this repository is public.
const NEVER_NAMED = new Set([
    "a03e9dfbe6bc128246e2d919e6cdea81a5363af71aa5b932cf744314be18dad8",
    "76f6778b543f574a4eb83f585e1700fe875971ff9a90ff9df77cf31fcc8d9b97",
    "4048eb734288938a86e089f71c9d66243629a1445893abf09a0fea093d6d5a76",
    "e902b0eb3267cade15b99a3a80bd78d89fbb0d46475b5d7b33c92c77c19f87dc",
    "eb16a6345ddede719273c6a51d0cb0a3898baa8c62634bddadb8290b847aa758",
    "7f871cbf905f6e0cd598b11609f33f609e60a61892ac6b37e80cf1de282ee367",
    "5d72436256ada53828b51895a94bb8489e9f1ac4fe937a8024ef1594e7045ff6",
    "2f9cb7cda5222087ae8774bc7a30bd0ac7de094e8aa354059072eece2217bbf8",
    "2bed2032ed3d8300b7714ff77101e6c43637597977337c699191dd844c86a72d",
    "89d01c9ba73cb5c4fbd849c699875ddbb1fd302cadaf1cee4552e92e73676835",
    "7d3194f79e645c42e4396dda38be04766810ec6a00d00aced3ffc2a0a1f1a9ef",
]);
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
function namesSomeoneElse(text) {
    const words = text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    return [...words, ...words.slice(1).map((word, index) => `${words[index]} ${word}`)].some((term) => NEVER_NAMED.has(sha256(term)));
}

// What readiness `prices` answers since 2 Dec 2026.
const PRICES_1202 = {
    currency: "usd",
    message_usd: { x: 0.02, email: 0, linkedin: 0, telegram: 0, whatsapp: 0, instagram: 0 },
    ai_written_message_usd: null,
    suggested_reply_usd: null,
    x_read_usd: 0.01,
    account_day_usd: null,
    mailbox_day_usd: null,
    mailbox_month_usd: 4.6,
    lead_prices_usd: { x: 0.04, linkedin: 0.05, youtube: 0.05, tiktok: 0.05, company: 0.09 },
};
const READINESS_1202 = { prices: PRICES_1202 };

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
            get: async (path, query) => (calls.push({ method: "GET", path, query }), answer("GET", path)),
            post: async (path, body, idempotencyKey) => (calls.push({ method: "POST", path, body, idempotencyKey }), answer("POST", path)),
            patch: async (path, body, idempotencyKey) => (calls.push({ method: "PATCH", path, body, idempotencyKey }), answer("PATCH", path)),
            put: async (path, body, idempotencyKey) => (calls.push({ method: "PUT", path, body, idempotencyKey }), answer("PUT", path)),
            delete: async (path, query) => (calls.push({ method: "DELETE", path, query }), answer("DELETE", path)),
            page: async (path, query) => {
                calls.push({ method: "PAGE", path, query });
                const value = answer("PAGE", path);
                return Array.isArray(value) ? { items: value, total: value.length } : { items: [], total: 0 };
            },
        },
    };
}

/** The agent tools on their own, called as the server calls them. */
function agentTools(agents) {
    const handlers = {};
    const descriptions = {};
    registerAgentTools(
        (name, _title, description, _schema, handler) => {
            handlers[name] = handler;
            descriptions[name] = description;
        },
        agents,
        { topupUrl: TOPUP }
    );
    return { handlers, descriptions };
}

const text = (result) => result.content.map((part) => part.text).join("\n");

// ---------------------------------------------------------------------------
// What is off, in agent-status.

test("agent-status: what_you_pay follows the new prices and off_for_now lists what is turned off", async () => {
    const agents = fakeAgents({ "GET /onboarding/readiness": READINESS_1202 });
    const status = await agentTools(agents.client).handlers["agent-status"]({});
    assert.equal(status.isError, undefined, text(status));
    const state = data(status);
    const paid = state.what_you_pay.join("\n");
    assert.match(paid, /^Email, LinkedIn, Telegram, WhatsApp, Instagram: no charge per message, and connecting an account and sending from it cost nothing\.$/m);
    assert.doesNotMatch(paid, /daily fee|a day while it stays connected|covers it/);
    assert.doesNotMatch(paid, /AI writing|Suggested replies/);
    assert.doesNotMatch(paid, /renewal|then each year/);
    assert.match(paid, /a domain is paid once, for one year, at the price the domain search shows, and does not renew; each mailbox costs \$4\.60 a month, paid each month until it is cancelled or the domain's year ends\./);
    assert.equal(state.off_for_now.length, 2);
    assert.match(state.off_for_now[0], /^Messages written by AI: turned off for now\./);
    assert.match(state.off_for_now[1], /^Suggested replies and automatic answers: turned off for now\. Never offer them/);
    assert.equal(namesSomeoneElse(JSON.stringify(state)), false);

    // While the service still has prices for them, nothing is said to be off.
    const on = fakeAgents({ "GET /onboarding/readiness": { prices: { ...PRICES_1202, ai_written_message_usd: 0.01, suggested_reply_usd: 0.01 } } });
    assert.equal("off_for_now" in data(await agentTools(on.client).handlers["agent-status"]({})), false);
    // Prices that cannot be read turn nothing off.
    assert.equal("off_for_now" in data(await agentTools(fakeAgents().client).handlers["agent-status"]({})), false);
});

test("the Sales and Outreach playbooks never offer what off_for_now lists, and promise no day fee", () => {
    for (const id of ["sales", "outreach"]) {
        const playbook = AGENTS.find((agent) => agent.id === id).playbook;
        assert.match(playbook, /Never offer what off_for_now in the state lists/, id);
        assert.match(playbook, /a connect link too, if it has a day fee/, id);
        assert.doesNotMatch(playbook, /a connect link too: its day fee/, id);
    }
});

// ---------------------------------------------------------------------------
// Messages written by AI: turned off for now.

const LAUNCH = {
    ready: false,
    recipients: 12,
    steps: [{ order: 1, kind: "message", body: "{{opener}} We help restaurants answer bookings.", delay_hours: 0 }],
    pace: { daily_cap: 20, days_to_reach_everyone: 1, sending_days: ["mon"], window: { start: "09:00", end: "17:00" }, timezone: "Europe/Berlin" },
    cost: { per_message_usd: 0, max_total_usd: 0, ai_writing_per_message_usd: 0.01 },
    new_people: { lists: [{ id: "list-1", name: "Berlin restaurants" }], per_day: 20, per_person_max_usd: 0, max_per_day_usd: 0, opener: { written_by: "desearch_ai", price_usd: null } },
    blockers: [{ code: "ai_writing_off", message: "Messages written by AI are turned off for now. Write the text of every message, with no {{opener}} for people found later, then start again." }],
    approval_token: "tok-1",
};

test("ai_writing_off: the draft and the preview say plainly what to change, and promise no AI-written first line", async () => {
    const agents = fakeAgents({
        "GET /connected-accounts": { accounts: [{ id: "li-1", channel: "linkedin", can_send: true }] },
        "POST /campaigns/linkedin": { id: "camp-1", status: "draft" },
        "POST /campaigns/camp-1/preview": { launch: LAUNCH },
    });
    const { handlers, descriptions } = agentTools(agents.client);
    const draft = await handlers["agent-draft-campaign"]({
        channel: "linkedin",
        name: "Restaurants",
        list_id: "list-1",
        message: "{{opener}} We help restaurants answer bookings.",
        openers: [{ contact_id: "11111111-1111-4111-8111-111111111111", text: "Saw your new terrace in Mitte." }],
        timezone: "Europe/Berlin",
        daily_limit: 20,
        from: "09:00",
        to: "17:00",
        weekends: false,
        max_recipients: 100,
        no_follow_ups: true,
        person_saw_messages: true,
        new_people_per_day: 20,
    });
    assert.equal(draft.isError, undefined, text(draft));
    const said = text(draft);
    assert.match(
        said,
        /The campaign cannot start: Messages written by AI are turned off for now\. Write the text of every message, with no \{\{opener\}\} for people found later, then start again\. Tell the person in plain words: Desearch's AI writes no message and no first line for now/
    );
    assert.match(said, /draft again with replaces set to this draft and person_said_yes true \(it is the draft you just made\): either without new_people_per_day .*, or, if the person wants the new people too, with one first message for everyone that has no \{\{opener\}\}\./);
    // No AI-written first line is promised, and no AI writing is priced.
    assert.doesNotMatch(said, /so Desearch's AI writes each one's/);
    assert.doesNotMatch(said, /for each message the AI writes/);
    assert.match(said, /Cost: no charge per message on this channel\./);
    assert.doesNotMatch(said, /daily fee covers/);

    const preview = await handlers["agent-launch"]({ campaign_id: "camp-1" });
    assert.match(text(preview), /The campaign cannot start: Messages written by AI are turned off for now\./);
    assert.match(text(preview), /draft again with agent-draft-campaign, replaces set to this campaign and person_said_yes true: either without new_people_per_day/);
    assert.doesNotMatch(text(preview), /so Desearch's AI writes each one's/);

    // The descriptions say it is off while its price is null, and never to offer it then.
    assert.match(descriptions["agent-draft-campaign"], /when agent-status prices\.ai_written_message_usd is null, those are turned off for now, so never offer them/);
    assert.match(descriptions["agent-launch"], /A blocker ai_writing_off means messages written by AI are turned off for now/);
});

test("ai_writing_off: a launch or a retry the service refuses says why in plain words, with no service text", async () => {
    const off = new AgentsError("ai_writing_off", `${UPSTREAM} (ai_writing_off)`, 409);
    const agents = fakeAgents({
        "POST /campaigns/camp-1/run": off,
        "GET /campaigns/camp-1/retry": { campaign_status: "running", people: 2, kept: [], sends: "now", cost: { per_message_usd: 0, max_messages: 2, max_total_usd: 0 } },
        "POST /campaigns/camp-1/retry": off,
    });
    const { handlers } = agentTools(agents.client);
    const launch = await handlers["agent-launch"]({ campaign_id: "camp-1", approval_token: "tok-1", person_said_yes: true });
    assert.equal(launch.isError, true);
    assert.match(text(launch), /^Launch: not started; nothing was sent\. .*Messages written by AI are turned off for now\. Write the text of every message, with no \{\{opener\}\} for people found later, then start again\. Tell the person in plain words/);
    const retry = await handlers["agent-campaign-retry"]({ campaign_id: "camp-1", person_said_yes: true, max_total_usd: 0 });
    assert.equal(retry.isError, true);
    assert.match(text(retry), /^Retry: nothing was sent\. Some of these people were found by the lead agent after the campaign started and have no first line, .*Messages written by AI are turned off for now\./);
    for (const result of [launch, retry]) assert.equal(text(result).includes(UPSTREAM), false);
});

test("ai_writing_off: a retry check never offers an AI-written first line while the price is null", async () => {
    const check = { campaign_status: "running", people: 1, kept: [], sends: "now", cost: { per_message_usd: 0.01, max_messages: 1, first_lines: 1, per_first_line_usd: 0, max_total_usd: 0.01 } };
    const agents = fakeAgents({ "GET /campaigns/camp-1/retry": check, "GET /onboarding/readiness": READINESS_1202 });
    const result = await agentTools(agents.client).handlers["agent-campaign-retry"]({ campaign_id: "camp-1" });
    assert.equal(result.isError, undefined, text(result));
    assert.match(text(result), /1 of them has no first line: the lead agent found them after the campaign started, and only Desearch's AI could write it\. Messages written by AI are turned off for now\./);
    assert.doesNotMatch(text(result), /That includes the first line Desearch's AI writes/);
    assert.equal(data(result).ai_writing_off, true);
    assert.equal(agents.calls.some((entry) => entry.method === "POST"), false);
});

// ---------------------------------------------------------------------------
// Suggested replies: turned off for now.

const NOT_AVAILABLE = new AgentsError("not_available", `${UPSTREAM} (not_available)`, 409, { field: "mode" });
const SUGGESTIONS_OFF_SAID = "Suggested replies are turned off for now. Read the answers in the inbox and reply yourself.";

test("reply suggestions not_available: agent-reply-suggest and agent-reply-mode refuse in plain words", async () => {
    const agents = fakeAgents({
        "POST /inbox-automation/suggest": NOT_AVAILABLE,
        "GET /connected-accounts": { accounts: [{ id: "li-1", channel: "linkedin", handle: "Anna", can_send: true }] },
        "GET /inbox-automation/policies": [],
        "POST /inbox-automation/policies": NOT_AVAILABLE,
    });
    const { handlers } = agentTools(agents.client);
    const suggest = await handlers["agent-reply-suggest"]({ conversation_id: "conv-1", person_said_yes: true });
    assert.equal(suggest.isError, true);
    assert.equal(text(suggest).split(". Tell")[0], `Suggest a reply: nothing was written or charged. ${SUGGESTIONS_OFF_SAID.slice(0, -1)}`);
    assert.match(text(suggest), /do not offer suggested replies/);

    const mode = await handlers["agent-reply-mode"]({ account_id: "li-1", mode: "suggest" });
    assert.equal(mode.isError, true);
    assert.match(text(mode), /^Reply mode: not changed\. Suggested replies are turned off for now\. Read the answers in the inbox and reply yourself\. Tell the person that; do not offer suggest or auto_reply for now\./);
    for (const result of [suggest, mode]) assert.equal(text(result).includes(UPSTREAM), false);
});

test("suggested replies off: agent-replies and the reply mode table say so and offer none", async () => {
    const agents = fakeAgents({
        "GET /onboarding/readiness": READINESS_1202,
        "GET /conversations": [
            { id: "conv-1", platform: "linkedin", connected_account_id: "li-1", contact: { name: "Anna" }, last_message: { direction: "inbound", body: "Tell me more", created_at: "2026-12-02T09:00:00Z" } },
        ],
        "GET /inbox-automation/candidates": [],
        "GET /inbox-automation/policies": [],
        "GET /connected-accounts": { accounts: [{ id: "li-1", channel: "linkedin", handle: "Anna", can_send: true }] },
    });
    const { handlers, descriptions } = agentTools(agents.client);
    const replies = await handlers["agent-replies"]({ limit: 10, campaign_id: "camp-1" });
    assert.equal(replies.isError, undefined, text(replies));
    assert.deepEqual(data(replies).replies.map((reply) => reply.suggestion_missing_reason), ["reply_suggestions_off"]);
    assert.match(data(replies).table_markdown, /\| — \(suggested replies are turned off for now\) \|/);
    assert.match(text(replies), /Suggested replies are turned off for now\. Read the answers in the inbox and reply yourself\. Say that in one line; do not offer a suggested reply/);
    assert.doesNotMatch(text(replies), /agent-reply-suggest, at the suggested-reply price|turn suggest on/);
    assert.deepEqual(agents.calls.find((entry) => entry.path === "/onboarding/readiness").query, { workspace_id: "ws-1", view: "summary" });

    const modes = await handlers["agent-reply-mode"]({});
    assert.equal(modes.isError, undefined, text(modes));
    assert.match(text(modes), /Suggested replies are turned off for now\. .*do not offer suggest or auto_reply: only off can be set for now\./);
    assert.doesNotMatch(text(modes), /offer to change a mode/);
    assert.equal(data(modes).suggested_replies_off, true);

    // Every reply tool's description says what to do while the price is null.
    for (const name of ["agent-replies", "agent-reply-suggest", "agent-reply-mode", "agent-reply-instructions"]) {
        assert.match(descriptions[name], /prices\.suggested_reply_usd is null, suggested (and automatic )?replies are turned off for now/, name);
    }
});

test("no tool text promises a daily fee, a renewal, or the old email price", () => {
    const { descriptions } = agentTools(fakeAgents().client);
    assert.deepEqual(Object.keys(descriptions).sort(), [...AGENT_TOOL_NAMES].sort());
    assert.equal(AGENT_TOOL_NAMES.includes("agent-domain-renewal"), false);
    const all = Object.values(descriptions).join("\n");
    assert.doesNotMatch(all, /daily fee covers|has a daily fee \(|a cent a message|\$0\.01 a message|\$1\.63/);
    assert.doesNotMatch(all, /renewal|renews each|yearly/i);
    assert.equal(namesSomeoneElse(all), false);
});
