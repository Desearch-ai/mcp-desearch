import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { registerAgentTools, AGENT_LEAD, describeLastRun } from "../build/agents-tools.js";
import { createDesearchMcpServer } from "./helpers/standard-server.mjs";
import { AGENTS } from "../build/agents/index.js";
import { data, allParts } from "./result-data.mjs";

// What round 5 of the 12-agent end-to-end test on dev (2026-12-02) found in the MCP: items 40-48 of
// "Round 5 findings". Each test is the failure it saw, then the fix.

const TOPUP = "https://console.desearch.ai/billing";

function fakeAgents(answers = {}) {
    const calls = [];
    const answer = (method, path) => {
        const key = `${method} ${path}`;
        const found = answers[key] ?? Object.entries(answers).find(([pattern]) => pattern.endsWith("*") && key.startsWith(pattern.slice(0, -1)))?.[1];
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
            delete: async (path, query) => (calls.push({ method: "DELETE", path, query }), answer("DELETE", path)),
            page: async (path, query) => {
                calls.push({ method: "PAGE", path, query });
                const value = answer("PAGE", path);
                return Array.isArray(value) ? { items: value, total: value.length } : value && value.items ? value : { items: [], total: 0 };
            },
        },
    };
}

function agentTools(agents, options = {}) {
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
        { topupUrl: TOPUP, contactsPageUrl: "https://console-dev.desearch.ai/contacts", ...options }
    );
    return { handlers, descriptions, schemas };
}

async function withServer(agentsClient, fn, desearchClient = {}) {
    const server = createDesearchMcpServer("dsr_test_key", desearchClient, undefined, undefined, undefined, agentsClient);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "round5", version: "0.0.1" });
    try {
        await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
        await fn(client);
    } finally {
        await client.close();
        await server.close();
    }
}

const READINESS = {
    billing: { sending_allowed: true, blocked_reason: null },
    lead_prices_usd: { linkedin: 0.05, x: 0.04, company: 0.09, youtube: 0.05, tiktok: 0.05 },
    counts: { contacts: 0, draft_campaigns: 0 },
};

// ---------------------------------------------------------------- 40: Codex routes a bare research ask to its own web search

test("40: the server's first sentence sends finding and signal asks to agent-start, within what Codex lists of it", async () => {
    // Codex lists a server by the first ~247 characters of its instructions; round 5 saw "Search the public web and X…".
    assert.ok(AGENT_LEAD.length <= 240, `${AGENT_LEAD.length}`);
    for (const words of ["find businesses in a city or people", "customers", "investors", "just raised money, opened or hired", "links to a page", "call agent-start first", "not your own web search"]) {
        assert.ok(AGENT_LEAD.includes(words), words);
    }
    await withServer(fakeAgents(), async (client) => {
        assert.ok(client.getInstructions().startsWith(`${AGENT_LEAD} Search the public web and X with Desearch.`));
    });
    // An API key alone (no agent tools): the search server as before.
    await withServer(null, async (client) => {
        assert.ok(client.getInstructions().startsWith("Search the public web and X with Desearch."));
        assert.doesNotMatch(client.getInstructions(), /agent-start/);
    });
});

// ---------------------------------------------------------------- 43: Codex never printed the line to say

test("43: an answer with a line to say is text only, the line first and alone; agent-start is text only and whole", async () => {
    const agents = fakeAgents({
        "GET /agents/agent-1": { id: "agent-1", name: "Owners", status: "active", discovery_platforms: ["company"], last_run: { status: "completed", requested: 5, found: 1, charged_usd: 0.45, search_charge_usd: 0.45 } },
        "PATCH /agents/agent-1": { id: "agent-1", name: "Owners", status: "paused", discovery_platforms: ["company"], last_run: { status: "completed", requested: 5, found: 1, charged_usd: 0.45, search_charge_usd: 0.45 } },
    });
    const { handlers } = agentTools(agents.client);
    const paused = await handlers["agent-lead-update"]({ agent_id: "agent-1", pause: true });
    // Codex calls tools from a script and sees what it prints: with a structured result it printed name and state only.
    assert.equal(paused.structuredContent, undefined);
    assert.equal(paused.content[0].text, 'Say: "Paused. No search was running. Its last run found 1 of 5 and cost $0.45."');
    assert.match(paused.content[1].text, /^It finds nobody new and spends nothing until it is resumed\.\n\n\{/);
    assert.equal(data(paused).state, "paused (finds nobody new until it is resumed)");

    // agent-start: 14,020 tokens with the playbook twice, cut in the middle by Codex. Now once, as text.
    const startAgents = fakeAgents({ "GET /onboarding/readiness": READINESS, "GET /agent-templates": [] });
    const started = await agentTools(startAgents.client).handlers["agent-start"]({ agent: "social-listening" });
    assert.equal(started.structuredContent, undefined);
    const whole = allParts(started);
    assert.equal(whole.split("# Desearch Sales agent").length, 2, "the playbook once");
    assert.ok(whole.length < 40_000, `${whole.length}`);
    // Round 6 (50): the way to find people comes first, before the playbook. Show first (12-02): Desearch's pick, "Find first".
    assert.match(started.content[0].text, /^## Find first \(a new ask to find people\)\n/);
    assert.match(started.content[1].text, /^Follow this playbook for the Social listening agent\./);
    assert.match(started.content.at(-1).text, /^## State\n\{"agent":"social-listening"/);
});

// ---------------------------------------------------------------- 41: extract had no size cap

test("41: extract and web-crawl return a long page 20,000 characters at a time, with where to continue", async () => {
    const { pagePart, FETCH_MAX_CHARS } = await import("../build/server.js");
    const html = `<html>${"<p>table booking</p>".repeat(35_000)}</html>`; // about 700 KB, like the nypost.com page
    const first = pagePart(html, undefined, "extract");
    assert.ok(first.length < FETCH_MAX_CHARS + 200, `${first.length}`);
    assert.match(first, /\[Truncated: [\d,]+ more characters of [\d,]+\. Call extract again with offset 20000 for the rest, or fetch with query for only the passages that matter\.\]$/);
    const second = pagePart(html, 20_000, "extract");
    assert.equal(second.slice(0, 50), html.slice(20_000, 20_050));
    // A short page is as it was; an object keeps its other fields.
    assert.equal(pagePart("Tide pools are rocky...", undefined, "extract"), "Tide pools are rocky...");
    assert.deepEqual(pagePart({ url: "u", content: "short" }, undefined, "web-crawl"), { url: "u", content: "short" });
    const shaped = pagePart({ url: "u", content: html }, undefined, "web-crawl");
    assert.equal(shaped.url, "u");
    assert.match(shaped.content, /Call web-crawl again with offset 20000/);

    await withServer(null, async (client) => {
        const result = await client.callTool({ name: "extract", arguments: { url: "https://nypost.com/x", format: "html" } });
        const body = JSON.parse(result.content[0].text);
        assert.ok(body.length < FETCH_MAX_CHARS + 200, `${body.length}`);
        const tools = (await client.listTools()).tools;
        const extract = tools.find((tool) => tool.name === "extract");
        assert.ok("offset" in extract.inputSchema.properties);
        assert.match(extract.description, /Cost: \$0\.0005 a page read \(\$0\.0015 with js, at most \$0\.0015 for a PDF\); each read is a paid call, the next part of a long one too, so count it in what you told the person a task costs\./);
        assert.match(tools.find((tool) => tool.name === "fetch").description, /at most \$0\.0015 for a PDF; each read is a paid call, the next part of a long one too, so count it in what you told the person a task costs/);
    }, { extract: async () => html });
});

// ---------------------------------------------------------------- 44: a contact moved out of an older list without a yes

test("44: agent-save-list leaves people on the person's other lists unless they said to move them, and says who stayed", async () => {
    const agents = fakeAgents({
        "POST /contacts/bulk": { list_id: "l-new", list: { id: "l-new", name: "Houston phone", created: true }, total: 4, created: 3, updated: 0, skipped: 1, in_other_groups: [{ contact_id: "c-9", list_id: "l-old" }], in_other_groups_count: 1 },
        "GET /contact-groups": [{ id: "l-old", name: "TableNest round 1" }],
    });
    const { handlers, descriptions } = agentTools(agents.client);
    const contacts = [{ name: "North China", email: "nc@example.com" }, { name: "A", email: "a@example.com" }];
    const saved = await handlers["agent-save-list"]({ list_name: "Houston phone", contacts, dry_run: false });
    const sent = agents.calls.find((call) => call.path === "/contacts/bulk").body;
    assert.equal(sent.keep_groups, true);
    assert.match(allParts(saved), /1 person was already on another of the person's lists \("TableNest round 1"\) and stayed there, not in this list \(in_other_lists\)\. Tell the person, and ask whether to move them here; only on a yes, save them again with person_said_yes true\./);
    assert.deepEqual(data(saved).in_other_lists, [{ contact_id: "c-9", list_id: "l-old", list_name: "TableNest round 1" }]);
    // A dry run says the same, in the future.
    await handlers["agent-save-list"]({ list_name: "Houston phone", contacts, dry_run: true });
    // After the person's yes: moved, as the service does by default.
    agents.calls.length = 0;
    const moved = await handlers["agent-save-list"]({ list_name: "Houston phone", contacts, dry_run: false, person_said_yes: true });
    assert.equal("keep_groups" in agents.calls.find((call) => call.path === "/contacts/bulk").body, false);
    assert.doesNotMatch(allParts(moved), /stayed there/);
    assert.match(descriptions["agent-save-list"], /stays there \(in_other_lists says who and where\) unless the person said yes to moving them/);
});

// ---------------------------------------------------------------- 45: a paid re-run after a failure, with no new yes

test("45: agent-lead-run quotes first and runs only with this run's token and a yes; a run after it needs a new one", async () => {
    let agent = { id: "agent-1", name: "Dallas owners", status: "active", discovery_platforms: ["company"], leads_per_run: 5, last_run_at: "2026-12-02T09:00:00Z", last_run: { id: "run-1", status: "failed" } };
    const agents = fakeAgents({
        "GET /agents/agent-1": () => agent,
        "GET /onboarding/readiness": READINESS,
        "POST /agents/agent-1/run": { id: "run-2" },
    });
    const { handlers, descriptions } = agentTools(agents.client);
    // Round 5: Codex sent person_said_yes true on its own after a failed run. Without this run's token, nothing starts.
    const quoted = await handlers["agent-lead-run"]({ agent_id: "agent-1", person_said_yes: true });
    assert.equal(quoted.isError, undefined);
    assert.equal(agents.calls.some((call) => call.path === "/agents/agent-1/run"), false);
    const quote = data(quoted);
    assert.equal(quote.started, false);
    assert.equal(quote.most_per_run_usd, 0.45);
    assert.match(allParts(quoted), /^Nothing was started\. Tell the person: "A run of "Dallas owners" finds up to 5 new people\. Up to \$0\.45 a run: you pay for the people found, or for the search itself when few match, never more than \$0\.45\." Then ask "Run it now\?"\. Only after a clear yes, call agent-lead-run again with this run_token and person_said_yes true\./);
    // The token without the yes: still nothing.
    await handlers["agent-lead-run"]({ agent_id: "agent-1", run_token: quote.run_token });
    assert.equal(agents.calls.some((call) => call.path === "/agents/agent-1/run"), false);
    // The token and the yes: it runs.
    const ran = await handlers["agent-lead-run"]({ agent_id: "agent-1", run_token: quote.run_token, person_said_yes: true });
    assert.equal(data(ran).finding_now, true);
    assert.equal(agents.calls.filter((call) => call.path === "/agents/agent-1/run").length, 1);
    // That run failed too: the old token is spent.
    agent = { ...agent, last_run_at: "2026-12-02T09:05:00Z", last_run: { id: "run-2", status: "failed" } };
    const again = await handlers["agent-lead-run"]({ agent_id: "agent-1", run_token: quote.run_token, person_said_yes: true });
    assert.equal(agents.calls.filter((call) => call.path === "/agents/agent-1/run").length, 1);
    assert.match(allParts(again), /That run_token is not this run's \(a token is good for one run; any run, even one that failed, needs a new yes\)\./);
    assert.notEqual(data(again).run_token, quote.run_token);
    assert.match(descriptions["agent-lead-run"], /Call it first without run_token: it starts nothing/);
});

// ---------------------------------------------------------------- 47: signals mislabelled, missed and doubled

test("47: the title decides the kind, brands and full names find openings, a Form D is one, and a place not shown is said", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const day = (back) => new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);
    const web = {
        "OHG Brands": [
            // Round 5: three leadership pages filed as "Raised money" by the funding search.
            { title: "OHG Brands Names New CEO and Executive Team", url: "https://lexpress-franchise.com/ohg-brands-names-new-ceo", highlights: ["OHG Brands, backed by a $20 million investment round, announced its executive team in Los Cerritos, California."], published_date: day(20) },
            { title: "OHG Brands Ready to Tap Into Nostalgia with Leadership Team", url: "https://loscerritosnews.net/ohg-brands-leadership", highlights: ["The Los Cerritos company raised funding last year and announced new hires."], published_date: day(25) },
        ],
        "LP Southtown": [
            { title: "LP Southtown LLC – $1.59M sold, Form D filed Nov 2026", url: "https://formds.com/lp-southtown", highlights: ["8305 Broadway, San Antonio, TX. Form D filed, $1,594,000 sold to 3 investors."], published_date: day(9) },
            { title: "LP Southtown LLC raises money: Form D filed, undisclosed target", url: "https://takeoffradar.com/lp-southtown", highlights: ["LP Southtown LLC filed a Form D reporting money raised."], published_date: day(9) },
        ],
        "Los Tios": [
            { title: "Los Tios Mexican Restaurant opens in Alamo Heights", url: "https://mysa.com/food/los-tios-alamo-heights", highlights: ["Los Tios opened on Broadway, a chain from Houston-based Adair Concepts."], published_date: day(2) },
        ],
        "Black Family Hospitality": [
            { title: "Terry Black's Barbecue opens first San Antonio restaurant", url: "https://sanantonioreport.org/terry-blacks-opens", highlights: ["Black Family Hospitality opened its first San Antonio location on Nov 17."], published_date: day(15) },
        ],
    };
    const search = async (body) => {
        const name = Object.keys(web).find((key) => body.query.startsWith(`${key} `));
        return { results: name ? web[name] : [], cost_usd: 0.003 };
    };
    const { handlers } = agentTools(fakeAgents().client, { webSearch: search });
    const result = await handlers["agent-signals"]({
        accounts: ["OHG Brands", "LP Southtown LLC", "Adair Concepts", "Black Family Hospitality"],
        kinds: ["funding", "leadership", "expansion"],
        place: "Texas",
        brands: [{ account: "Adair Concepts", names: ["Los Tios"] }],
        days: 30,
        dry_run: false,
    });
    const value = data(result);
    const of = (name) => value.accounts.find((account) => account.account.startsWith(name));
    // OHG: leadership, never "Raised money"; and it is marked as not shown in Texas.
    assert.deepEqual(of("OHG").signals.map((signal) => signal.kind), ["leadership", "leadership"]);
    assert.equal(of("OHG").place_not_shown, "Texas");
    assert.match(value.table_markdown, /\| OHG Brands \(Texas not shown\) \| New leader: OHG Brands Names New CEO/);
    assert.match(allParts(result), /None of the news found for OHG Brands says Texas: check it is there before writing to it\./);
    // LP Southtown: one Form D, not two; San Antonio, TX is Texas.
    assert.equal(of("LP Southtown").signals.length, 1);
    assert.equal(of("LP Southtown").place_not_shown, undefined);
    // Adair Concepts by its brand, Black Family Hospitality by its full name: both openings found.
    assert.equal(of("Adair").signals[0].kind, "expansion");
    assert.match(of("Adair").signals[0].title, /Los Tios/);
    assert.equal(of("Black Family").signals[0].kind, "expansion");
    assert.equal(value.brand_searches, 1);
    assert.equal(value.searches, 4 * 3 + 1);
    assert.match(value.counts_line, /\*\*1\*\* raised money · \*\*1\*\* new leader · \*\*2\*\* opened or announced a new location/);

    // Asked for funding only: a page whose title says new leaders is not funding news.
    const fundingOnly = data(await handlers["agent-signals"]({ accounts: ["OHG Brands"], kinds: ["funding"], days: 30, dry_run: false }));
    assert.equal(fundingOnly.accounts[0].signals.length, 0);
    assert.ok(today);
});

test("47 (live, round 5 fix): money only in a passage is not funding; every agent answer is text only, notes included", async () => {
    const day = (back) => new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);
    const web = {
        "Terry Black's": [
            // Live on a39426a: a construction tour found by the brand's search, its passage about what the building
            // cost, filed as "Raised money".
            { title: "Hard Hat Tour of the NEW Terry Black's BBQ & The San Antonio Missions NEW Alter Ego Announced", url: "https://www.ksat.com/texas-eats/hard-hat-tour-of-the-new-terry-blacks-bbq", highlights: ["Black Family Hospitality's $12 million investment in the new building is almost done."], published_date: day(27) },
        ],
        "Authentic Restaurant Brands": [
            { title: "Pollo Tropical, P.J. Whelihan's owner gets $350M investment", url: "https://www.nrn.com/authentic-restaurant-brands-gets-350m-investment", highlights: ["Authentic Restaurant Brands raised $350 million."], published_date: day(5) },
        ],
    };
    const search = async (body) => {
        const name = Object.keys(web).find((key) => body.query.startsWith(`${key} `));
        return { results: name ? web[name] : [], cost_usd: 0.003 };
    };
    const { handlers } = agentTools(fakeAgents().client, { webSearch: search });
    const result = await handlers["agent-signals"]({
        accounts: ["Black Family Hospitality", "Authentic Restaurant Brands"],
        kinds: ["funding", "expansion"],
        brands: [{ account: "Black Family Hospitality", names: ["Terry Black's"] }],
        place: "Texas",
        days: 30,
        dry_run: false,
    });
    const value = data(result);
    assert.deepEqual(value.accounts.map((account) => account.signals.length), [0, 1]);
    assert.equal(value.accounts[1].signals[0].says, "Raised money");
    // The counts are accounts, and the line says so.
    assert.equal(value.counts_line, "Of 2 accounts: **1** raised money · **0** opened or announced a new location");
    // Text only: Claude Code reads only structuredContent when there is one, and lost the notes and next steps.
    assert.equal(result.structuredContent, undefined);
    assert.match(allParts(result), /None of the news found for Authentic Restaurant Brands says Texas: check it is there before writing to it\./);
    assert.match(allParts(result), /Then offer these as numbered choices:/);
    // Through the server too: a plain agent answer (agent-status) has no structured part.
    const agents = fakeAgents({ "GET /onboarding/readiness": READINESS });
    await withServer(agents.client, async (client) => {
        const status = await client.callTool({ name: "agent-status", arguments: {} });
        assert.equal(status.structuredContent, undefined);
        assert.ok(status.content[0].text.length > 0);
    });
});

// ---------------------------------------------------------------- 48: paid lookups on sites that will not link

test("48: backlinks drops sites that sell a rival product and reads the contact page before a paid lookup", () => {
    const backlinks = AGENTS.find((agent) => agent.id === "backlinks").playbook;
    assert.match(backlinks, /sites that sell a product like the person's \(a rival will not link to them\)/);
    assert.match(backlinks, /first read the site's about or contact page with fetch \(\$0\.0005\)\. When it shows only a shared inbox \(hello@, info@\) and no named editor or owner, offer that inbox as it is, with no paid lookup\. Otherwise company-enrich/);
    // 42: page reads are counted in the quote.
    assert.match(backlinks, /said with the search price as "and up to M page reads"/);
    assert.match(AGENTS.find((agent) => agent.id === "sales").playbook, /N is the most: a page read \(fetch, extract\) counts as one \(for more, say what they cost and ask again\)/);
});

// ---------------------------------------------------------------- B's items 15, 16 and B13 on the MCP side

test("15: a test list needs no opener and no ask for one message for everyone; another list still does", async () => {
    const draft = (testList) => {
        const agents = fakeAgents({
            "PAGE /contact-groups": { items: [{ id: "list-other", test_list: false }, { id: "list-1", name: "TableNest — email test only", test_list: testList }], total: 2 },
            "PAGE /contacts": { items: [{ id: "c-1", why: "Owner-chef who opened a second place in May" }], total: 1 },
            "GET /connected-accounts": { accounts: [{ id: "mail-2", channel: "email", handle: "founder@example.com", status: "connected", can_send: true }] },
        });
        return { agents, handlers: agentTools(agents.client).handlers };
    };
    const base = { channel: "email", name: "Test", list_id: "list-1", message: "Hello, quick idea.", subject: "Hi", timezone: "America/Chicago", from: "09:00", to: "17:00", daily_limit: 2, weekends: false, max_recipients: 10, no_follow_ups: true };
    // Another list: its people have a why, so the first message starts with {{opener}}, and no_opener needs their words.
    const other = draft(false);
    assert.match(allParts(await other.handlers["agent-draft-campaign"]({ person_saw_messages: true, ...base })), /1 person on this list has a why/);
    assert.match(allParts(await other.handlers["agent-draft-campaign"]({ person_saw_messages: true, ...base, no_opener: true })), /no_opener needs the person's own ask/);
    // A test list: neither refusal; the draft goes on to the sending account.
    for (const args of [{ ...base }, { ...base, no_opener: true }]) {
        const test = draft(true);
        const result = await test.handlers["agent-draft-campaign"]({ person_saw_messages: true, ...args });
        assert.doesNotMatch(allParts(result), /has a why|no_opener needs/);
        assert.ok(test.agents.calls.some((call) => call.path === "/connected-accounts"));
    }
});

test("16: a run whose cost was mostly the search, with fewer people than asked, offers to pause first", () => {
    // eb7d1731 (social-listening): $0.36 of $0.45 paid for the search, 1 of 5 found.
    const run = { status: "completed", requested: 5, found: 1, profiles_checked: 40, stopped_because: "budget_used", cost_cap_usd: 0.45, charged_usd: 0.45, search_charge_usd: 0.36, rejections: [{ criterion: "posted about the problem in the last weeks", count: 30 }] };
    const agent = { status: "idle", discovery_platforms: ["x"], description: "Restaurant owners who post on X about no-shows." };
    const offer = describeLastRun(run, agent).offer;
    assert.equal(offer[0], "Pause it, so it does not run again on its schedule: $0.36 of this run's $0.45 paid for the search itself, not for people. Pausing is free.");
    assert.equal(describeLastRun(run, agent).offer_actions[0], "agent-lead-update with pause true; free, no yes needed");
    // Most of the cost was the people found: no pause offer. Paused already, or everyone found: none either.
    assert.equal(describeLastRun({ ...run, search_charge_usd: 0.09 }, agent).offer.some((line) => line.startsWith("Pause it")), false);
    const pausedOffer = describeLastRun(run, { ...agent, status: "paused" }).offer;
    assert.equal(pausedOffer.some((line) => line.startsWith("Pause it")), false);
    // Item 17: a paused agent's run now is once, and it stays paused.
    assert.ok(pausedOffer.includes("Run it again now. It runs once and stays paused."));
    assert.deepEqual(describeLastRun({ ...run, found: 5, stopped_because: "enough_found" }, agent).offer, []);
});

test("B13: a search that could not start says the service's words, and offers what fits: wait, or change the words", () => {
    const failed = (code, message) => describeLastRun({ status: "failed", requested: 5, found: 0, stopped_because: "error", charged_usd: 0, search_charge_usd: 0, error: { code, message } }, { status: "idle" });
    const unavailable = failed("search_unavailable", "Desearch couldn't start this search right now, and nothing was charged. It tries again on its next run.");
    assert.match(unavailable.says, /Desearch couldn't start this search right now, and nothing was charged\. It tries again on its next run\./);
    assert.doesNotMatch(unavailable.says, /stopped on an error/);
    assert.deepEqual(unavailable.offer, ["Wait for its next run, or try again later."]);
    assert.deepEqual(unavailable.offer_actions, ["nothing now: do not offer to run it again now"]);
    assert.deepEqual(unavailable.error, { code: "search_unavailable", message: "Desearch couldn't start this search right now, and nothing was charged. It tries again on its next run." });
    const refused = failed("search_refused", "Desearch couldn't start this search: it could not use this agent's description or filters. Nothing was charged. Change them, then run it again.");
    assert.deepEqual(refused.offer, ["Change its description or filters, then run it again."]);
    assert.deepEqual(refused.offer_actions, ["agent-lead-update, after the person's yes; then agent-lead-run"]);
    // No error from the service (null, or an engine before #899): as before.
    const plain = describeLastRun({ status: "failed", requested: 5, found: 0, stopped_because: "error", error: null }, { status: "idle" });
    assert.match(plain.says, /The search stopped on an error\./);
    assert.equal(plain.error, undefined);
    assert.match(plain.offer.join(" "), /Run it again/);
});
