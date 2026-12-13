import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AgentsError } from "../build/agents-client.js";
import { OPENERS_MAX, OPENER_MAX, checkOpeners, openingLine } from "../build/agents-tools.js";
import { createDesearchMcpServer } from "./helpers/standard-server.mjs";
import { data } from "./result-data.mjs";

// Each person's own first line: a draft sends `openers`, a message starts with
// {{opener}}, and the draft shows how every person's first message opens.

const UPSTREAM = "SupplierCo said: quota exceeded at supplier.example";
const PAGE = "https://console.desearch.ai/agents/campaigns/camp-1";

function fakeAgents(given = {}) {
    // The drafts here send from mail-1: an email account that can send.
    const answers = { "GET /connected-accounts": { accounts: [{ id: "mail-1", channel: "email", can_send: true }] }, ...given };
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
            patch: async (path, body) => (calls.push({ method: "PATCH", path, body }), answer("PATCH", path)),
            delete: async (path, query) => (calls.push({ method: "DELETE", path, query }), answer("DELETE", path)),
            page: async (path, query) => (calls.push({ method: "PAGE", path, query }), { items: [], total: 0 }),
        },
    };
}

async function withServer(agentsClient, fn) {
    const server = createDesearchMcpServer("dsr_test_key", {}, undefined, undefined, undefined, agentsClient);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "agent-openers", version: "0.0.1" });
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
/** What the tool says, without the data that follows it. */
// The words before the answer's data (its JSON, after the last blank line).
const say = (result) => {
    const all = text(result);
    const at = all.lastIndexOf("\n\n{");
    return at < 0 ? all : all.slice(0, at);
};

const LAUNCH = {
    ready: true,
    blockers: [],
    approval_token: "tok-abc",
    approval_expires_at: "2026-11-26T18:00:00Z",
    recipients: 3,
    steps: [{ order: 1, kind: "message", subject: "Quick idea", body: "{{opener}} We help sales teams ramp new reps faster.", delay_hours: 0 }],
    pace: { daily_cap: 20, days_to_reach_everyone: 1, sending_days: [true, true, true, true, true, false, false], window: { start: "09:00", end: "17:00" }, timezone: "Europe/Berlin" },
    estimated_cost_usd: 0,
    cost: { per_message_usd: 0, first_step_usd: 0, max_total_usd: 0 },
    warnings: [],
};


// Contact ids are the service's: UUIDs.
const MAYA = "0b6f2b7e-1c1a-4c55-9d8e-1a2b3c4d5e01";
const OMAR = "0b6f2b7e-1c1a-4c55-9d8e-1a2b3c4d5e02";
const LEE = "0b6f2b7e-1c1a-4c55-9d8e-1a2b3c4d5e03";
const GONE = "0b6f2b7e-1c1a-4c55-9d8e-1a2b3c4d5e77";

const SAMPLES = [
    {
        contact_id: MAYA,
        name: "Maya | Keller",
        email: "maya@acme-robotics.com",
        subject: "Quick idea",
        body: "Congrats on the Series A, Maya: twelve million is a big vote of confidence in what you are building at Acme.\n\nWe help sales teams ramp new reps faster.",
        opener: "Congrats on the Series A, Maya: twelve million is a big vote of confidence in what you are building at Acme.",
        template_errors: [],
    },
    { contact_id: OMAR, name: "Omar", body: "Saw you're hiring four SDRs. We help sales teams ramp new reps faster.", opener: "Saw you're hiring four SDRs.", template_errors: [] },
    {
        contact_id: LEE,
        handle: "lee",
        body: " We help sales teams ramp new reps faster.",
        opener: null,
        template_errors: [{ field: "body", missing_variables: ["opener"], unsupported_variables: [], unresolved_variables: [] }],
    },
];

const OPENERS = [
    { contact_id: MAYA, text: "  Congrats on the Series A, Maya:\n twelve million is a big vote of confidence in what you are building at Acme. " },
    { contact_id: OMAR, text: "Saw you're hiring four SDRs." },
];

const DRAFT = {
    channel: "email",
    name: "Signals: Series A and hiring",
    list_id: "list-9",
    subject: "Quick idea",
    message: "{{opener}} We help sales teams ramp new reps faster.",
    timezone: "Europe/Berlin",
    account_id: "mail-1",
};

test("openingLine: the first words of a message, cut at a word", () => {
    assert.equal(openingLine("Hi Maya,\n\n  thanks."), "Hi Maya, thanks.");
    const long = "Congrats on the Series A, Maya: twelve million is a big vote of confidence in what you are building.";
    const opened = openingLine(long);
    assert.equal(opened, "Congrats on the Series A, Maya: twelve million is a big vote of confidence in…");
    assert.ok(opened.length <= 81);
    // No space to cut at: cut at the length.
    assert.equal(openingLine("x".repeat(100)), `${"x".repeat(80)}…`);
    assert.equal(openingLine("a".repeat(80)), "a".repeat(80));
});

test("checkOpeners refuses what the service refuses, by its own rules, and sends what it would store", () => {
    assert.deepEqual([OPENER_MAX, OPENERS_MAX], [300, 500]);
    // One line, trimmed; the id in lower case, as the service keeps it.
    assert.deepEqual(checkOpeners([{ contact_id: ` ${MAYA.toUpperCase()} `, text: " Congrats\n on the\tround. " }]), { openers: [{ contact_id: MAYA, text: "Congrats on the round." }] });
    // Bidi and zero-width marks are dropped before anything is counted.
    assert.deepEqual(checkOpeners([{ contact_id: MAYA, text: "‮Welcome​ to the new role﻿." }]), { openers: [{ contact_id: MAYA, text: "Welcome to the new role." }] });
    // 300 characters after trimming is fine, 301 is not; an emoji is one character.
    assert.equal(checkOpeners([{ contact_id: MAYA, text: `  ${"a".repeat(300)}  ` }]).openers[0].text.length, 300);
    assert.equal(checkOpeners([{ contact_id: MAYA, text: `${"a".repeat(299)}🎉` }]).openers.length, 1);
    const refusals = [
        [{ contact_id: MAYA, text: "a".repeat(301) }, `the opener for ${MAYA} is 301 characters; an opener is at most 300.`],
        [{ contact_id: MAYA, text: "Hi {{first_name}}" }, `the opener for ${MAYA} has a { or }: an opener is plain text, sent as written, with no fill-ins.`],
        [{ contact_id: MAYA, text: "A lone } brace" }, `the opener for ${MAYA} has a { or }: an opener is plain text, sent as written, with no fill-ins.`],
        [{ contact_id: MAYA, text: "Loved <b>the</b> launch" }, `the opener for ${MAYA} has a < or >: an opener is plain text, with no HTML.`],
        [{ contact_id: MAYA, text: "Saw ACoAABcdEfGhIjKlMn joined you" }, `the opener for ${MAYA} has a LinkedIn member id in it: write it in words.`],
        [{ contact_id: MAYA, text: "Hi urn:li:member:123456" }, `the opener for ${MAYA} has a LinkedIn member id in it: write it in words.`],
        [{ contact_id: MAYA, text: " ​ " }, `the opener for ${MAYA} is empty.`],
        [{ contact_id: "c-1", text: "Hi." }, 'opener 1 has contact_id "c-1", which is not a saved contact\'s id: use the contact_id from agent-contacts or agent-leads.'],
    ];
    for (const [opener, error] of refusals) assert.deepEqual(checkOpeners([opener]), { error }, opener.text);
    // One per person, whatever the case of the id.
    assert.deepEqual(checkOpeners([{ contact_id: MAYA, text: "One." }, { contact_id: MAYA.toUpperCase(), text: "Two." }]), { error: `there are two openers for ${MAYA}: send one per person.` });
    assert.match(checkOpeners(Array.from({ length: 501 }, () => ({ contact_id: MAYA, text: "Hi." }))).error, /one draft takes at most 500/);
    assert.deepEqual(checkOpeners([]), { openers: [] });
});

test("agent-draft-campaign sends each person's opener and shows how every first message opens, then the approval line and the review link", async () => {
    const { client: agents, calls } = fakeAgents({
        // As the service answers: how many it stored, and the ones for people not in the campaign.
        "POST /campaigns/email": { id: "camp-1", status: "draft", openers_saved: 2, skipped_openers: [{ contact_id: GONE, reason: "not_in_audience" }], warnings: [UPSTREAM] },
        "POST /campaigns/camp-1/preview": { launch: LAUNCH, sample_messages: SAMPLES },
    });
    await withServer(agents, async (client) => {
        const draft = await call(client, "agent-draft-campaign", { person_saw_messages: true, no_follow_ups: true, ...DRAFT, openers: [...OPENERS, { contact_id: GONE, text: "Welcome to the new role." }] });
        assert.equal(draft.isError, undefined, text(draft));
        // A channel's own route: the general one does not take openers.
        const created = calls.find((entry) => entry.path === "/campaigns/email").body;
        assert.deepEqual(created.openers, [
            { contact_id: MAYA, text: "Congrats on the Series A, Maya: twelve million is a big vote of confidence in what you are building at Acme." },
            { contact_id: OMAR, text: "Saw you're hiring four SDRs." },
            { contact_id: GONE, text: "Welcome to the new role." },
        ]);
        assert.equal(calls.some((entry) => entry.path === "/campaigns"), false);
        assert.deepEqual(created.steps, [{ order: 1, body: "{{opener}} We help sales teams ramp new reps faster.", delay_hours: 0, subject: "Quick idea" }]);
        // Everyone's first line comes back in the preview.
        assert.deepEqual(calls.find((entry) => entry.path === "/campaigns/camp-1/preview").body, { workspace_id: "ws-1", sample_size: 5 });

        const out = data(draft);
        const table = [
            "| Contact | First message opens with |",
            "|---|---|",
            "| Maya / Keller | Congrats on the Series A, Maya: twelve million is a big vote of confidence in… |",
            "| Omar | Saw you're hiring four SDRs. We help sales teams ramp new reps faster. |",
            "| lee | Not ready: no opener yet |",
        ].join("\n");
        assert.equal(out.opens_with_table, table);
        assert.deepEqual(out.sample_messages[1], { contact_id: OMAR, name: "Omar", opens_with: "Saw you're hiring four SDRs. We help sales teams ramp new reps faster.", opener: "Saw you're hiring four SDRs.", ready: true, missing_opener: false });
        assert.deepEqual(out.sample_messages[2], { contact_id: LEE, name: "lee", opens_with: null, opener: null, ready: false, missing_opener: true });
        assert.deepEqual(out.skipped_openers, { count: 1, contact_ids: [GONE], held: [] });
        assert.equal(out.openers_sent, 3);
        assert.equal(out.openers_saved, 2);
        assert.equal(out.page, PAGE);
        assert.equal(out.approval_token, "tok-abc");

        const said = say(draft);
        assert.match(said, /^The campaign is a draft\. Nothing has been sent\./);
        assert.match(said, /1 opener was for people who are not in this campaign, so it was not used \(skipped_openers\)/);
        // The table, then the line, then the link: in that order, at the end.
        assert.ok(said.endsWith(`${table}\n\nNothing sends until you approve it.\n[Review the draft in Desearch](${PAGE})`), said);
        assert.equal(text(draft).includes(UPSTREAM), false);
        assert.equal(calls.some((entry) => entry.path.endsWith("/run")), false);
    });
});

test("people with no opener hold the launch: how many still need one, in plain words, in the draft and in its preview", async () => {
    const blocked = {
        launch: {
            ...LAUNCH,
            ready: false,
            approval_token: null,
            blockers: [{ code: "missing_opener", message: "2 people have no opener.", field: "openers", details: { count: 2, steps: [1], contact_ids: [LEE, GONE] } }],
        },
        sample_messages: SAMPLES.slice(2),
    };
    const { client: agents } = fakeAgents({
        "POST /campaigns/email": { id: "camp-1", status: "draft", openers_saved: 2, skipped_openers: [] },
        "POST /campaigns/camp-1/preview": blocked,
    });
    await withServer(agents, async (client) => {
        const draft = await call(client, "agent-draft-campaign", { person_saw_messages: true, no_follow_ups: true, ...DRAFT, openers: OPENERS });
        const out = data(draft);
        assert.equal(out.ready, false);
        assert.deepEqual(out.blockers, [{ code: "missing_opener", message: "2 people have no opener.", count: 2, contact_ids: [LEE, GONE] }]);
        const said = say(draft);
        assert.match(said, /2 people on the list have no opener yet, and the message starts with \{\{opener\}\}, so the campaign cannot start: nothing is ever sent with an empty first line\. Tell the person how many still need one/);
        assert.match(said, /their contact_ids are in the missing_opener blocker\), and draft again with replaces set to this draft and person_said_yes true \(it is the draft you just made\)\./);
        assert.match(said, /\| lee \| Not ready: no opener yet \|/);
        assert.equal(/openers? (was|were) for people/.test(said), false);
        assert.deepEqual(out.skipped_openers, { count: 0, contact_ids: [], held: [] });

        // Previewing it again says the same.
        const preview = await call(client, "agent-launch", { campaign_id: "camp-1" });
        assert.match(say(preview), /^Preview only\. Nothing has been sent\.[^\n]*\n2 people on the list have no opener yet/);
        assert.match(say(preview), /draft again with agent-draft-campaign, replaces set to this campaign and person_said_yes true\./);
        assert.deepEqual(data(preview).blockers[0].contact_ids, [LEE, GONE]);
    });
    // One person: said as one.
    const one = fakeAgents({
        "POST /campaigns/camp-2/preview": { launch: { ...blocked.launch, blockers: [{ code: "missing_opener", message: "x", details: { count: 1, contact_ids: [LEE] } }] } },
    });
    await withServer(one.client, async (client) => {
        assert.match(say(await call(client, "agent-launch", { campaign_id: "camp-2" })), /\n1 person on the list has no opener yet/);
    });
});

test("people who lack a fill-in the message uses hold the launch: which fill-in, how many, and what to do", async () => {
    // The service holds a start while someone in line lacks a detail the text uses ({{position}}):
    // before, the draft said ready and those people failed at their send.
    const blocked = {
        launch: {
            ...LAUNCH,
            ready: false,
            approval_token: null,
            blockers: [
                {
                    code: "missing_fill_in",
                    message: "2 people have no {{position}}, and the message uses it. Fill it in for them, take them off the list, or remove {{position}} from the message.",
                    field: "steps",
                    details: { count: 2, variables: ["position", "<b>"], by_variable: { position: 2 }, contact_ids: [LEE, GONE], people: [{ contact_id: LEE, missing: ["position"] }] },
                },
            ],
        },
        sample_messages: SAMPLES.slice(2),
    };
    const { client: agents } = fakeAgents({
        "POST /campaigns/email": { id: "camp-1", status: "draft", openers_saved: 2, skipped_openers: [] },
        "POST /campaigns/camp-1/preview": blocked,
    });
    await withServer(agents, async (client) => {
        const draft = await call(client, "agent-draft-campaign", { person_saw_messages: true, no_follow_ups: true, ...DRAFT, openers: OPENERS });
        const out = data(draft);
        assert.equal(out.ready, false);
        assert.deepEqual(out.blockers[0].fill_ins, ["position"]);
        assert.equal(out.blockers[0].count, 2);
        assert.deepEqual(out.blockers[0].contact_ids, [LEE, GONE]);
        const said = say(draft);
        assert.match(
            said,
            /2 people on the list have no \{\{position\}\}, and the message uses it, so the campaign cannot start: nothing is ever sent with a fill-in left empty\. Tell the person which fill-in and how many people\. Then either draft again without \{\{position\}\} \(draft again with replaces set to this draft and person_said_yes true \(it is the draft you just made\)\), or save those people again with it \(agent-save-list; their contact_ids are in the missing_fill_in blocker\) and preview again\./
        );
        const preview = await call(client, "agent-launch", { campaign_id: "camp-1" });
        assert.match(say(preview), /^Preview only\. Nothing has been sent\.[^\n]*\n2 people on the list have no \{\{position\}\}/);
        const tool = (await client.listTools()).tools.find((entry) => entry.name === "agent-draft-campaign");
        assert.match(tool.description, /A person who lacks a fill-in the message uses holds the launch too \(blocker missing_fill_in, with the fill-ins and the people\)/);
    });
    // One person, several fill-ins.
    const one = fakeAgents({
        "POST /campaigns/camp-2/preview": { launch: { ...blocked.launch, blockers: [{ code: "missing_fill_in", message: "x", details: { count: 1, variables: ["location", "position"], contact_ids: [LEE] } }] } },
    });
    await withServer(one.client, async (client) => {
        assert.match(say(await call(client, "agent-launch", { campaign_id: "camp-2" })), /\n1 person on the list lacks a fill-in the message uses \(\{\{location\}\}, \{\{position\}\}\), so the campaign cannot start/);
    });
});

test("openers and {{opener}} go together, and a bad opener is refused before anything is asked of the service", async () => {
    const { client: agents, calls } = fakeAgents();
    await withServer(agents, async (client) => {
        const cases = [
            [{ ...DRAFT }, /the message uses \{\{opener\}\}, but no openers were sent/],
            // The service reads {opener} as the same fill-in.
            [{ ...DRAFT, message: "{opener} We help." }, /the message uses \{\{opener\}\}, but no openers were sent/],
            [{ ...DRAFT, message: "Hi {{first_name}}, a quick idea.", openers: OPENERS }, /openers were sent, but no message uses \{\{opener\}\}\. Put \{\{opener\}\} at the start of the first message/],
            [{ ...DRAFT, openers: [{ contact_id: MAYA, text: "a".repeat(301) }] }, new RegExp(`the opener for ${MAYA} is 301 characters; an opener is at most 300`)],
            [{ ...DRAFT, openers: [{ contact_id: MAYA, text: "Congrats {{name}}" }] }, /has a \{ or \}: an opener is plain text/],
            [{ ...DRAFT, openers: [{ contact_id: MAYA, text: "Congrats <3" }] }, /has a < or >: an opener is plain text, with no HTML/],
            [{ ...DRAFT, openers: [{ contact_id: MAYA, text: "Hi member:abc123" }] }, /has a LinkedIn member id in it/],
            [{ ...DRAFT, openers: [OPENERS[1], OPENERS[1]] }, new RegExp(`two openers for ${OMAR}`)],
            [{ ...DRAFT, openers: [{ contact_id: MAYA, text: "  " }] }, new RegExp(`the opener for ${MAYA} is empty`)],
            [{ ...DRAFT, openers: [{ contact_id: "c-1", text: "Hi." }] }, /opener 1 has contact_id "c-1", which is not a saved contact's id/],
        ];
        for (const [args, said] of cases) {
            const refused = await call(client, "agent-draft-campaign", { person_saw_messages: true, ...args });
            assert.equal(refused.isError, true, JSON.stringify(args).slice(0, 100));
            assert.match(text(refused), said);
            assert.match(text(refused), /^Draft campaign: /);
        }
        // More than 500 openers is not one draft.
        const tooMany = await call(client, "agent-draft-campaign", { person_saw_messages: true, no_follow_ups: true, ...DRAFT, openers: Array.from({ length: 501 }, () => ({ contact_id: MAYA, text: "Hi." })) });
        assert.equal(tooMany.isError, true);
        assert.equal(calls.length, 0);
    });
});

test("if the service still refuses an opener, the person hears which one and why, never its own words", async () => {
    const refusal = (details) => new AgentsError("validation_failed", `${UPSTREAM} (validation_failed)`, 422, details);
    const cases = [
        [{ field: "openers[0].text", contact_id: MAYA, reason: "html", max_chars: 300 }, `Draft campaign: nothing was drafted. Desearch did not take the opener for ${MAYA}: it has a < or >; an opener is plain text. Fix it and draft again.`],
        [{ field: "openers[1].contact_id", contact_id: OMAR, reason: "duplicate" }, `Draft campaign: nothing was drafted. Desearch did not take the opener for ${OMAR}: that person has two openers. Fix it and draft again.`],
        [{ field: "openers[2].contact_id" }, "Draft campaign: nothing was drafted. Desearch did not take an opener: its contact_id is not a saved contact's id. Fix it and draft again."],
    ];
    for (const [details, said] of cases) {
        const { client: agents } = fakeAgents({ "POST /campaigns/email": refusal(details) });
        await withServer(agents, async (client) => {
            const refused = await call(client, "agent-draft-campaign", { person_saw_messages: true, no_follow_ups: true, ...DRAFT, openers: OPENERS });
            assert.equal(refused.isError, true);
            assert.equal(text(refused), said);
        });
    }
});

test("on LinkedIn a connection note with its opener must still fit in 180 characters", async () => {
    const { client: agents, calls } = fakeAgents({
        "GET /connected-accounts": { accounts: [{ id: "acc-1", channel: "linkedin", can_send: true }] },
        "POST /campaigns/linkedin": { id: "camp-1", status: "draft" },
        "POST /campaigns/camp-1/preview": { launch: LAUNCH, sample_messages: [] },
    });
    await withServer(agents, async (client) => {
        const base = { channel: "linkedin", name: "n", list_id: "list-9", timezone: "UTC", linkedin_action: "connection_request_with_note", message: "{{opener}} Open to connect?" };
        const long = await call(client, "agent-draft-campaign", { person_saw_messages: true, no_follow_ups: true, ...base, openers: [{ contact_id: MAYA, text: "Short." }, { contact_id: OMAR, text: "w".repeat(170) }] });
        assert.equal(long.isError, true);
        assert.match(text(long), new RegExp(`with the opener for ${OMAR} it is 187\\. Shorten that opener or the message`));
        assert.equal(calls.length, 0);

        // A "$" in an opener is text, never a replacement pattern.
        const fits = await call(client, "agent-draft-campaign", { person_saw_messages: true, no_follow_ups: true, ...base, openers: [{ contact_id: MAYA, text: "Congrats on the $12M round." }] });
        assert.equal(fits.isError, undefined, text(fits));
        // No sample came back: the approval line and the link still close the answer.
        assert.equal(data(fits).opens_with_table, null);
        assert.ok(say(fits).endsWith(`End with the two lines below, word for word.\n\nNothing sends until you approve it.\n[Review the draft in Desearch](${PAGE})`), say(fits));
    });
});

test("a draft without openers keeps its preview as before and still ends with the approval line and the link", async () => {
    const { client: agents, calls } = fakeAgents({
        "POST /campaigns/email": { id: "camp-1", status: "draft" },
        "POST /campaigns/camp-1/preview": { launch: LAUNCH, sample_messages: [{ contact_id: MAYA, name: "Ana", body: "Hi Ana, a quick idea for your clinic.", opener: null, template_errors: [] }] },
    });
    await withServer(agents, async (client) => {
        const draft = await call(client, "agent-draft-campaign", { person_saw_messages: true, no_follow_ups: true, ...DRAFT, message: "Hi {{first_name}}, a quick idea for your clinic." });
        assert.equal(draft.isError, undefined, text(draft));
        assert.equal("openers" in calls.find((entry) => entry.path === "/campaigns/email").body, false);
        assert.deepEqual(calls.find((entry) => entry.path === "/campaigns/camp-1/preview").body, { workspace_id: "ws-1" });
        assert.equal(data(draft).openers_sent, 0);
        assert.equal(data(draft).openers_saved, null);
        assert.deepEqual(data(draft).skipped_openers, { count: 0, contact_ids: [], held: [] });
        assert.match(say(draft), /\| Ana \| Hi Ana, a quick idea for your clinic\. \|\n\nNothing sends until you approve it\.\n\[Review the draft in Desearch\]/);
    });
});

test("the draft tool says what {{opener}} is and how to write one", async () => {
    await withServer(fakeAgents().client, async (client) => {
        const tool = (await client.listTools()).tools.find((entry) => entry.name === "agent-draft-campaign");
        assert.match(tool.description, /\{\{first_name\}\}, \{\{name\}\}, \{\{position\}\}, \{\{location\}\} and \{\{opener\}\}/);
        assert.match(tool.description, /plain text, at most 300 characters, with no \{ \} < > and no LinkedIn member id/);
        assert.match(tool.description, /at most 25 words, specific, no flattery, and put \{\{opener\}\} at the start of the first message/);
        assert.match(tool.description, /blocker missing_opener/);
        assert.ok(tool.inputSchema.properties.openers, "openers is an input");
    });
});
