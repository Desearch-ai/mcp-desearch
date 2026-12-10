import assert from "node:assert/strict";
import test from "node:test";
import { registerAgentTools, routeChoices, mustHavesProblem } from "../build/agents-tools.js";
import { findSignals, signalKinds, namesPlace } from "../build/agent-signals.js";
import { SEARCH_PRICES } from "../build/search-prices.js";
import { costLine } from "../build/server.js";
import { AGENTS } from "../build/agents/index.js";
import { data, allParts } from "./result-data.mjs";

// What round 6 of the 12-agent end-to-end test on dev (2026-12-02) found in the MCP: items 49-54 of
// "Round 6 findings". Each test is the failure it saw, then the fix.

const TOPUP = "https://console.desearch.ai/billing";
const PRICES = { linkedin: 0.05, x: 0.04, company: 0.09, youtube: 0.05, tiktok: 0.05 };
const RESTAURANTS = { name: "TableNest", description: "Restaurant booking software with no per-cover fees." };
const READINESS = {
    billing: { sending_allowed: true, blocked_reason: null },
    lead_prices_usd: PRICES,
    counts: { contacts: 0, draft_campaigns: 0 },
    company: RESTAURANTS,
    workspace: { description: "Who buys: owners of independent restaurants in Texas" },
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
    registerAgentTools(
        (name, _title, description, _schema, handler) => {
            handlers[name] = handler;
            descriptions[name] = description;
        },
        agents,
        { topupUrl: TOPUP, contactsPageUrl: "https://console-dev.desearch.ai/contacts" }
    );
    return { handlers, descriptions };
}

// ---------------------------------------------------------------- 49 and 50: "How should I find them?"

test("50: the choices come in a fixed order: Companies first and recommended for a restaurant buyer, no X lead agent", () => {
    const brief = { who_buys: "Owners of independent restaurants in Texas", what_we_sell: "Restaurant booking software" };
    const crowd = routeChoices("competitor-crowd", ["x", "linkedin"], brief, PRICES);
    const lines = crowd.split("\n");
    assert.equal(lines[0], "**How should I find them?**");
    assert.match(lines[1], /^1\. \*\*A lead agent on Companies \(recommended: businesses like these show it on their own website\):\*\* finds companies of a kind, .*; \$0\.09 a person, at most \$0\.45 for a run of 5\.$/);
    assert.match(lines[2], /^2\. \*\*A lead agent on LinkedIn:\*\*/);
    assert.match(lines[3], /^3\. \*\*The competitor's crowd on X:\*\* .*\(up to \$0\.0228 for 6 searches\)\.$/);
    assert.equal(crowd.includes("A lead agent on X"), false);
    assert.equal(crowd.split("(recommended").length, 2, "one recommended choice");
    // social-listening: Companies first, then the post searches.
    const social = routeChoices("social-listening", ["x"], brief, PRICES).split("\n");
    assert.match(social[1], /^1\. \*\*A lead agent on Companies \(recommended/);
    assert.match(social[2], /^2\. \*\*People asking for it right now:\*\*/);
    // Another buyer keeps the template's order: X first for software founders.
    const founders = routeChoices("competitor-crowd", ["x", "linkedin"], { who_buys: "Founders of B2B software companies" }, PRICES).split("\n");
    assert.match(founders[1], /^1\. \*\*A lead agent on X \(recommended\):\*\*/);
    // Candidates, creators and investors are not the buyer: no Companies first for them.
    assert.match(routeChoices("recruiting", ["linkedin"], brief, PRICES).split("\n")[1], /^1\. \*\*A lead agent on LinkedIn \(recommended\)/);
    assert.match(routeChoices("b2b-sales", ["linkedin", "company"], brief, PRICES).split("\n")[1], /^1\. \*\*A lead agent on Companies \(recommended/);
    // No such question for backlinks, buying signals or outreach.
    assert.equal(routeChoices("backlinks", [], brief, PRICES), null);
});

test("50: agent-start gives the way to find people as its own part, before the playbook, built from the saved brief", async () => {
    const agents = fakeAgents({ "GET /onboarding/readiness": READINESS, "GET /agent-templates": [] });
    const started = await agentTools(agents.client).handlers["agent-start"]({ agent: "competitor-crowd" });
    // Show first (12-02): the brief's buyers are local restaurants, so Desearch looks on Companies and asks only the place.
    assert.match(started.content[0].text, /^## Find first \(a new ask to find people\)\n/);
    assert.match(started.content[0].text, /Ask only what is missing, in one question: with no city, state or area in the ask, "Which city or state should I look in\?"/);
    assert.match(started.content[0].text, /never ask how to find them: Desearch looks on Companies \(/);
    assert.match(started.content[0].text, /agent-lead-propose with run "once", source "company", template_id "competitor-crowd"/);
    assert.equal(started.content.some((part) => part.text.includes("**How should I find them?**")), false);
    assert.match(started.content[1].text, /^Follow this playbook for the Competitor's crowd agent\. A new ask to find people follows "Find first" \(above\)/);
    // Replies waiting are still said first; the choices come next.
    const waiting = fakeAgents({
        "GET /onboarding/readiness": READINESS,
        "GET /agent-templates": [],
        "GET /inbox": { conversations: [{ id: "c-1", platform: "email", read_status: "unread", contact: { name: "Sam" }, last_message: { direction: "inbound", body: "Hi", created_at: "2026-12-01T10:00:00Z" } }] },
    });
    const withReplies = await agentTools(waiting.client).handlers["agent-start"]({ agent: "competitor-crowd" });
    assert.match(withReplies.content[0].text, /^Say: "1 person answered you and is waiting for a reply\.[^"]*" \(first in your answer\)$/);
    assert.match(withReplies.content[1].text, /^## Find first/);
    // The playbook says to follow it, and asks "How should I find them?" only when agent-start gives choices instead.
    const sales = AGENTS.find((agent) => agent.id === "sales").playbook;
    assert.match(sales, /A new ask to find people follows "Find first" \(agent-start\): never ask "How should I find them\?" then\./);
    assert.match(sales, /Only when agent-start gives its choices instead, ask it with them as given, in order, and wait for the pick/);
});

const PLAN = {
    name: "Texas restaurant groups",
    ideal_customer: "Owners of independent restaurant groups in Texas that take reservations.",
    criteria: ["Must-have: an independent restaurant group in Texas", "Exclude: national chains"],
    source: "linkedin",
    people_per_run: 5,
    repeat: "weekly",
    monthly_spend_limit_usd: 1,
    template_id: "b2b-sales",
};

test("49 (show first, 12-02): Desearch picks where to look; another source is refused unless the person named it", async () => {
    const agents = fakeAgents({ "GET /onboarding/readiness": READINESS });
    const { handlers, descriptions } = agentTools(agents.client);
    // The brief's buyers are local restaurants: Desearch looks on Companies, and LinkedIn is not proposed.
    const refused = await handlers["agent-lead-propose"](PLAN);
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, /^Lead agent: not proposed\. For this ask Desearch looks on Companies: propose again with source "company"\./);
    assert.doesNotMatch(refused.content[0].text, /How should I find them/);
    // agent-lead-create without a proposal_token is the same first step.
    const created = await handlers["agent-lead-create"]({ ...PLAN, person_said_yes: true });
    assert.equal(created.isError, true);
    assert.equal(agents.calls.some((call) => call.method === "POST"), false);
    // No place yet: only the place is asked.
    const noPlace = await handlers["agent-lead-propose"]({ ...PLAN, source: "company" });
    assert.equal(data(noPlace).needs, "place");
    // With Desearch's pick and the place, the one confirm; its token then creates the agent without asking again.
    const proposed = await handlers["agent-lead-propose"]({ ...PLAN, source: "company", filters: { places: ["Texas"] } });
    assert.match(proposed.content[0].text, /^Say: "I'll look for owners of independent restaurant groups in Texas that take reservations\. Finding 5 costs at most \$\d+\.\d\d\. Go\?"$/);
    assert.match(allParts(proposed), /\nNothing was created\. Say the Say: line word for word/);
    assert.ok(data(proposed).proposal_token);
    // A source the person picked themselves stays theirs.
    const theirs = await handlers["agent-lead-propose"]({ ...PLAN, person_picked_source: true, filters: { places: ["Texas"] } });
    assert.ok(data(theirs).proposal_token);
    assert.match(descriptions["agent-lead-propose"], /The first step of a new lead agent/);
});

// ---------------------------------------------------------------- 51: Codex's own must-haves, chat drafts, dropped offers

test("51: an investors proposal takes at most two must-haves, others at most three", async () => {
    assert.equal(mustHavesProblem(["Must-have: invests in the US", "Must-have: leads seed rounds", "Evidence: restaurant tech (preferred)"], "investors"), null);
    const three = ["Must-have: invests in the US", "Must-have: leads seed rounds", "Must-have: backed a restaurant tech company. Cite a public portfolio page."];
    assert.match(mustHavesProblem(three, "investors"), /^It has 3 must-haves: keep at most 2 \(what the person asked for first\) and make the others Evidence \(preferred\)/);
    assert.equal(mustHavesProblem(three, "b2b-sales"), null);
    assert.match(mustHavesProblem([...three, "Must-have: in Texas"], null), /keep at most 3/);
    const agents = fakeAgents({ "GET /onboarding/readiness": READINESS });
    const refused = await agentTools(agents.client).handlers["agent-lead-propose"]({ ...PLAN, template_id: "investors", criteria: three, person_picked_source: true });
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, /Lead agent: not proposed\. It has 3 must-haves/);
});

test("51: the playbook drafts every message in Desearch and never signs with a guessed name", () => {
    const sales = AGENTS.find((agent) => agent.id === "sales").playbook;
    assert.match(sales, /- Never write messages only in the chat: each is an agent-draft-campaign draft\. Sign off with the name the person gave, else as the brief's company; never guess one\./);
    assert.match(sales, /Sign off as in How to talk\./);
});

test("51: after a short run the reason and the offers are the first part, to say word for word", async () => {
    const agents = fakeAgents({
        "GET /agents/agent-1": {
            id: "agent-1",
            name: "US seed investors",
            status: "paused",
            discovery_platforms: ["linkedin"],
            last_run: { status: "completed", requested: 5, found: 1, profiles_checked: 21, stopped_because: "no_more_matches", charged_usd: 0.05, search_charge_usd: 0 },
        },
        "PAGE /contacts": { items: [], total: 1 },
    });
    const result = await agentTools(agents.client).handlers["agent-lead-agents"]({ agent_id: "agent-1" });
    assert.match(result.content[0].text, /^Say: "The last run found 1 of the 5 people asked for\. The search ran out of new people who match\.[^"]*"\nThen offer these as numbered choices, word for word and in this order, and ask which one/);
    assert.match(result.content[0].text, /\n1\. /);
    // Round 7 item 24: the tool calls are in the second part, for the assistant, never in the choices said.
    assert.match(result.content[1].text, /^The lead agent's current state\.\nHow to do the choice they pick \(for you; never say it\): 1: agent-lead-update/);
    assert.doesNotMatch(result.content[0].text, /agent-lead|agent-save|x-search/);
});

// ---------------------------------------------------------------- 52: recruiting keeps the ask's key requirement

test("52: recruiting makes the skill or industry the ask names a must-have; a greeting before {{opener}} is refused", async () => {
    const agents = fakeAgents({ "GET /onboarding/readiness": READINESS, "GET /agent-templates": [] });
    const started = await agentTools(agents.client).handlers["agent-start"]({ agent: "recruiting" });
    assert.match(allParts(started), /A skill, industry or field the ask names \("who knows restaurants", "with SaaS experience"\) is a Must-have, worded so a profile can show it/);

    const draft = async (message, opener) => {
        const draftAgents = fakeAgents({
            "PAGE /contact-groups": { items: [{ id: "list-1", name: "Dallas CSM candidates", test_list: false }], total: 1 },
            "GET /connected-accounts": { accounts: [] },
        });
        return allParts(
            await agentTools(draftAgents.client).handlers["agent-draft-campaign"]({ person_saw_messages: true,
                channel: "linkedin",
                name: "CSM",
                list_id: "list-1",
                message,
                openers: [{ contact_id: "6e0d040b-38f5-480d-86b0-2b885dcbd1b5", text: opener }],
                timezone: "America/Chicago",
                from: "09:00",
                to: "17:00",
                daily_limit: 2,
                weekends: false,
                no_follow_ups: true,
            })
        );
    };
    // Round 6: "Hi {{first_name}}, {{opener}}" read "Hi Samantha, Saw your customer success work…".
    assert.match(await draft("Hi {{first_name}}, {{opener}} I'm hiring a CSM in Dallas. Open to a chat?", "Saw your customer success work at Infor."), /^Draft campaign: nothing was drafted\. The first message puts a greeting before \{\{opener\}\}, so it reads "Hi Samantha, Saw your customer success work at Infor\.…" with a capital after the comma\. Start the message with \{\{opener\}\} and greet inside each opener/);
    // The greeting inside the opener, or an opener in small letters, is fine.
    assert.doesNotMatch(await draft("{{opener}} I'm hiring a CSM in Dallas. Open to a chat?", "Hi Samantha, saw your work at Infor."), /greeting before \{\{opener\}\}/);
    assert.doesNotMatch(await draft("Hi {{first_name}}, {{opener}} I'm hiring a CSM in Dallas.", "saw your work at Infor."), /greeting before \{\{opener\}\}/);
    assert.match(AGENTS.find((agent) => agent.id === "sales").playbook, /Greet by first name inside each opener \("Hi Sam, saw…"\): nothing before \{\{opener\}\}\./);
});

// ---------------------------------------------------------------- 53: openings said before they happen

// The two stories round 6 missed for FB Society, as the dev search returned them on 2026-12-02.
const HAYWIRE = {
    title: "Haywire Coming to Cedar Park in Winter 2027",
    url: "https://whatnow.com/austin/restaurants/haywire-coming-to-cedar-park-in-winter-2027/",
    snippet: "Haywire is expected to open at 805 E. New Hope Drive in Cedar Park in winter 2027, a representative for FB Society told What Now Austin. An exact opening date has not yet been set. Haywire opened its first restaurant in Plano.",
    date: "2026-11-05",
};
const TOKYO_RODEO = {
    title: "Tokyo Rodeo to open at Fields West in Frisco | Frisco | Community Impact",
    url: "https://communityimpact.com/frisco/dining/tokyo-rodeo-to-offer-japanese-inspired-menu-at-fields-west-in-frisco/",
    snippet: "FB Society is bringing a first-ever concept called Tokyo Rodeo to the development in Frisco, according to a Nov. 20 news release. The Fields West opening is planned to occur in phases starting in late 2027.",
    date: "2026-11-20",
};

test("53: \"coming to\" and \"to open\" are new locations; FB Society gets both stories, by its brand and by its full name", async () => {
    assert.deepEqual(signalKinds(HAYWIRE), ["expansion"]);
    assert.deepEqual(signalKinds(TOKYO_RODEO), ["expansion"]);
    // A heading that only says the place is open (hours) is still not an opening.
    assert.deepEqual(signalKinds({ title: "Haywire: Restaurant in Dallas, United States | Pearl", url: "https://joinpearl.co/restaurants/dallas/haywire", snippet: "It is open every day." }), []);
    const hit = (value) => ({ results: [{ title: value.title, url: value.url, snippet: value.snippet, date: value.date }] });
    const search = async (body) => (body.query.startsWith("Haywire") ? hit(HAYWIRE) : body.query.startsWith("FB Society") ? hit(TOKYO_RODEO) : { results: [] });
    const found = await findSignals(search, [{ account: "FB Society", name: "FB Society", domain: null, place: "Texas", brands: ["Haywire"] }], ["expansion"], "2026-11-02");
    assert.deepEqual(
        found.accounts[0].signals.map((signal) => signal.title),
        ["Tokyo Rodeo to open at Fields West in Frisco | Frisco | Community Impact", "Haywire Coming to Cedar Park in Winter 2027"]
    );
    assert.equal(found.counts.expansion, 1);
    assert.equal(found.accounts[0].place_not_shown, undefined);
    // Texas suburbs say Texas.
    assert.equal(namesPlace("Texas", { title: "A new spot in Cedar Park", snippet: "", url: "https://example.com/a" }), true);
    assert.equal(namesPlace("Texas", { title: "Tyler opens a bakery", snippet: "", url: "https://example.com/b" }), false);
});

// ---------------------------------------------------------------- 54: people-search price, the cost line, replies wording

test("54: the state has a people-search price, and its cost line says the hold exactly", () => {
    const people = SEARCH_PRICES.find((entry) => entry.tools.includes("people-search"));
    assert.equal(people.per_call_usd, 0.075);
    assert.equal(people.per_call, "$0.075 held for count 5 on LinkedIn ($0.125 on X, $0.05 on YouTube); you pay only for the people it finds");
    assert.match(people.price, /^per person it finds: \$0\.015 on LinkedIn and TikTok, \$0\.025 on X, \$0\.01 on YouTube/);
    // Round 6 printed "$0.07" for a $0.075 hold.
    assert.equal(costLine("people-search", 0.075), "Cost of this call: $0.075 held from the Desearch balance; the person pays only for what it delivers, and the rest comes back when it ends.");
    assert.equal(costLine("search-api", 0.003), "Cost of this call: $0.003 from the Desearch balance.");
    assert.equal(costLine("fetch", 0.0015), "Cost of this call: $0.0015 from the Desearch balance.");
    assert.match(AGENTS.find((agent) => agent.id === "backlinks").playbook, /count 5, the least: say its price from search_prices first, \$0\.075 held on LinkedIn/);
});

test("54: agent-replies says an answer has no suggested reply when its reply mode is off", async () => {
    const one = fakeAgents({
        "GET /conversations": [{ id: "conv-m", platform: "email", email_account_id: "mail-1", contact: { email: "sam@example.com" }, last_message: { direction: "inbound", body: "Sounds good.", created_at: "2026-11-30T19:00:00Z" } }],
        "GET /inbox-automation/candidates": [],
        "GET /inbox-automation/policies": [],
    });
    const result = await agentTools(one.client).handlers["agent-replies"]({ limit: 10, campaign_id: "camp-1" });
    assert.match(result.content[0].text, / It has no suggested reply because the account that got it has its reply mode off/);
    assert.doesNotMatch(result.content[0].text, /1 has a suggested reply/);
});

test("54: agent-save-list names who stayed on another list when the service says", async () => {
    const agents = fakeAgents({
        "POST /contacts/bulk": { list_id: "l-new", list: { id: "l-new", name: "Backlinks", created: true }, total: 1, created: 0, in_other_groups: [{ contact_id: "c-9", list_id: "l-old", name: "Rahul Gupta", email: "support@indibloghub.com" }], in_other_groups_count: 1 },
        "GET /contact-groups": [{ id: "l-old", name: "Editors" }],
    });
    const saved = await agentTools(agents.client).handlers["agent-save-list"]({ list_name: "Backlinks", contacts: [{ name: "Rahul Gupta", email: "support@indibloghub.com" }] });
    assert.deepEqual(data(saved).in_other_lists, [{ contact_id: "c-9", list_id: "l-old", name: "Rahul Gupta", email: "support@indibloghub.com", list_name: "Editors" }]);
});
