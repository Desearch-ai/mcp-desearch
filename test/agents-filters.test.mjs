import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { leadFiltersLine, registerAgentTools } from "../build/agents-tools.js";
import { createDesearchMcpServer } from "./helpers/standard-server.mjs";
import { SALES_PLAYBOOK } from "../build/agents/sales.js";
import { data } from "./result-data.mjs";

// Gap report P1 (2026-12-01): a lead agent's filters (job titles, places, who to leave
// out, …) go to the service as icp_profile, and the plan shows them before the yes.

const READINESS = { lead_prices_usd: { linkedin: 0.05, x: 0.04, company: 0.09 } };
const PLAN = {
    name: "Austin restaurant leaders",
    ideal_customer: "People who run restaurants that take table bookings",
    person_picked_source: true,
    criteria: ["Must-have: runs a restaurant", "Evidence: takes table bookings"],
    source: "linkedin",
    people_per_run: 5,
    repeat: "weekly",
    monthly_spend_limit_usd: 2,
    person_said_yes: true,
};
const FILTERS = { job_titles: ["Restaurant owner", "General manager"], places: ["Austin, Texas"], exclude: ["hotel chains"] };
const SAVED = { ...FILTERS, companies: [], company_match: "similar", place_match: "must", negative_keywords: [], signals: [], match: "balanced" };

function fakeAgents(answers = {}) {
    const calls = [];
    const answer = (method, path) => answers[`${method} ${path}`] ?? {};
    return {
        calls,
        client: {
            workspaceId: async () => "ws-1",
            get: async (path, query) => (calls.push({ method: "GET", path, query }), answer("GET", path)),
            post: async (path, body, key) => (calls.push({ method: "POST", path, body, key }), answer("POST", path)),
            patch: async (path, body, key) => (calls.push({ method: "PATCH", path, body, key }), answer("PATCH", path)),
            delete: async (path, query) => (calls.push({ method: "DELETE", path, query }), answer("DELETE", path)),
            page: async (path, query) => (calls.push({ method: "PAGE", path, query }), answer("PAGE", path)),
        },
    };
}

function tools(agents) {
    const handlers = {};
    const descriptions = {};
    registerAgentTools((name, _title, description, _schema, handler) => ((handlers[name] = handler), (descriptions[name] = description)), agents, {
        topupUrl: "https://console.desearch.ai/billing",
    });
    return { handlers, descriptions };
}

const text = (result) => result.content[0].text;

test("leadFiltersLine: the filters in one line the person reads, null when there are none", () => {
    assert.equal(leadFiltersLine(SAVED), "Job titles: Restaurant owner or General manager (or the same job under another title) · Places: Austin, Texas (only there) · Leave out: hotel chains");
    assert.equal(
        leadFiltersLine({ job_titles: ["CEO"], match: "precise", places: ["Texas"], place_match: "prefer", companies: ["Toast"], company_match: "only_these", signals: ["hiring"], negative_keywords: ["student"] }),
        "Job titles: CEO (exactly) · Places: Texas (people there first) · Companies: Toast (only these) · Ranked higher when they show: hiring · Leave out anyone whose profile mentions: student"
    );
    assert.equal(leadFiltersLine({ job_titles: [], match: "precise" }), null);
    assert.equal(leadFiltersLine(null), null);
});

/** agent-lead-create's two calls: the proposal, then the create with its token after the yes. */
async function propose(handlers, plan) {
    const proposal = await handlers["agent-lead-create"]({ ...plan, person_said_yes: undefined });
    return { proposal, create: () => handlers["agent-lead-create"]({ ...plan, proposal_token: data(proposal).proposal_token, person_said_yes: true }) };
}

test("agent-lead-create shows the filters in the proposal, sends them as icp_profile and says them back; with none, nothing is sent", async () => {
    const agents = fakeAgents({ "GET /onboarding/readiness": READINESS, "POST /agents": { id: "agent-9", name: PLAN.name, icp_profile: SAVED } });
    const { handlers, descriptions } = tools(agents.client);
    // A repeating agent's whole proposal shows the filters (run "repeat", only when the person asks for one).
    const { proposal, create } = await propose(handlers, { ...PLAN, run: "repeat", filters: FILTERS });
    assert.equal(data(proposal).created, false);
    assert.match(data(proposal).proposal_markdown, /\n- Filters: Job titles: Restaurant owner or General manager \(or the same job under another title\) · Places: Austin, Texas \(only there\) · Leave out: hotel chains\n/);
    // Other filters than the ones the person saw: nothing is created, a new proposal comes back.
    const other = await handlers["agent-lead-create"]({ ...PLAN, run: "repeat", filters: { ...FILTERS, places: ["Dallas, Texas"] }, proposal_token: data(proposal).proposal_token, person_said_yes: true });
    assert.equal(data(other).created, false);
    assert.equal(agents.calls.some((call) => call.method === "POST"), false);
    const result = await create();
    const created = agents.calls.find((call) => call.method === "POST" && call.path === "/agents");
    assert.deepEqual(created.body.icp_profile, FILTERS);
    assert.match(text(result), /Filters: Job titles: Restaurant owner or General manager \(or the same job under another title\) · Places: Austin, Texas \(only there\) · Leave out: hotel chains\./);
    assert.equal(data(result).filters, leadFiltersLine(SAVED));
    assert.match(descriptions["agent-lead-create"], /criteria/);

    await (await propose(handlers, { ...PLAN, run: "repeat", name: "No filters", filters: { job_titles: [] } })).create();
    const plain = agents.calls.filter((call) => call.method === "POST" && call.path === "/agents")[1];
    assert.equal("icp_profile" in plain.body, false);

    // Show first (12-02): a one-off's proposal is one line to say; its data carries the filters, and its create sends them.
    const once = await propose(handlers, { ...PLAN, name: "Once", filters: FILTERS });
    assert.equal(data(once.proposal).run, "once");
    assert.equal(data(once.proposal).filters, leadFiltersLine(FILTERS));
    await once.create();
    const oneOff = agents.calls.filter((call) => call.method === "POST" && call.path === "/agents")[2];
    assert.deepEqual({ filters: oneOff.body.icp_profile, status: oneOff.body.status }, { filters: FILTERS, status: "paused" });
});

test("agent-lead-update replaces the filters or removes them with null, only after a yes", async () => {
    const agents = fakeAgents({ "PATCH /agents/agent-1": { id: "agent-1", status: "idle", icp_profile: SAVED } });
    const { handlers } = tools(agents.client);
    const refused = await handlers["agent-lead-update"]({ agent_id: "agent-1", filters: FILTERS });
    assert.equal(refused.isError, true);
    assert.equal(agents.calls.length, 0);

    const changed = await handlers["agent-lead-update"]({ agent_id: "agent-1", filters: FILTERS, person_said_yes: true });
    assert.deepEqual(agents.calls[0].body, { workspace_id: "ws-1", icp_profile: FILTERS });
    assert.equal(data(changed).filters, leadFiltersLine(SAVED));
    await handlers["agent-lead-update"]({ agent_id: "agent-1", filters: null, person_said_yes: true });
    assert.deepEqual(agents.calls[1].body, { workspace_id: "ws-1", icp_profile: null });
    await handlers["agent-lead-update"]({ agent_id: "agent-1", filters: { places: [] }, person_said_yes: true });
    assert.deepEqual(agents.calls[2].body, { workspace_id: "ws-1", icp_profile: null });
});

test("the tools' input schema takes the filters and refuses an unknown choice", async () => {
    const agents = fakeAgents({ "GET /onboarding/readiness": READINESS, "POST /agents": { id: "agent-9" } });
    const server = createDesearchMcpServer("dsr_test_key", {}, undefined, undefined, undefined, agents.client);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "filters", version: "0.0.1" });
    try {
        await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
        const listed = (await client.listTools()).tools;
        const create = listed.find((tool) => tool.name === "agent-lead-create").inputSchema.properties.filters;
        assert.deepEqual(Object.keys(create.properties).sort(), ["companies", "company_match", "exclude", "job_titles", "match", "negative_keywords", "places", "place_match", "signals"].sort());
        assert.ok(listed.find((tool) => tool.name === "agent-lead-update").inputSchema.properties.filters);
        const bad = await client.callTool({ name: "agent-lead-create", arguments: { ...PLAN, filters: { ...FILTERS, match: "strict" } } });
        assert.equal(bad.isError, true);
        assert.equal(agents.calls.filter((call) => call.method === "POST").length, 0);
        const plan = { ...PLAN, person_said_yes: undefined, filters: { ...FILTERS, match: "precise" } };
        const proposal = await client.callTool({ name: "agent-lead-create", arguments: plan });
        const good = await client.callTool({ name: "agent-lead-create", arguments: { ...plan, proposal_token: data(proposal).proposal_token, person_said_yes: true } });
        assert.notEqual(good.isError, true);
        assert.deepEqual(agents.calls.find((call) => call.method === "POST").body.icp_profile, { ...FILTERS, match: "precise" });
    } finally {
        await client.close();
        await server.close();
    }
});

test("filters the service would refuse are refused before the proposal, and before a change", async () => {
    const agents = fakeAgents({ "GET /onboarding/readiness": READINESS });
    const { handlers } = tools(agents.client);
    const companies = Array.from({ length: 20 }, (_, i) => `Restaurant Group Number ${i} LLC`);
    const proposed = await handlers["agent-lead-create"]({ ...PLAN, person_said_yes: undefined, filters: { companies } });
    assert.equal(proposed.isError, true);
    assert.match(text(proposed), /companies list is longer than 400 characters all together/);
    const changed = await handlers["agent-lead-update"]({ agent_id: "agent-1", filters: { companies }, person_said_yes: true });
    assert.equal(changed.isError, true);
    assert.equal(agents.calls.length, 0);
});

test("filters say what each list does: signals rank, kinds of people go in exclude, negative keywords only the person's own words (round 4, 12-02)", async () => {
    const agents = fakeAgents({ "GET /onboarding/readiness": READINESS });
    const server = createDesearchMcpServer("dsr_test_key", {}, undefined, undefined, undefined, agents.client);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "filters-words", version: "0.0.1" });
    try {
        await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
        const filters = (await client.listTools()).tools.find((tool) => tool.name === "agent-lead-create").inputSchema.properties.filters.properties;
        assert.match(filters.signals.description, /never leave anyone out/);
        assert.match(filters.exclude.description, /students or interns/);
        assert.match(filters.negative_keywords.description, /Only words the person themselves asked to keep out/);
        assert.match(filters.negative_keywords.description, /Never kinds of people \(recruiters, students, interns, agencies: those go in exclude\)/);
    } finally {
        await client.close();
        await server.close();
    }
});

test("a competitor is never an employer filter: a company the agent also leaves out is refused before the proposal (round 4, 12-02)", async () => {
    const agents = fakeAgents({ "GET /onboarding/readiness": READINESS });
    const { handlers } = tools(agents.client);
    const crowd = { ...PLAN, person_said_yes: undefined, criteria: ["Must-have: a restaurant owner who complains about booking fees", "Exclude: OpenTable's own staff"], filters: { companies: ["OpenTable"] } };
    for (const name of ["agent-lead-propose", "agent-lead-create"]) {
        if (!handlers[name]) continue;
        const refused = await handlers[name](crowd);
        assert.equal(refused.isError, true, name);
        assert.match(text(refused), /companies list names "OpenTable", which the agent also leaves out/);
    }
    const viaFilters = await handlers["agent-lead-update"]({ agent_id: "agent-1", filters: { companies: ["OpenTable"], exclude: ["OpenTable staff"] }, person_said_yes: true });
    assert.equal(viaFilters.isError, true);
    assert.equal(agents.calls.length, 0);
    // Whole words only: "Toast" is not left out by "toasters".
    const toast = await handlers["agent-lead-create"]({ ...crowd, criteria: ["Must-have: owns a restaurant", "Exclude: toasters"], filters: { companies: ["Toast"] } });
    assert.notEqual(toast.isError, true);
});

test("the Sales playbook fills the filters from the conversation and shows them before the yes", () => {
    assert.match(SALES_PLAYBOOK, /3 to 6 criteria [^\n]*, filters \(job titles, places: only there or first, who to leave out\), the source and 5 people\./);
    // A repeating agent's whole proposal (with its filters) is shown before its "Start?".
    assert.match(SALES_PLAYBOOK, /its proposal is the whole plan \(how often, a monthly limit, what a run costs\), shown as given, then "Start\?"/);
    assert.ok(SALES_PLAYBOOK.length < 17000, `${SALES_PLAYBOOK.length}`);
});
