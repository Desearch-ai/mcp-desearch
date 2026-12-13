import assert from "node:assert/strict";
import test from "node:test";
import { registerAgentTools, routeChoices, namedSources, unaskedMustHaves, heldBackNote, campaignCostLine, launchTimeLines } from "../build/agents-tools.js";
import { AGENTS } from "../build/agents/index.js";
import { OUTREACH_PLAYBOOK } from "../build/agents/outreach.js";
import { SALES_PLAYBOOK } from "../build/agents/sales.js";
import { TYPE_RULES } from "../build/agents/templates.js";
import { readFileSync } from "node:fs";
import { data, allParts } from "./result-data.mjs";

// What round 7 of the 12-agent end-to-end test on dev (2026-12-02) found in the MCP: items 55-62 of
// "Round 7 findings". Each test is the failure it saw, then the fix.

const TOPUP = "https://console.desearch.ai/billing";
const PRICES = { linkedin: 0.05, x: 0.04, company: 0.09, youtube: 0.05, tiktok: 0.05 };
const READINESS = {
    billing: { sending_allowed: true, blocked_reason: null },
    lead_prices_usd: PRICES,
    counts: { contacts: 0, draft_campaigns: 0 },
    company: { name: "TableNest", description: "Restaurant booking software with no per-cover fees." },
    workspace: { description: "Who buys: owners of independent restaurants and small restaurant groups in Texas" },
};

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
            patch: async (path, body) => (calls.push({ method: "PATCH", path, body }), answer("PATCH", path)),
            delete: async (path, query) => (calls.push({ method: "DELETE", path, query }), answer("DELETE", path)),
            page: async (path, query) => {
                calls.push({ method: "PAGE", path, query });
                const value = answer("PAGE", path);
                return Array.isArray(value) ? { items: value, total: value.length } : value && value.items ? value : { items: [], total: 0 };
            },
        },
    };
}

function agentTools(agents) {
    const handlers = {};
    const descriptions = {};
    const schemas = {};
    registerAgentTools(
        (name, _title, description, schema, handler) => {
            handlers[name] = handler;
            descriptions[name] = description;
            schemas[name] = schema;
        },
        agents,
        { topupUrl: TOPUP, contactsPageUrl: "https://console-dev.desearch.ai/contacts" }
    );
    return { handlers, descriptions, schemas };
}

// ---------------------------------------------------------------- 55: only the must-haves the person asked for

const PLAN = {
    name: "Austin restaurants with no-show pain",
    ideal_customer: "Independent sit-down restaurants and small restaurant groups in Austin that take bookings.",
    source: "company",
    people_per_run: 5,
    repeat: "weekly",
    monthly_spend_limit_usd: 1,
    template_id: "social-listening",
    person_picked_source: true,
};

test("55: a must-have with a count or a firm's clients that the person never asked for is refused before the proposal", async () => {
    const brief = "Who buys: owners of independent restaurants and small restaurant groups in Texas";
    // Social, round 7: "with 1–3 locations" came from "small restaurant groups".
    const located = ["Must-have: an independent sit-down restaurant or local restaurant group with 1–3 locations in Austin", "Evidence: a reservation deposit"];
    assert.match(unaskedMustHaves(located, brief), /^The must-have "Must-have: an independent sit-down restaurant or local restaurant group with 1–3 locations in Austin" adds a count the person did not ask for \("1-3 locations"\)/);
    // The person's own words carry it, or it is only a preference.
    assert.equal(unaskedMustHaves(located, `${brief}\nGroups with 1 to 3 locations, please.`), null);
    assert.equal(unaskedMustHaves(["Evidence: 1–3 locations (preferred)", "Must-have: an independent restaurant in Austin"], brief), null);
    for (const counted of ["Must-have: at least 50 employees", "Must-have: 10+ years in sales", "Must-have: runs between 3 and 10 restaurants"]) {
        assert.ok(unaskedMustHaves([counted], brief), counted);
    }
    // No count: nothing to check ("more than one restaurant" is what a group is).
    assert.equal(unaskedMustHaves(["Must-have: a group running more than one restaurant in Texas"], brief), null);
    // Partnerships, round 7: "a client portfolio" turned down 30.
    const portfolio = ["Must-have: Services, case studies, or a client portfolio show work with independent full-service restaurants"];
    assert.match(unaskedMustHaves(portfolio, brief), /asks a site to show who its clients are \("case studies"\), which the person did not ask for and few sites show\. Make it "Evidence: … \(preferred\)"/);
    assert.equal(unaskedMustHaves(portfolio, "Consultants whose case studies show restaurants"), null);
    // An investor's portfolio is not a firm's clients.
    assert.equal(unaskedMustHaves(["Must-have: a public seed investment in its portfolio"], brief), null);

    // Through agent-lead-propose: refused, nothing proposed; the person's words let it through.
    const agents = fakeAgents({ "GET /onboarding/readiness": READINESS });
    const { handlers, schemas } = agentTools(agents.client);
    const refused = await handlers["agent-lead-propose"]({ ...PLAN, criteria: located });
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, /^Lead agent: not proposed\. The must-have .* adds a count the person did not ask for .* If the person did say it, pass their words in person_asked\./);
    // Show first (12-02): a one-off for local businesses needs the place (filters.places).
    const place = { filters: { places: ["Austin, Texas"] } };
    const asked = await handlers["agent-lead-propose"]({ ...PLAN, ...place, criteria: located, person_asked: "Restaurants or groups with 1 to 3 locations in Austin" });
    assert.equal(asked.isError, undefined);
    assert.equal(data(asked).created, false);
    // At create, the proposal's token stands for the check it passed.
    const created = await handlers["agent-lead-create"]({ ...PLAN, ...place, criteria: located, person_asked: "Restaurants or groups with 1 to 3 locations in Austin", proposal_token: data(asked).proposal_token, person_said_yes: true });
    assert.doesNotMatch(allParts(created), /adds a count the person did not ask for/);
    assert.match(schemas["agent-lead-propose"].person_asked.description, /^The person's own words in this conversation about who to find/);
    assert.match(schemas["agent-lead-create"].criteria.description, /Must-haves are only what the person asked for \(or the agent type's own\)/);
});

// ---------------------------------------------------------------- 56: a group is more than one restaurant

test("56: b2b says a group runs more than one restaurant; partnerships keeps a firm's clients as Evidence", () => {
    assert.ok(TYPE_RULES["b2b-sales"].some((rule) => rule.startsWith('Groups are "a group running more than one [restaurant]", never "group or [a wider kind]"')));
    assert.ok(TYPE_RULES.partnerships.some((rule) => /^Who a firm's clients are \(case studies, a client portfolio\) is Evidence \(preferred\)/.test(rule)));
});

// ---------------------------------------------------------------- 57: offers only from the brief

test("57: messages offer only what the brief or the person offers", async () => {
    assert.match(SALES_PLAYBOOK, /no hype\. Offer only what the brief or the person offers\./);
    assert.match(OUTREACH_PLAYBOOK, /no hype, no filler; offer only what the brief or the person offers\)/);
    assert.ok(SALES_PLAYBOOK.length < 17000, `${SALES_PLAYBOOK.length}`);
    const { descriptions } = agentTools(fakeAgents().client);
    assert.match(descriptions["agent-draft-campaign"], /offer or promise in them only what the brief or the person offers/);
});

// ---------------------------------------------------------------- 58: smaller answers

const LIVE = {
    ...READINESS,
    company: { name: "TableNest", description: "A booking app for independent restaurants: online table bookings, deposits for no-shows, and it works on any tablet." },
    workspace: {
        description:
            "Who buys: owners and general managers of independent sit-down restaurants and small restaurant groups in Texas\nWhy they care: no-shows and phone bookings cost them covers; per-cover booking platforms take a cut\nGoal: a 15-minute demo call\nTone: short, friendly, no buzzwords",
    },
    counts: { contacts: 379, draft_campaigns: 6, campaigns: 14 },
    connected_accounts: {
        accounts: ["linkedin", "x", "telegram", "email", "email", "email", "email", "whatsapp"].map((channel, n) => ({
            id: `acct-${n}-0000-0000-0000-000000000000`,
            channel,
            handle: `sender-${n}@flintreachmail.xyz`,
            status: "connected",
            can_send: true,
        })),
    },
    running_campaigns: { campaigns: Array.from({ length: 5 }, (_, n) => ({ id: `camp-${n}-0000-0000-0000-000000000000`, name: `TableNest — email test only, round ${n + 1}`, channel: "email" })) },
};
const agentOf = (n) => ({
    id: `${String(n).padStart(8, "0")}-e716-4934-8e3b-542795778d9d`,
    name: `Austin independent restaurants with OpenTable, round ${n}`,
    status: n === 3 ? "idle" : "paused",
    next_run_at: "2026-12-09T09:00:00Z",
    discovery_platforms: ["company"],
    template_id: "competitor-crowd",
    description: "Independent sit-down restaurants in Austin that book through OpenTable. ".repeat(4),
    criteria: Array.from({ length: 6 }, (_, k) => `Must-have: a long, checkable criterion number ${k} about restaurants in Austin and their booking widget`),
    leads_per_run: 5,
    run_interval_minutes: 10080,
    monthly_spend_limit_usd: 1,
    last_run: { status: "completed", requested: 5, found: 1, profiles_checked: 124, stopped_because: "budget_used", cost_cap_usd: 0.45, charged_usd: 0.45, search_charge_usd: 0.36, rejections: [{ criterion: "The kind of company asked for", count: 73 }] },
});

test("58: agent-start stays under 25 KB for every agent type with a full account; its state has the newest five lead agents", async () => {
    const agents = fakeAgents({ "GET /onboarding/readiness": LIVE, "GET /agent-templates": [], "GET /usage": { total_usd: 17.79 } });
    agents.client.page = async (path) => (path === "/agents" ? { items: Array.from({ length: 10 }, (_, n) => agentOf(n)), total: 69 } : { items: [], total: 18 });
    const { handlers } = agentTools(agents.client);
    for (const { id } of AGENTS) {
        const started = await handlers["agent-start"]({ agent: id, ask: "Find restaurants in Austin that book through OpenTable" });
        const size = Buffer.byteLength(allParts(started), "utf8");
        assert.ok(size < 25_000, `agent-start ${id} is ${size} bytes`);
    }
    const state = data(await handlers["agent-start"]({ agent: "local-business" })).state;
    assert.equal(state.lead_agents.length, 5);
    assert.equal(state.lead_agents_total, 69);
    assert.equal(state.lead_agents_note, "The 5 newest of 69: agent-lead-agents lists the others, and those not paused.");
});

test("58: agent-lead-agents without an id is ten at a time in short, with every one not paused, under 8 KB for 69 agents", async () => {
    const every = Array.from({ length: 69 }, (_, n) => agentOf(n));
    const agents = fakeAgents({ "PAGE /contacts": { items: [], total: 3 } });
    agents.client.page = async (path, query) => (path === "/agents" ? { items: every.slice(0, query.limit), total: 69 } : { items: [], total: 3 });
    const { handlers, descriptions } = agentTools(agents.client);
    const listed = await handlers["agent-lead-agents"]({});
    assert.ok(Buffer.byteLength(allParts(listed), "utf8") < 8_000, `${Buffer.byteLength(allParts(listed), "utf8")}`);
    const out = data(listed);
    assert.equal(out.lead_agents.length, 10);
    assert.equal(out.total_lead_agents, 69);
    assert.equal(out.next_offset, 10);
    assert.deepEqual(out.not_paused.map((agent) => agent.name), ["Austin independent restaurants with OpenTable, round 3"]);
    assert.equal(out.lead_agents[0].last_run, "found 1 of 5, $0.45, budget used");
    assert.match(allParts(listed), /^The person's lead agents, newest first: 1-10 of 69\. The next ones: offset 10; one by name: name\./);
    const last = data(await handlers["agent-lead-agents"]({ offset: 60 }));
    assert.equal(last.lead_agents.length, 9);
    assert.equal(last.next_offset, undefined);
    assert.match(descriptions["agent-lead-agents"], /Without agent_id: 10 at a time, newest first, in short/);
    // A single agent in full still says to check at most three times a turn.
    const running = fakeAgents({ "GET /agents/agent-1": { ...agentOf(1), id: "agent-1", status: "running" }, "PAGE /contacts": { items: [], total: 0 } });
    assert.match(allParts(await agentTools(running.client).handlers["agent-lead-agents"]({ agent_id: "agent-1" })), /^Still finding people\. Check again in a minute \(at most 3 checks a turn\)/);
});

// ---------------------------------------------------------------- 59: the source the person named comes first

test("59: a source the ask names comes first, marked as asked, and nothing else is recommended", async () => {
    assert.deepEqual(namedSources("Find TikTok creators who review restaurants in Austin"), ["tiktok"]);
    assert.deepEqual(namedSources("YouTubers or people on LinkedIn"), ["youtube", "linkedin"]);
    assert.deepEqual(namedSources("people complaining on Twitter"), ["x"]);
    assert.deepEqual(namedSources("Find restaurants in Austin"), []);
    const creators = routeChoices("creators", ["youtube", "tiktok"], null, PRICES, "Find TikTok creators who review restaurants in Austin").split("\n");
    assert.match(creators[1], /^1\. \*\*A lead agent on TikTok \(you asked for it\):\*\*/);
    assert.match(creators[2], /^2\. \*\*A lead agent on YouTube:\*\*/);
    assert.doesNotMatch(creators.join("\n"), /recommended/);
    // Without a named source, as before.
    assert.match(routeChoices("creators", ["youtube", "tiktok"], null, PRICES).split("\n")[1], /^1\. \*\*A lead agent on YouTube \(recommended\)/);
    // A local buyer's X agent comes back only when the person asks for X.
    const local = { who_buys: "Owners of independent restaurants" };
    assert.doesNotMatch(routeChoices("social-listening", ["x"], local, PRICES), /A lead agent on X/);
    assert.match(routeChoices("social-listening", ["x"], local, PRICES, "people tweeting about no-shows").split("\n")[1], /^1\. \*\*A lead agent on X \(you asked for it\)/);
    // Through agent-start (show first, 12-02): the named source is Desearch's pick, and no choices are offered.
    const agents = fakeAgents({ "GET /onboarding/readiness": READINESS, "GET /agent-templates": [] });
    const started = await agentTools(agents.client).handlers["agent-start"]({ agent: "creators", ask: "TikTok creators who review restaurants in Austin" });
    assert.match(started.content[0].text, /^## Find first \(a new ask to find people\)\n/);
    assert.match(started.content[0].text, /Desearch looks on TikTok \(/);
    assert.match(started.content[0].text, /agent-lead-propose with run "once", source "tiktok", template_id "creators"/);
    assert.equal(allParts(started).includes("**How should I find them?**"), false);
});

// ---------------------------------------------------------------- 60: buying-signals has its choices

test("60: buying-signals gives its own choices, and a named leader at a known company goes to company-enrich", async () => {
    const choices = routeChoices("buying-signals", ["company", "linkedin"], null, PRICES).split("\n");
    assert.equal(choices[0], "**How should I find them?**");
    assert.match(choices[1], /^1\. \*\*Your saved companies:\*\* agent-signals checks each for a round, hiring, a new leader or an opening; \$0\.003 a check, and its free dry run says how many checks and the most first\.$/);
    assert.match(choices[2], /^2\. \*\*A lead agent on Companies:\*\* finds companies of this kind with their leader and email, then they are checked for news; \$0\.09 a person, at most \$0\.45 for a run of 5\.$/);
    assert.match(choices[3], /^3\. \*\*News in your place:\*\* a few web searches for openings, rounds or new leaders there; you pick which companies to keep \(up to \$0\.036 for 6 searches\)\.$/);
    const agents = fakeAgents({ "GET /onboarding/readiness": READINESS, "GET /agent-templates": [] });
    const started = await agentTools(agents.client).handlers["agent-start"]({ agent: "buying-signals" });
    assert.match(started.content[0].text, /\*\*How should I find them\?\*\*\n1\. \*\*Your saved companies/);
    assert.ok(TYPE_RULES["buying-signals"].some((rule) => /A named leader at a known company: company-enrich with its website first \(\$0\.05\), never one people-search for people at two companies\./.test(rule)));
    // The people-search tool says so too.
    assert.match(readFileSync(new URL("../build/server.js", import.meta.url), "utf8"), /One kind of person per search: never two named people at two companies in one description \(a named leader at a known company: company-enrich with its website\)\. /);
});

// ---------------------------------------------------------------- 61: who a draft leaves out, named

const LAUNCH = {
    ready: true,
    approval_token: "tok-1",
    recipients: 1,
    steps: [{ order: 1, kind: "email", subject: "Hi", body: "{{opener}} Hello", delay_hours: 0 }],
    pace: { daily_cap: 5, timezone: "America/Chicago", window: { start: "09:00", end: "17:00" }, sending_days: [true, true, true, true, true, false, false] },
    cost: { per_message_usd: 0.01, max_total_usd: 0.03 },
};
const HELD = {
    by_campaigns: [
        { campaign_id: "camp-old", name: "TableNest booking-fees link: IndiBlogHub (email)", status: "draft", people: 1, written_to: 0 },
        { campaign_id: "camp-run", name: "TableNest — Houston", status: "running", people: 1, written_to: 1 },
    ],
    already_contacted: 0,
};
const DRAFT = {
    channel: "email",
    name: "Booking fees pitch",
    list_id: "list-1",
    subject: "Your booking fees piece",
    message: "{{opener}} We wrote the fee math up for restaurants.",
    timezone: "America/Chicago",
    no_follow_ups: true,
    openers: [
        { contact_id: "11111111-1111-4111-8111-111111111111", text: "Hi Joe, read your OpenTable piece." },
        { contact_id: "22222222-2222-4222-8222-222222222222", text: "Hi Rahul, saw your fee math." },
    ],
};

test("61: a draft that leaves out people another draft or campaign holds names them; without that data it says why", async () => {
    assert.equal(
        heldBackNote(HELD),
        'Not everyone on the list is in this campaign: a person is in one campaign at a time. 1 person is in your draft "TableNest booking-fees link: IndiBlogHub (email)" (not sent yet); 1 person is in your campaign "TableNest — Houston" (1 already written to). Tell the person this, naming those drafts and campaigns (campaign_id in held_back). To write to the people in a draft here, they come out of that draft first, only after the person\'s yes. People in a campaign that is sending stay with it.'
    );
    assert.equal(heldBackNote({ by_campaigns: [], already_contacted: 2 }), "Not everyone on the list is in this campaign: a person is in one campaign at a time. 2 already have a conversation with you. Tell the person this, naming them (campaign_id in held_back).");
    assert.equal(heldBackNote(null), null);

    const draftWith = (launch, created = {}) =>
        fakeAgents({
            "GET /connected-accounts": { accounts: [{ id: "mail-1", channel: "email", handle: "hello@tablenest.com", display_name: "TableNest", status: "connected", can_send: true }] },
            "GET /onboarding/readiness": READINESS,
            "POST /campaigns/email": { id: "camp-1", status: "draft", openers_saved: 1, skipped_openers: [{ contact_id: "22222222-2222-4222-8222-222222222222", reason: "not_in_audience" }], ...created },
            "POST /campaigns/camp-1/preview": { launch },
        });
    const named = draftWith({ ...LAUNCH, held_back: HELD });
    const result = await agentTools(named.client).handlers["agent-draft-campaign"]({ ...DRAFT, person_saw_messages: true });
    assert.equal(result.isError, undefined, allParts(result));
    assert.match(allParts(result), /Not everyone on the list is in this campaign: a person is in one campaign at a time\. 1 person is in your draft "TableNest booking-fees link: IndiBlogHub \(email\)" \(not sent yet\)/);
    // The service said who holds whom, so an opener it did not use is for someone not on the list.
    assert.match(allParts(result), /1 opener was for people who are not in this campaign, so it was not used \(skipped_openers\)\. They are not on this list, or beyond the number it takes\.\n/);
    assert.deepEqual(data(result).held_back, HELD);
    // Without the service's data: the possible cause, to check before saying it.
    const unnamed = draftWith(LAUNCH);
    const plain = allParts(await agentTools(unnamed.client).handlers["agent-draft-campaign"]({ ...DRAFT, person_saw_messages: true }));
    assert.match(plain, /1 opener was for people who are not in this campaign, so it was not used \(skipped_openers\)\. A person is in one campaign at a time, so another draft or campaign may hold them: check those contact_ids against the list \(agent-contacts\) or the drafts \(agent-campaigns\) before telling the person why\./);
    // The preview names them too.
    const preview = fakeAgents({ "POST /campaigns/camp-1/preview": { launch: { ...LAUNCH, held_back: HELD } } });
    assert.match(allParts(await agentTools(preview.client).handlers["agent-launch"]({ campaign_id: "camp-1" })), /\nNot everyone on the list is in this campaign/);
});

test("A61 (engine round 7): the create answer names each person held back and who holds them; their openers say so", async () => {
    const JOE = "11111111-1111-4111-8111-111111111111";
    const RAHUL = "22222222-2222-4222-8222-222222222222";
    const heldBack = {
        left_out: 2,
        by_campaigns: [{ campaign_id: "draft-9", name: "TableNest booking-fees link: IndiBlogHub (email)", status: "draft", people: 1, written_to: 0 }],
        already_contacted: 1,
        people: [
            { contact_id: JOE, name: "Joe Guszkowski", campaign_id: "draft-9", campaign_name: "TableNest booking-fees link: IndiBlogHub (email)", campaign_status: "draft", written_to: false, conversation: false },
            { contact_id: RAHUL, name: "Rahul Gupta", campaign_id: null, campaign_name: null, campaign_status: null, written_to: false, conversation: true },
        ],
    };
    const note = heldBackNote(heldBack);
    assert.equal(
        note,
        "2 people on the list are not in this campaign: a person is in one campaign at a time. Joe Guszkowski is in your draft \"TableNest booking-fees link: IndiBlogHub (email)\" (not sent yet); Rahul Gupta already has a conversation with you. Tell the person this, naming the people and those drafts and campaigns (campaign_id in held_back). To write to the people in a draft here, they come out of that draft first, only after the person's yes."
    );
    // A campaign that wrote to them keeps them: no "come out of the draft".
    const sending = heldBackNote({ ...heldBack, people: [{ ...heldBack.people[0], campaign_status: "running", campaign_name: "TableNest — Houston", written_to: true }] });
    assert.match(sending, /Joe Guszkowski is in your campaign "TableNest — Houston" \(already written to\); 1 more is in other campaigns\./);
    assert.doesNotMatch(sending, /come out of that draft/);
    assert.match(sending, /People in a campaign that is sending stay with it\.$/);

    const agents = fakeAgents({
        "GET /connected-accounts": { accounts: [{ id: "mail-1", channel: "email", handle: "hello@tablenest.com", display_name: "TableNest", status: "connected", can_send: true }] },
        "GET /onboarding/readiness": READINESS,
        "POST /campaigns/email": {
            id: "camp-1",
            status: "draft",
            openers_saved: 0,
            held_back: heldBack,
            skipped_openers: [
                { contact_id: JOE, reason: "held_back", name: "Joe Guszkowski", held_by: { campaign_id: "draft-9", name: "TableNest booking-fees link: IndiBlogHub (email)", status: "draft", written_to: false }, conversation: false },
                { contact_id: RAHUL, reason: "held_back", name: "Rahul Gupta", held_by: null, conversation: true },
            ],
        },
        "POST /campaigns/camp-1/preview": { launch: LAUNCH },
    });
    const result = await agentTools(agents.client).handlers["agent-draft-campaign"]({ ...DRAFT, person_saw_messages: true });
    const said = allParts(result);
    assert.match(said, /2 people on the list are not in this campaign: a person is in one campaign at a time\. Joe Guszkowski is in your draft/);
    assert.match(said, /2 openers were for people another draft, campaign or conversation holds \(Joe Guszkowski, Rahul Gupta\), so not used \(skipped_openers names who holds each\)\./);
    assert.doesNotMatch(said, /most likely holds|may hold them/);
    const out = data(result);
    assert.equal(out.held_back.people[0].name, "Joe Guszkowski");
    assert.equal(out.held_back.left_out, 2);
    assert.deepEqual(out.skipped_openers.held[0].held_by, { campaign_id: "draft-9", name: "TableNest booking-fees link: IndiBlogHub (email)", status: "draft", written_to: false });
    assert.equal(out.skipped_openers.held[1].held_by, null);
    assert.equal(out.skipped_openers.count, 2);
});

test("61 (round 6 note): a draft nobody can get has no sending time and no $0.00 cost line", () => {
    const nobody = { recipients: 0, sending: { line: "The first messages go out today, in about 2 hours." }, cost: { per_message_usd: 0.01, max_total_usd: 0 } };
    assert.deepEqual(launchTimeLines(nobody), []);
    assert.equal(campaignCostLine(nobody), null);
    assert.deepEqual(launchTimeLines({ ...nobody, recipients: 3 }), ["The first messages go out today, in about 2 hours."]);
});

// ---------------------------------------------------------------- 62: the messages are shown before the draft

test("62: nothing is drafted before the person saw the messages; the channel question is a line to say", async () => {
    const agents = fakeAgents();
    const { handlers, schemas } = agentTools(agents.client);
    const refused = await handlers["agent-draft-campaign"](DRAFT);
    assert.equal(refused.isError, true);
    assert.match(
        refused.content[0].text,
        /^Draft campaign: nothing was drafted\. Show the person the messages first, as the first person on the list would read them: the subject, the first message with their opener, and each reminder with its day\. Promise or offer only what the brief or the person offers\. Then draft again with person_saw_messages true\.$/
    );
    assert.equal(agents.calls.length, 0);
    assert.match(schemas["agent-draft-campaign"].person_saw_messages.description, /^True only when you showed the person these messages in this conversation/);
    assert.match(SALES_PLAYBOOK, /then draft them with agent-draft-campaign and person_saw_messages true \(nothing is sent\)/);

    const channel = fakeAgents({
        "GET /onboarding/readiness": READINESS,
        "GET /connected-accounts": { accounts: [{ id: "mail-1", channel: "email", handle: "hello@tablenest.com", status: "connected", can_send: true }] },
        "GET /contacts/facets": { total: 3, has_email: { yes: 3, no: 0 }, has_linkedin: { yes: 0 }, has_x: { yes: 0 }, sources: [] },
        "GET /contact-groups": [{ id: "list-1", name: "Editors" }],
    });
    const asked = await agentTools(channel.client).handlers["agent-channel-check"]({ list_id: "list-1" });
    assert.equal(asked.content[0].text, 'Say: "Which should I write from?"');
    assert.match(asked.content[1].text, /^Show these choices under it exactly as they are: only these.*Wait for the pick, even with one choice, before the account question/);
});

// ---------------------------------------------------------------- review of round 7

test("review: a create whose token does not match is checked as a proposal; a matching one is not checked again", async () => {
    const located = ["Must-have: an independent sit-down restaurant or local restaurant group with 1–3 locations in Austin"];
    const agents = fakeAgents({ "GET /onboarding/readiness": READINESS });
    const { handlers } = agentTools(agents.client);
    // A stale or made-up token: the plan is new, so its must-haves are checked, and no token comes back for it.
    const stale = await handlers["agent-lead-create"]({ ...PLAN, criteria: located, proposal_token: "made-up", person_said_yes: true });
    assert.equal(stale.isError, true);
    assert.match(stale.content[0].text, /adds a count the person did not ask for/);
    assert.equal(agents.calls.some((entry) => entry.method === "POST"), false);
    // Show first (12-02): a source Desearch did not pick (and the person did not name) is not proposed either.
    const unpicked = await handlers["agent-lead-create"]({ ...PLAN, source: "linkedin", filters: { places: ["Austin, Texas"] }, criteria: ["Must-have: an independent restaurant in Austin"], person_picked_source: undefined, proposal_token: "made-up", person_said_yes: true });
    assert.match(allParts(unpicked), /For this ask Desearch looks on Companies: propose again with source "company"/);
    // Desearch's own pick: the new plan comes back to say first; nothing is created.
    const picked = await handlers["agent-lead-create"]({ ...PLAN, filters: { places: ["Austin, Texas"] }, criteria: ["Must-have: an independent restaurant in Austin"], person_picked_source: undefined, proposal_token: "made-up", person_said_yes: true });
    assert.match(allParts(picked), /^Say: "I'll look for .*Go\?"\nNothing was created: the plan is not the one the person saw/);
    assert.equal(agents.calls.some((entry) => entry.method === "POST"), false);
});

test("review: an offset past the end is not 'no lead agents'; past the first 200 the page comes from the service; a name matches its words", async () => {
    const every = Array.from({ length: 250 }, (_, n) => agentOf(n));
    const agents = fakeAgents();
    agents.client.page = async (path, query) =>
        path === "/agents" ? { items: every.slice(query.offset ?? 0, (query.offset ?? 0) + query.limit), total: 250 } : { items: [], total: 0 };
    const { handlers } = agentTools(agents.client);
    const far = await handlers["agent-lead-agents"]({ offset: 210 });
    assert.equal(data(far).lead_agents.length, 10);
    assert.equal(data(far).total_lead_agents, 250);
    const past = await handlers["agent-lead-agents"]({ offset: 400 });
    assert.match(allParts(past), /^No more lead agents past 400: there are 250\. The first ones: agent-lead-agents without offset\./);
    assert.doesNotMatch(allParts(past), /No lead agent yet/);
    // Every word, in any order.
    const named = data(await handlers["agent-lead-agents"]({ name: "Austin restaurants round 7" }));
    assert.ok(named.lead_agents.some((agent) => /round 7$/.test(agent.name)));
});

test("review: a type without way B keeps C and D whole; a pointer to a way it lacks is the tool or nothing", async () => {
    const { onlyWays } = await import("../build/agents-tools.js");
    const crowd = onlyWays(SALES_PLAYBOOK, "ACDF");
    assert.equal(crowd.includes("\nB. "), false);
    assert.doesNotMatch(crowd, /as in B/);
    assert.match(crowd, /\nC\. Keep catching new ones: .*save the authors who fit with agent-save-list \(their post as "why"\)\./);
    assert.match(crowd, /\nD\. A competitor's crowd: .*Price them from search_prices, show them as a table \(Name · Handle · What they wrote · Link\), and save the ones the person picks with agent-save-list/);
    assert.doesNotMatch(crowd, /\(way G\)/);
    const b2b = onlyWays(SALES_PLAYBOOK, "AEF");
    assert.doesNotMatch(b2b, /\(way [BCDG]\)/);
    // A pointer to way C (the playbook has none since show first) becomes the monitor tools.
    assert.match(onlyWays(SALES_PLAYBOOK.replace("(way G)", "(way G), or a monitor (way C)"), "AEF"), /or a monitor \(monitor-estimate, then monitor-create after a yes\)/);
    // A type that keeps them keeps the pointers.
    assert.match(onlyWays(SALES_PLAYBOOK, "AEFG"), /\(way G\)/);
});

test("review: sources the ask names, in its order, without those it rules out; x-ray is not X", () => {
    assert.deepEqual(namedSources("Find TikTokers who review restaurants"), ["tiktok"]);
    assert.deepEqual(namedSources("YouTube creators, not TikTok"), ["youtube"]);
    assert.deepEqual(namedSources("clinics that focus on x-ray imaging"), []);
    assert.deepEqual(namedSources("X users and tweeters about no-shows"), ["x"]);
    assert.deepEqual(namedSources("Tik-Tok food creators, then LinkedIn"), ["tiktok", "linkedin"]);
    assert.deepEqual(namedSources("on LinkedIn, or YouTube"), ["linkedin", "youtube"]);
});

test("review: counts in words, 'or more' and 'k' are counts; reviews are not a firm's clients; long words are cut, not refused", async () => {
    const brief = "Who buys: restaurant groups";
    assert.equal(unaskedMustHaves(["Must-have: a group with 1–3 locations"], "small groups with one to three locations"), null);
    assert.ok(unaskedMustHaves(["Must-have: runs 2 or more locations"], brief));
    assert.ok(unaskedMustHaves(["Must-have: 10k+ employees"], brief));
    assert.equal(unaskedMustHaves(["Must-have: 10k+ employees"], "companies with 10,000 employees or more"), null);
    assert.ok(unaskedMustHaves(["Must-have: three or more locations"], brief));
    // "client list" and "clients include" need those words, not only "clients".
    assert.ok(unaskedMustHaves(["Must-have: its client list includes restaurants"], "consultants whose clients are restaurants"));
    assert.equal(unaskedMustHaves(["Must-have: its client list includes restaurants"], "consultants with a client list of restaurants"), null);
    assert.equal(unaskedMustHaves(["Must-have: reviews or testimonials mention phone-only booking"], brief), null);
    assert.match(unaskedMustHaves(["Must-have: testimonials from restaurant owners on its site"], brief), /asks a site to show testimonials/);
    const agents = fakeAgents({ "GET /onboarding/readiness": READINESS, "GET /agent-templates": [] });
    const { handlers } = agentTools(agents.client);
    const long = "Find TikTok creators who review restaurants in Austin. ".repeat(60);
    const { schemas } = agentTools(agents.client);
    assert.equal(schemas["agent-start"].ask.parse(long).length, 2000);
    assert.equal(schemas["agent-lead-propose"].person_asked.parse(long).length, Math.min(long.length, 4000));
    const started = await handlers["agent-start"]({ agent: "creators", ask: schemas["agent-start"].ask.parse(long) });
    assert.equal(started.isError, undefined);
});

test("round 7 check: only counts in the asked words carry a number; the catch-all kind is not loosened by name", async () => {
    // The dev brief numbers its buyers "1. … 2. … 3. … with 2-3 locations": "1–3 locations" is still a count nobody asked for.
    const brief = "1. Owners of independent restaurants in Austin. 2. Owners of new Austin restaurants. 3. Independent restaurant groups with 2-3 locations in Austin.";
    assert.ok(unaskedMustHaves(["Must-have: a local restaurant group with 1–3 locations in Austin"], brief));
    assert.equal(unaskedMustHaves(["Must-have: a local restaurant group with 2–3 locations in Austin"], brief), null);
    assert.equal(unaskedMustHaves(["Must-have: a group with 2-3 restaurants"], "groups of 2 or 3 restaurants"), null);
    const { describeLastRun } = await import("../build/agents-tools.js");
    const agent = { status: "paused", discovery_platforms: ["company"], description: "Austin restaurants on OpenTable", criteria: ["Must-have: books through OpenTable"] };
    const run = { status: "completed", requested: 5, found: 0, profiles_checked: 131, stopped_because: "no_more_matches", rejections: [{ criterion: "The kind of company asked for", count: 73, kind: "criterion" }] };
    const offer = describeLastRun(run, agent).offer;
    assert.equal(offer[0], "Loosen a must-have, or widen the kind of company.");
    assert.equal(offer.some((line) => /Loosen "The kind of company asked for"/.test(line)), false);
});
