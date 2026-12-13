import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AgentsError } from "../build/agents-client.js";
import { createDesearchMcpServer } from "./helpers/standard-server.mjs";
import { data } from "./result-data.mjs";

// Lead agents: the Sales agent finds people the way the Desearch Agents app
// does. A lead agent runs a Desearch search on one source, scores everyone
// against the ideal customer and saves them into its own list.

// Text the agents service may have picked up from elsewhere. It must never reach a tool result.
const UPSTREAM = "SupplierCo said: quota exceeded at supplier.example";

function fakeAgents(answers = {}) {
    const calls = [];
    const answer = (method, path) => {
        const key = `${method} ${path}`;
        const found = answers[key] ?? Object.entries(answers).find(([pattern]) => pattern.endsWith("*") && key.startsWith(pattern.slice(0, -1)))?.[1];
        if (found instanceof Error) {
            throw found;
        }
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
                return Array.isArray(value) ? { items: value, total: value.length } : value;
            },
        },
    };
}

async function withServer(agentsClient, fn) {
    const server = createDesearchMcpServer("dsr_test_key", {}, undefined, undefined, undefined, agentsClient);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "lead-agents", version: "0.0.1" });
    try {
        await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
        await fn(client);
    } finally {
        await client.close();
        await server.close();
    }
}

const call = (client, name, args = {}) => client.callTool({ name, arguments: args });

/** agent-lead-create as the playbook runs it: the proposal first (nothing created), then the create with its token. */
async function createLead(client, args) {
    const { person_said_yes, ...plan } = args;
    const proposal = await client.callTool({ name: "agent-lead-create", arguments: plan });
    if (proposal.isError || person_said_yes !== true) return proposal;
    return client.callTool({ name: "agent-lead-create", arguments: { ...plan, proposal_token: data(proposal).proposal_token, person_said_yes } });
}
const text = (result) => result.content[0].text;
/** Every text part of an answer, joined: the first part to say, then the rest (round 7: how to do each choice). */
const allText = (result) => result.content.map((part) => part.text).join("\n");

const READINESS = {
    billing: { sending_allowed: true, blocked_reason: null },
    lead_prices_usd: { linkedin: 0.05, x: 0.04, company: 0.09, youtube: 0.05, tiktok: 0.05 },
    counts: { contacts: 0, draft_campaigns: 0 },
};

/** Runs a lead agent the way the tool asks (round 5): a quote with this run's token first, then the token and the yes. */
async function runNow(client, agentId) {
    const quote = await call(client, "agent-lead-run", { agent_id: agentId });
    if (quote.isError || data(quote).started !== false) return quote;
    return call(client, "agent-lead-run", { agent_id: agentId, run_token: data(quote).run_token, person_said_yes: true });
}

const AGENT = {
    id: "agent-1",
    name: "Austin restaurant owners",
    description: "Owners of independent sit-down restaurants in Austin that take reservations.",
    criteria: ["Must-have: independent restaurant in Austin", "Exclude: chains"],
    discovery_platforms: ["company"],
    status: "running",
    leads_per_run: 25,
    run_interval_minutes: 10080,
    monthly_spend_limit_usd: 5,
    last_run_at: null,
    next_run_at: "2026-11-24T10:00:00Z",
    blocked_reason: null,
    generate_reply_prompt: UPSTREAM,
};

const LEAD = {
    id: "c-1",
    agent_id: "agent-1",
    contact_group_id: "group-1",
    platform: "company",
    name: "Ana Lopez",
    position: "Owner",
    company: "Example Bistro",
    location: "Austin, US",
    email: "ana@example-bistro.com",
    linkedin_url: "https://www.linkedin.com/in/ana-lopez",
    twitter_url: null,
    website: "https://example-bistro.com/",
    profile_url: "https://example-bistro.com/",
    score: 86,
    why: "Owner of an independent Austin bistro that takes bookings by phone.",
    fit: { profile_fit: ["Owner", "Independent"], buying_triggers: ["Phone bookings"], concerns: ["Small team"] },
    metadata: { note: UPSTREAM },
    source_urls: [{ text: UPSTREAM }],
};

test("agent-start shows where a lead agent can look, the price per person, and the person's lead agents", async () => {
    const { client: agents } = fakeAgents({
        "GET /onboarding/readiness": READINESS,
        "PAGE /agents": [AGENT],
        "PAGE /contacts": { items: [LEAD], total: 18 },
    });
    await withServer(agents, async (client) => {
        const state = data(await call(client, "agent-start", { agent: "sales" })).state;
        const company = state.sources.find((source) => source.source === "company");
        // Short: where and the price (what each source finds is in the playbook and agent-lead-create).
        assert.deepEqual(company, { source: "company", looks_on: "Companies", price_per_person_usd: 0.09 });
        assert.deepEqual(state.sources.map((source) => source.source), ["linkedin", "x", "company", "youtube", "tiktok"]);
        const tiktok = state.sources.find((source) => source.source === "tiktok");
        assert.deepEqual({ looks_on: tiktok.looks_on, price: tiktok.price_per_person_usd }, { looks_on: "TikTok", price: 0.05 });
        assert.equal(state.lead_agents.length, 1);
        assert.equal(state.lead_agents[0].people_found, 18);
        assert.equal(state.lead_agents[0].looks_on, "Companies");
        assert.equal(state.lead_agents[0].finding_now, true);
        assert.equal(state.suggested[0].do, "check_lead_agent");
    });
});

test("agent-lead-create needs the person's yes, a monthly limit, and a known price", async () => {
    const { client: agents, calls } = fakeAgents({ "GET /onboarding/readiness": READINESS });
    const plan = {
        name: "Austin restaurant owners",
        ideal_customer: "Owners of independent sit-down restaurants in Austin that take reservations.",
        person_picked_source: true,
        criteria: ["Must-have: independent restaurant in Austin", "Exclude: chains"],
        source: "company",
        run: "repeat",
    };
    await withServer(agents, async (client) => {
        // Without the proposal's token nothing is created: the proposal comes back, to show the person first.
        const noYes = await call(client, "agent-lead-create", { ...plan, monthly_spend_limit_usd: 5, person_said_yes: true });
        assert.equal(data(noYes).created, false);
        assert.match(text(noYes), /^Nothing was created yet\.\nShow the person proposal_markdown exactly as it is, then ask "Start\?"/);
        // With the token but no yes, still nothing.
        const token = data(noYes).proposal_token;
        const noYesAgain = await call(client, "agent-lead-create", { ...plan, monthly_spend_limit_usd: 5, proposal_token: token, person_said_yes: false });
        assert.equal(noYesAgain.isError, true);
        // A token for another plan is not a yes to this one.
        const changed = await call(client, "agent-lead-create", { ...plan, monthly_spend_limit_usd: 9, proposal_token: token, person_said_yes: true });
        assert.match(text(changed), /^Nothing was created: the plan is not the one the person saw/);
        const noLimit = await call(client, "agent-lead-create", { ...plan, repeat: "daily", person_said_yes: true });
        assert.equal(noLimit.isError, true);
        assert.equal(calls.some((entry) => entry.method === "POST"), false);
    });
    const unpriced = fakeAgents({ "GET /onboarding/readiness": { ...READINESS, lead_prices_usd: {} } });
    await withServer(unpriced.client, async (client) => {
        const result = await createLead(client, { ...plan, monthly_spend_limit_usd: 5, person_said_yes: true });
        assert.equal(result.isError, true);
        assert.match(text(result), /price/);
        assert.equal(unpriced.calls.some((entry) => entry.method === "POST"), false);
    });
});

test("agent-lead-create starts a weekly agent with the limit the person chose, and never pauses it", async () => {
    const { client: agents, calls } = fakeAgents({
        "GET /onboarding/readiness": READINESS,
        "POST /agents": { ...AGENT, id: "agent-1", run_id: "run-1" },
    });
    await withServer(agents, async (client) => {
        const result = await createLead(client, {
            name: "Austin restaurant owners",
            ideal_customer: "Owners of independent sit-down restaurants in Austin that take reservations.",
            person_picked_source: true,
            perfect_match: "The owner of a busy independent bistro that still takes bookings by phone.",
            criteria: ["Must-have: independent restaurant in Austin", "Exclude: chains"],
            source: "company",
            run: "repeat",
            monthly_spend_limit_usd: 5,
            person_said_yes: true,
        });
        assert.equal(result.isError, undefined);
        const created = calls.find((entry) => entry.method === "POST");
        assert.equal(created.path, "/agents");
        assert.deepEqual(created.body, {
            workspace_id: "ws-1",
            name: "Austin restaurant owners",
            description: "Owners of independent sit-down restaurants in Austin that take reservations.",
            goal: "The owner of a busy independent bistro that still takes bookings by phone.",
            criteria: ["Must-have: independent restaurant in Austin", "Exclude: chains"],
            discovery_platforms: ["company"],
            // Round 4 (33): 5 a run unless the person asks for more.
            leads_per_run: 5,
            // Never the service's 30-minute default.
            run_interval_minutes: 10080,
            monthly_spend_limit_usd: 5,
            auto_run: true,
        });
        assert.match(created.idempotencyKey, /^lead-agent-/);
        // Pausing would cancel the search the agent just started.
        assert.equal(calls.some((entry) => entry.method === "PATCH"), false);
        assert.deepEqual(
            {
                agent_id: data(result).agent_id,
                search: data(result).search,
                price: data(result).price_per_person_usd,
                most: data(result).most_this_run_usd,
                limit: data(result).monthly_spend_limit_usd,
                run: data(result).run_id,
            },
            { agent_id: "agent-1", search: "Desearch Company Search", price: 0.09, most: 0.45, limit: 5, run: "run-1" }
        );
        assert.equal(text(result).includes(UPSTREAM), false);
    });
});

test("agent-lead-create sets a daily agent's interval and limit and leaves it running", async () => {
    const { client: agents, calls } = fakeAgents({ "GET /onboarding/readiness": READINESS, "POST /agents": { ...AGENT, id: "agent-2" } });
    await withServer(agents, async (client) => {
        await createLead(client, {
            name: "Heads of sales",
            ideal_customer: "Heads of sales at software companies in Germany with 50 to 500 people.",
            person_picked_source: true,
            criteria: ["Must-have: head of sales", "Must-have: software company in Germany"],
            source: "linkedin",
            people_per_run: 40,
            run: "repeat",
            repeat: "daily",
            monthly_spend_limit_usd: 60,
            person_said_yes: true,
        });
        const created = calls.find((entry) => entry.method === "POST");
        assert.equal(created.body.run_interval_minutes, 1440);
        assert.equal(created.body.monthly_spend_limit_usd, 60);
        assert.equal(created.body.leads_per_run, 40);
        assert.deepEqual(created.body.discovery_platforms, ["linkedin"]);
        assert.equal(calls.some((entry) => entry.method === "PATCH"), false);
    });
});

test("a lead agent on TikTok finds creators at the TikTok price, and needs that price", async () => {
    const plan = {
        name: "Home cooks on TikTok",
        ideal_customer: "Creators who post quick home-cooking videos in English with 10k to 200k followers.",
        person_picked_source: true,
        criteria: ["Must-have: posts cooking videos", "Exclude: brand accounts"],
        source: "tiktok",
        people_per_run: 20,
        run: "repeat",
        monthly_spend_limit_usd: 3,
        person_said_yes: true,
    };
    const { client: agents, calls } = fakeAgents({
        "GET /onboarding/readiness": { ...READINESS, lead_prices_usd: { ...READINESS.lead_prices_usd, tiktok: 0.07 } },
        "POST /agents": { ...AGENT, id: "agent-tt", discovery_platforms: ["tiktok"] },
    });
    await withServer(agents, async (client) => {
        const result = await createLead(client, plan);
        assert.equal(result.isError, undefined);
        assert.deepEqual(calls.find((entry) => entry.method === "POST").body.discovery_platforms, ["tiktok"]);
        assert.equal(data(result).looks_on, "TikTok");
        assert.equal(data(result).search, "Desearch People Search on TikTok");
        assert.equal(data(result).price_per_person_usd, 0.07);
        assert.equal(data(result).most_this_run_usd, 1.4);
    });
    const unpriced = fakeAgents({ "GET /onboarding/readiness": { ...READINESS, lead_prices_usd: { linkedin: 0.05 } } });
    await withServer(unpriced.client, async (client) => {
        const result = await createLead(client, plan);
        assert.equal(result.isError, true);
        assert.match(text(result), /price per person for this source could not be read/);
        assert.equal(unpriced.calls.some((entry) => entry.method === "POST"), false);
    });
    const found = fakeAgents({ "GET /agents/agent-tt": { ...AGENT, id: "agent-tt", status: "idle", discovery_platforms: ["tiktok"] }, "PAGE /contacts": { items: [], total: 0 } });
    await withServer(found.client, async (client) => {
        assert.equal(data(await call(client, "agent-lead-agents", { agent_id: "agent-tt" })).looks_on, "TikTok");
    });
});

test("agent-leads reports the best matches first, who they are, why they fit and how to reach them", async () => {
    const { client: agents, calls } = fakeAgents({ "PAGE /contacts": { items: [LEAD], total: 18 } });
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-leads", { agent_id: "agent-1", limit: 5 });
        assert.deepEqual(calls[0], { method: "PAGE", path: "/contacts", query: { workspace_id: "ws-1", agent_id: "agent-1", sort: "score", limit: 5, offset: 0 } });
        const out = data(result);
        assert.equal(out.total_found, 18);
        assert.equal(out.list_id, "group-1");
        assert.equal(out.list_page, "https://console.desearch.ai/contacts/group-1");
        assert.deepEqual(out.reachable_among_shown, { email: 1, linkedin: 1, x: 0 });
        assert.deepEqual(out.people[0], {
            contact_id: "c-1",
            name: "Ana Lopez",
            position: "Owner",
            company: "Example Bistro",
            location: "Austin, US",
            score: 86,
            why: "Owner of an independent Austin bistro that takes bookings by phone.",
            fits_because: ["Owner", "Independent", "Phone bookings"],
            unsure_about: ["Small team"],
            email: "ana@example-bistro.com",
            linkedin_url: "https://www.linkedin.com/in/ana-lopez",
            x_url: null,
            website: "https://example-bistro.com/",
            profile_url: "https://example-bistro.com/",
            followers: null,
            city: null,
            can_reach_by: ["email", "linkedin"],
            // Its only source is text, with no page to link, and it has no day it was found.
            source_url: null,
            found_at: null,
        });
        assert.equal(text(result).includes(UPSTREAM), false);
    });
});

test("agent-lead-agents follows one agent: state, people found, list and spend", async () => {
    const { client: agents } = fakeAgents({
        "GET /agents/agent-1": { ...AGENT, status: "idle", spent_this_month_usd: 1.62 },
        "PAGE /contacts": { items: [LEAD], total: 18 },
    });
    await withServer(agents, async (client) => {
        const out = data(await call(client, "agent-lead-agents", { agent_id: "agent-1" }));
        assert.equal(out.state, "waiting for its next run");
        assert.equal(out.people_found, 18);
        assert.equal(out.this_month_usd.charged_or_held, 1.62);
        assert.equal(out.list_page, "https://console.desearch.ai/contacts/group-1");
        assert.equal(JSON.stringify(out).includes(UPSTREAM), false);
    });
});

test("agent-lead-run needs a yes, runs a paused agent once and keeps it paused, and explains a spent monthly limit", async () => {
    const idle = fakeAgents({
        "GET /agents/agent-1": { ...AGENT, status: "idle", last_run_at: "2026-11-24T09:00:00Z" },
        "GET /onboarding/readiness": READINESS,
        "POST /agents/agent-1/run": { id: "run-2", status: "queued" },
    });
    await withServer(idle.client, async (client) => {
        // Without this run's token and a yes, it only says what a run can cost (round 5).
        const quote = await call(client, "agent-lead-run", { agent_id: "agent-1", person_said_yes: false });
        assert.equal(data(quote).started, false);
        assert.equal(idle.calls.some((entry) => entry.method === "POST"), false);
        idle.calls.length = 0;
        const result = await call(client, "agent-lead-run", { agent_id: "agent-1", run_token: data(quote).run_token, person_said_yes: true });
        assert.equal(data(result).run_id, "run-2");
        // The last read is the check that the search did not stop at once for an empty balance.
        assert.deepEqual(idle.calls.map((entry) => `${entry.method} ${entry.path}`), ["GET /agents/agent-1", "GET /onboarding/readiness", "POST /agents/agent-1/run", "GET /agents/agent-1"]);
        assert.match(text(result), /^Finding more people now\./);
    });

    // Round 5 item 17 (engine #899): a paused agent runs once with keep_paused and stays paused; the yes covers that.
    const paused = fakeAgents({
        "GET /agents/agent-1": { ...AGENT, status: "paused", run_interval_minutes: 10080, last_run: { status: "completed", stopped_by_pause: false } },
        "GET /onboarding/readiness": READINESS,
        "POST /agents/agent-1/run": { id: "run-3", status: "queued" },
    });
    await withServer(paused.client, async (client) => {
        const quote = await call(client, "agent-lead-run", { agent_id: "agent-1", person_said_yes: true });
        assert.equal(data(quote).started, false);
        assert.equal(data(quote).stays_paused, true);
        assert.match(data(quote).cost_line, /It runs once now and stays paused; its weekly schedule stays off\.$/);
        assert.equal(paused.calls.some((entry) => entry.method === "POST"), false);
        const result = await call(client, "agent-lead-run", { agent_id: "agent-1", run_token: data(quote).run_token, person_said_yes: true });
        assert.equal(data(result).run_id, "run-3");
        assert.equal(data(result).stays_paused, true);
        assert.deepEqual(paused.calls.find((entry) => entry.method === "POST").body, { workspace_id: "ws-1", keep_paused: true });
        assert.match(text(result), /^Finding more people now, once: the agent stays paused and its schedule stays off\./);
    });
    // A token from when it was running is not a yes to the run once of the paused agent.
    const switched = fakeAgents({ "GET /agents/agent-1": { ...AGENT, status: "idle" }, "GET /onboarding/readiness": READINESS });
    let idleToken = null;
    await withServer(switched.client, async (client) => {
        idleToken = data(await call(client, "agent-lead-run", { agent_id: "agent-1" })).run_token;
    });
    const nowPaused = fakeAgents({ "GET /agents/agent-1": { ...AGENT, status: "paused" }, "GET /onboarding/readiness": READINESS });
    await withServer(nowPaused.client, async (client) => {
        const result = await call(client, "agent-lead-run", { agent_id: "agent-1", run_token: idleToken, person_said_yes: true });
        assert.equal(data(result).started, false);
        assert.equal(nowPaused.calls.some((entry) => entry.method === "POST"), false);
    });
    // While that run goes the agent still reads paused: its last run (not stopped by the pause) says it is finding people.
    const once = fakeAgents({ "GET /agents/agent-1": { ...AGENT, status: "paused", last_run: { status: "running", requested: 5, found: 1, stopped_by_pause: false } }, "PAGE /contacts": { items: [], total: 0 } });
    await withServer(once.client, async (client) => {
        const result = await call(client, "agent-lead-run", { agent_id: "agent-1" });
        assert.equal(data(result).finding_now, true);
        assert.equal(once.calls.some((entry) => entry.method === "POST"), false);
        const listed = data(await call(client, "agent-lead-agents", { agent_id: "agent-1" }));
        assert.equal(listed.finding_now, true);
        assert.equal(listed.state, "paused, finding people once now (it stays paused; its schedule stays off)");
    });

    const busy = fakeAgents({ "GET /agents/agent-1": AGENT });
    await withServer(busy.client, async (client) => {
        const result = await call(client, "agent-lead-run", { agent_id: "agent-1", person_said_yes: true });
        assert.equal(data(result).finding_now, true);
        assert.equal(busy.calls.some((entry) => entry.method === "POST"), false);
    });

    const limited = fakeAgents({
        "GET /agents/agent-1": { ...AGENT, status: "idle" },
        "GET /onboarding/readiness": READINESS,
        "POST /agents/agent-1/run": new AgentsError("monthly_limit_reached", `${UPSTREAM} (monthly_limit_reached)`, 409),
    });
    await withServer(limited.client, async (client) => {
        const result = await runNow(client, "agent-1");
        assert.equal(result.isError, true);
        assert.match(text(result), /monthly spending limit/);
        assert.equal(text(result).includes(UPSTREAM), false);
    });
});

test("agent-lead-update pauses without a yes; anything that can spend, and resuming, needs one", async () => {
    let status = "running";
    const { client: agents, calls } = fakeAgents({
        "PATCH /agents/agent-1": () => ({ ...AGENT, status }),
        "GET /agents/agent-1": () => ({ ...AGENT, status }),
        "POST /agents/agent-1/run": () => {
            status = "running";
            return { id: "run-3" };
        },
    });
    await withServer(agents, async (client) => {
        for (const change of [{ monthly_spend_limit_usd: 100 }, { people_per_run: 200 }, { repeat: "daily" }, { criteria: ["Must-have: a", "Exclude: b"] }, { pause: false }]) {
            const refused = await call(client, "agent-lead-update", { agent_id: "agent-1", ...change });
            assert.equal(refused.isError, true, JSON.stringify(change));
        }
        assert.equal(calls.length, 0);

        status = "paused";
        const first = await call(client, "agent-lead-update", { agent_id: "agent-1", pause: true });
        assert.equal(data(first).state, "paused (finds nobody new until it is resumed)");
        // It reads the agent first (whether a search was running), then pauses it.
        assert.deepEqual(calls[0], { method: "GET", path: "/agents/agent-1", query: { workspace_id: "ws-1" } });
        assert.deepEqual(calls[1].body, { workspace_id: "ws-1", status: "paused" });

        // Resuming starts a run, which puts it back on its schedule.
        const resumed = await call(client, "agent-lead-update", { agent_id: "agent-1", pause: false, person_said_yes: true });
        assert.match(text(resumed), /^Resumed/);
        assert.ok(calls.some((entry) => entry.method === "POST" && entry.path === "/agents/agent-1/run"));

        // Pause, resume, pause: the second pause is a new request, not a replay of the first.
        status = "paused";
        await call(client, "agent-lead-update", { agent_id: "agent-1", pause: true });
        const pauses = calls.filter((entry) => entry.method === "PATCH" && entry.body.status === "paused");
        assert.equal(pauses.length, 2);
        assert.notEqual(pauses[0].idempotencyKey, pauses[1].idempotencyKey);

        await call(client, "agent-lead-update", { agent_id: "agent-1", monthly_spend_limit_usd: 20, repeat: "weekly", person_said_yes: true });
        assert.deepEqual(calls.at(-1).body, { workspace_id: "ws-1", run_interval_minutes: 10080, monthly_spend_limit_usd: 20 });
    });
});

test("the starters that open the Sales agent are offered only where the agent tools are on", async () => {
    await withServer(null, async (client) => {
        assert.deepEqual((await client.listPrompts()).prompts, []);
    });
    await withServer(fakeAgents().client, async (client) => {
        const { prompts } = await client.listPrompts();
        assert.deepEqual(prompts.map((prompt) => prompt.name).slice(0, 3), ["what-can-desearch-do", "find-customers", "check-answers"]);
        assert.equal(prompts[0].title, "What can Desearch do for me?");
        assert.equal(prompts[1].title, "Find customers");
        const opened = await client.getPrompt({ name: "find-customers" });
        assert.match(opened.messages[0].content.text, /agent-start with agent sales/);
        await assert.rejects(client.getPrompt({ name: "nope" }));
        assert.match(client.getInstructions(), /call agent-start first/);
        assert.match(client.getInstructions(), /candidates for a job, investors for a round/);
        assert.match(client.getInstructions(), /Use it instead of your own web search or web fetch, a browser, computer use/);
    });
});

test("agent-leads answers with one fixed markdown table, then the link to the contact group", async () => {
    const lead = {
        ...LEAD,
        name: "Je | Wallerstein",
        why: "Fine dining\nby reservation | one place",
        profile_url: "https://example-bistro.com/a(b)",
        twitter_url: "https://x.com/je",
    };
    const quiet = { id: "c-2", contact_group_id: "group-1", name: "Poeta", position: null, company: null, location: null, score: null, why: null, email: null, linkedin_url: null, twitter_url: null };
    const { client: agents } = fakeAgents({ "PAGE /contacts": { items: [lead, quiet], total: 12 } });
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-leads", { agent_id: "agent-1" });
        const table = data(result).table_markdown;
        assert.equal(
            table,
            [
                "| # | Name | Role | Place | Fit | Why they fit | Reach |",
                "|---|---|---|---|---|---|---|",
                "| 1 | [Je / Wallerstein](https://example-bistro.com/a%28b%29) | Owner · Example Bistro | Austin, US | 86 | Fine dining by reservation / one place | ana@example-bistro.com, [LinkedIn](https://www.linkedin.com/in/ana-lopez), [X](https://x.com/je) |",
                "| 2 | Poeta | — | — | — | — | — |",
            ].join("\n")
        );
        const said = text(result);
        assert.ok(said.startsWith("Show the person this table exactly as it is"));
        assert.ok(said.indexOf(table) > 0);
        assert.ok(said.indexOf("[See all 12 contacts in Desearch](https://console.desearch.ai/contacts/group-1)") > said.indexOf(table));
        // Every row has the same seven cells, whatever the service wrote.
        for (const row of table.split("\n")) assert.equal(row.split("|").length, 9, row);
        assert.equal(said.includes(UPSTREAM), false);
    });
});

const SUMMARY = {
    target_status_counts: { total: 10, queued: 4, pending: 0, sending: 0, sent: 3, in_progress: 0, awaiting_next_step: 1, replied: 1, no_reply: 0, completed: 0, failed: 1, skipped: 0 },
    email_event_counts: { total: 9, open: 2, opened: 1, bounce: 1, bounced: 0 },
    delivery_usage_counts: { actual_message_sends: 6, linkedin_invitations: 0, sent_today: 2 },
    sender_accounts: [{ last_error: UPSTREAM }],
};
const CAMPAIGN = {
    id: "camp-1",
    name: "Austin restaurants",
    type: "email",
    status: "running",
    created_at: "2026-11-24T10:00:00Z",
    ai_context: UPSTREAM,
    steps: [
        { step_order: 2, template: "Quick follow-up on TableNest.", delay_hours: 72 },
        { step_order: 1, template: "Hi {{first_name}}, a booking app with no per-cover fees.", delay_hours: 0 },
    ],
};

test("agent-campaigns: every campaign with its numbers in one table", async () => {
    const { client: agents } = fakeAgents({
        "PAGE /campaigns": [CAMPAIGN, { id: "camp-2", name: "LinkedIn | owners", type: "linkedin", status: "draft" }],
        "GET /campaigns/camp-1/summary": SUMMARY,
        "GET /campaigns/camp-2/summary": new AgentsError("unavailable", UPSTREAM, 503),
    });
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-campaigns");
        assert.equal(
            data(result).table_markdown,
            [
                "| Campaign | Channel | State | People | Messages sent | Answered | Waiting to send |",
                "|---|---|---|---|---|---|---|",
                "| [Austin restaurants](https://console.desearch.ai/agents/campaigns/camp-1) | Email | sending | 10 | 6 | 1 | 4 |",
                "| [LinkedIn / owners](https://console.desearch.ai/agents/campaigns/camp-2) | LinkedIn | draft, waiting for your yes | — | — | — | — |",
            ].join("\n")
        );
        assert.equal(text(result).includes(UPSTREAM), false);
    });
});

test("agent-campaign-report: numbers, messages by day and where people stand, then the link", async () => {
    const { client: agents, calls } = fakeAgents({
        "GET /campaigns/camp-1": CAMPAIGN,
        "GET /campaigns/camp-1/summary": SUMMARY,
        "PAGE /campaigns/camp-1/targets": [
            { status: "replied", last_event_at: "2026-11-24T12:00:00Z", metadata: { error: UPSTREAM }, contact: { name: "Je Wallerstein", email: "je@fabrik.example" } },
            { status: "failed", last_event_at: null, contact: { name: "Poeta" } },
        ],
        "GET /conversations": [{ id: "conv-1", read_status: "unread" }, { id: "conv-2", read_status: "no_reply" }],
    });
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-campaign-report", { campaign_id: "camp-1" });
        assert.equal(
            data(result).report_markdown,
            [
                "**Austin restaurants** · Email · sending",
                "",
                "| People | Messages sent | Sent today | Answered | Waiting for your reply | No answer yet | Could not be sent | Opened | Bounced |",
                "|---|---|---|---|---|---|---|---|---|",
                "| 10 | 6 | 2 | 1 | 1 | 4 | 1 | 3 | 1 |",
                "",
                "| Day | Message |",
                "|---|---|",
                "| 1 | Hi {{first_name}}, a booking app with no per-cover fees. |",
                "| 4 | Quick follow-up on TableNest. |",
                "",
                "| # | Name | Where they stand | Last activity |",
                "|---|---|---|---|",
                // A time is said with its zone: the campaign's own, else UTC (here the campaign has no schedule).
                "| 1 | Je Wallerstein | answered | Tue 24 Nov, 12:00 (UTC) |",
                "| 2 | Poeta | could not be sent | — |",
                "",
                "[Open the campaign in Desearch](https://console.desearch.ai/agents/campaigns/camp-1)",
            ].join("\n")
        );
        assert.ok(text(result).startsWith("Show the person this report exactly as it is"));
        assert.equal(text(result).includes(UPSTREAM), false);
        assert.deepEqual(calls.find((entry) => entry.path === "/conversations").query, { workspace_id: "ws-1", response_filter: "needs_reply", campaign_id: "camp-1", limit: 50 });
    });
});

test("agent-campaign-pause pauses with a fresh request each time", async () => {
    const { client: agents, calls } = fakeAgents({ "PATCH /campaigns/camp-1": { ...CAMPAIGN, status: "paused" } });
    await withServer(agents, async (client) => {
        const first = await call(client, "agent-campaign-pause", { campaign_id: "camp-1" });
        await call(client, "agent-campaign-pause", { campaign_id: "camp-1" });
        assert.equal(data(first).state, "paused");
        assert.deepEqual(calls[0].body, { workspace_id: "ws-1", status: "paused" });
        assert.notEqual(calls[0].idempotencyKey, calls[1].idempotencyKey);
    });
});

test("the state says when an account is new, so the first answer is the short tour", async () => {
    const fresh = fakeAgents({ "GET /onboarding/readiness": { ...READINESS, counts: { contacts: 0, campaigns: 0 } }, "PAGE /agents": [] });
    await withServer(fresh.client, async (client) => {
        const out = data(await call(client, "agent-start", { agent: "sales" }));
        assert.equal(out.state.new_account, true);
        assert.match(out.playbook, /## The first minute \(state.new_account is true\)/);
    });
    const used = fakeAgents({ "GET /onboarding/readiness": { ...READINESS, counts: { contacts: 10, campaigns: 0 } }, "PAGE /agents": [AGENT], "PAGE /contacts": { items: [LEAD], total: 10 } });
    await withServer(used.client, async (client) => {
        assert.equal(data(await call(client, "agent-start", { agent: "sales" })).state.new_account, false);
    });
});

const run = (stopped_because, found, requested = 25, status = "finished") => ({
    status,
    started_at: "2026-11-24T09:00:00Z",
    finished_at: status === "finished" ? "2026-11-24T09:05:00Z" : null,
    requested,
    found,
    profiles_checked: 400,
    stopped_because,
    provider_note: UPSTREAM,
});

test("agent-lead-agents says why a run found fewer people: its budget, in plain words, with three choices", async () => {
    const { client: agents } = fakeAgents({
        "GET /agents/agent-1": { ...AGENT, status: "idle", last_run: run("budget_used", 12) },
        "PAGE /contacts": { items: [LEAD], total: 12 },
    });
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-lead-agents", { agent_id: "agent-1" });
        const said = text(result);
        // Round 6 (51): the reason and the choices come first, as a line to say and the choices word for word.
        assert.match(said, /^Say: "The last run found 12 of the 25 people asked for\. It stopped early: only 12 of the 400 people it checked passed every must-have before the search reached the most this run may cost \(or the agent's monthly limit or the balance lowered that\)\."\nThen offer these as numbered choices, word for word and in this order, and ask which one \(your own ideas come after them\):/);
        assert.match(said, /\n1\. Loosen a must-have, so more people pass\.\n2\. Ask for more people per run\.\n3\. Run it again now\.$/);
        // Round 7 item 24: how to do each is a line for the assistant, in the second part, never one of the choices.
        assert.match(result.content[1].text, /^The lead agent's current state\.\nHow to do the choice they pick \(for you; never say it\): 1: agent-lead-update with the new criteria, after the person's yes; 2: agent-lead-update with people_per_run, after the person's yes to what a run can cost; 3: agent-lead-run, after the person's yes to the cost\./);
        const lastRun = data(result).last_run;
        assert.deepEqual(
            { found: lastRun.found, requested: lastRun.requested, checked: lastRun.profiles_checked, because: lastRun.stopped_because, fewer: lastRun.fewer_than_asked },
            { found: 12, requested: 25, checked: 400, because: "budget_used", fewer: true }
        );
        assert.equal(lastRun.offer.length, 3);
        assert.equal(said.includes(UPSTREAM), false);
    });
});

test("each reason a run stopped has its own words; a run that found everyone, or is still going, needs none", async () => {
    const said = async (lastRun, status = "idle") => {
        const { client: agents } = fakeAgents({ "GET /agents/agent-1": { ...AGENT, status, last_run: lastRun }, "PAGE /contacts": { items: [], total: 0 } });
        let out;
        await withServer(agents, async (client) => {
            out = await call(client, "agent-lead-agents", { agent_id: "agent-1" });
        });
        return out;
    };
    // The agent looks in Austin, so the place can be widened.
    const none = await said(run("no_more_matches", 7));
    assert.match(text(none), /The last run found 7 of the 25 people asked for\. The search ran out of new people who match\./);
    assert.match(text(none), /1\. Widen the place \(a bigger area or more countries\) or the kind of company\./);
    assert.match(text(none), /2\. Look on another source with a new lead agent\./);
    assert.match(allText(none), /2: agent-lead-propose\./);

    // A run that found nobody: pausing comes first, so its schedule does not spend again for nobody.
    const broke = await said(run("error", 0));
    assert.match(text(broke), /found 0 of the 25 people asked for\. The search stopped on an error\./);
    assert.match(text(broke), /1\. Pause it, so it does not run again on its schedule and cost money for nobody\. Pausing is free\./);
    assert.match(text(broke), /2\. Run it again; if it stops again, try later\./);
    assert.match(allText(broke), /1: agent-lead-update with pause true; free, no yes needed; 2: agent-lead-run/);

    const enough = await said(run("enough_found", 25));
    assert.equal(text(enough).split("\n\n")[0], "The lead agent's current state.");
    assert.equal(data(enough).last_run.says, "The last run found 25 of the 25 people asked for. It found everyone it was asked for.");
    assert.deepEqual(data(enough).last_run.offer, []);

    const going = await said(run(null, 3, 25, "running"), "running");
    assert.match(text(going), /^Still finding people/);
    assert.equal(data(going).last_run.says, "This run has found 3 of the 25 people asked for so far. It has checked 400 people so far.");
    assert.equal(data(going).last_run.fewer_than_asked, false);

    const never = await said(null);
    assert.equal(data(never).last_run, null);
    assert.equal(text(never).split("\n\n")[0], "The lead agent's current state.");

    // A reason this server does not know is not repeated: only the numbers.
    const odd = await said(run("supplier_quota", 4));
    assert.equal(data(odd).last_run.stopped_because, null);
    assert.equal(text(odd), 'Say: "The last run found 4 of the 25 people asked for."');
    assert.equal(text(odd).includes("supplier_quota"), false);
});

test("agent-leads shows the table, then why the last run found fewer people", async () => {
    const { client: agents, calls } = fakeAgents({
        "PAGE /contacts": { items: [LEAD], total: 12 },
        "GET /agents/agent-1": { ...AGENT, status: "idle", last_run: run("budget_used", 12) },
    });
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-leads", { agent_id: "agent-1" });
        const said = text(result);
        assert.deepEqual(calls[1], { method: "GET", path: "/agents/agent-1", query: { workspace_id: "ws-1" } });
        assert.match(said, /^Show the person this table exactly as it is \(do not rewrite it as text\), then the link, then why the last run found fewer people \(below\), then the next step\./);
        const link = said.indexOf("[See all 12 contacts in Desearch]");
        const why = said.indexOf("It stopped early: ");
        assert.ok(link > said.indexOf(data(result).table_markdown) && why > link, "table, link, then why");
        assert.match(said, /\n3\. Run it again now\.\nHow to do the choice they pick \(for you; never say it\): .*3: agent-lead-run/);
        assert.equal(data(result).last_run.stopped_because, "budget_used");
    });
    // Without the agent, the people are still shown.
    const unread = fakeAgents({ "PAGE /contacts": { items: [LEAD], total: 1 }, "GET /agents/agent-1": new AgentsError("unavailable", UPSTREAM, 503) });
    await withServer(unread.client, async (client) => {
        const result = await call(client, "agent-leads", { agent_id: "agent-1" });
        assert.equal(result.isError, undefined);
        assert.match(text(result), /then the link, then the next step\./);
        assert.equal(data(result).last_run, null);
        assert.equal(text(result).includes(UPSTREAM), false);
    });
    // Nobody found because the place has nobody left: say so instead of "check again".
    const empty = fakeAgents({ "PAGE /contacts": { items: [], total: 0 }, "GET /agents/agent-1": { ...AGENT, status: "idle", last_run: run("no_more_matches", 0) } });
    await withServer(empty.client, async (client) => {
        const result = await call(client, "agent-leads", { agent_id: "agent-1" });
        assert.match(text(result), /^Say: "The last run found 0 of the 25 people asked for\. The search ran out of new people who match\."\nThen offer these/);
        assert.match(result.content[1].text, /^Nobody found\.\nHow to do the choice they pick \(for you; never say it\): 1: agent-lead-update with pause true; free, no yes needed; 2: .*; 3: agent-lead-propose\.\n\n\{/);
    });
});

test("the list of lead agents names the agent whose run found fewer people", async () => {
    const { client: agents } = fakeAgents({
        "PAGE /agents": [
            { ...AGENT, status: "idle", last_run: run("budget_used", 9) },
            { ...AGENT, id: "agent-2", name: "Berlin designers", status: "idle", last_run: run("enough_found", 25) },
        ],
        "PAGE /contacts": { items: [LEAD], total: 9 },
    });
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-lead-agents");
        // What the assistant is told, before the data: in short, with agent_id for why and what to offer (round 7).
        const said = text(result).slice(0, text(result).indexOf("\n\n{"));
        assert.match(said, /\nFound fewer than asked \(why, and what to offer: agent-lead-agents with its agent_id\): "Austin restaurant owners": found 9 of 25, budget used\.$/);
        // Not the agent that found everyone (it is named only in the list of agents not paused).
        assert.equal(said.includes('"Berlin designers": found'), false);
        assert.match(said, /Not paused \(2\): "Austin restaurant owners" .*"Berlin designers"/);
        assert.equal(data(result).lead_agents[1].last_run, "found 25 of 25");
        // The state carries the same last run.
        const state = data(await call(client, "agent-start", { agent: "sales" })).state;
        // In the state, the last run in a few words (its detail: agent-lead-agents).
        assert.equal(state.lead_agents[0].last_run, "found 9 of 25, budget used");
    });
});

test("the playbook tells what to do when a run found fewer people", async () => {
    const { SALES_PLAYBOOK } = await import("../build/agents/sales.js");
    assert.match(SALES_PLAYBOOK, /Fewer found than asked: say why in plain words from last_run\./);
    // The offers come from the run itself (last_run.offer), fitted to the agent: E2E 12-01 offered "widen the place" to a worldwide agent.
    assert.match(SALES_PLAYBOOK, /Offer what last_run\.offer lists, in its order, the first one first; your ideas after\./);
});

test("a lead's reason says \"ideal customer\", never the jargon ICP, wherever it is shown", async () => {
    const jargon = "Strong ICP match: icp-fit owner; ICPs like this book by phone. Topicpage and icp_score stay.";
    const plain = "Strong ideal customer match: ideal customer-fit owner; ideal customers like this book by phone. Topicpage and icp_score stay.";
    const lead = { ...LEAD, why: jargon, fit: { profile_fit: ["Fits the ICP"], buying_triggers: [], concerns: ["Icp unclear"] } };
    const { client: agents } = fakeAgents({
        "PAGE /contacts": { items: [lead], total: 1 },
        "GET /contact-groups": [],
        "PAGE /campaigns": [{ id: "camp-1", name: "Austin", status: "running" }],
        "GET /conversations": [
            { id: "conv-1", platform: "email", contact: { ...lead, email: "ana@example-bistro.com" }, last_message: { body: "Tell me more", created_at: "2026-11-24T09:00:00Z" } },
        ],
        "GET /inbox-automation/candidates": [],
    });
    await withServer(agents, async (client) => {
        const leads = await call(client, "agent-leads", { agent_id: "agent-1" });
        assert.equal(data(leads).people[0].why, plain);
        assert.deepEqual(data(leads).people[0].fits_because, ["Fits the ideal customer"]);
        assert.deepEqual(data(leads).people[0].unsure_about, ["Ideal customer unclear"]);
        assert.match(data(leads).table_markdown, /\| Strong ideal customer match: ideal customer-fit owner; ideal customers like this/);
        assert.equal(/\bICP\b/i.test(data(leads).table_markdown), false);

        const contacts = await call(client, "agent-contacts");
        assert.equal(data(contacts).people[0].why, plain);

        const replies = await call(client, "agent-replies");
        assert.equal(data(replies).replies[0].why_they_fit, plain);

        for (const result of [leads, contacts, replies]) assert.equal(/\bICPs?\b/i.test(text(result)), false);
    });
    const { leadsTable, plainWords } = await import("../build/agents-tools.js");
    assert.match(leadsTable([{ name: "Ana", why: "Great ICP" }]), /\| Great ideal customer \|/);
    assert.equal(plainWords("ICP fit. Not the ICP? icps here!"), "Ideal customer fit. Not the ideal customer? Ideal customers here!");
    assert.equal(plainWords(null), null);
});

test("agent-leads adds Source and Found when the people have them: the page they were found on and the day", async () => {
    const found = {
        ...LEAD,
        created_at: "2026-11-20T09:30:00Z",
        // Its own profile is not a source worth a column; the article is.
        source_urls: [{ url: "https://example-bistro.com/" }, { url: "https://www.techcrunch.com/2026/11/bistro-raises", text: UPSTREAM }],
    };
    const ownOnly = { ...LEAD, id: "c-2", name: "Bo", created_at: "not a date", source_urls: [{ url: "https://example-bistro.com" }, { url: "http://plain.example/x" }] };
    const { client: agents } = fakeAgents({ "PAGE /contacts": { items: [found, ownOnly], total: 2 } });
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-leads", { agent_id: "agent-1" });
        const [first, second] = data(result).people;
        assert.equal(first.source_url, "https://www.techcrunch.com/2026/11/bistro-raises");
        assert.equal(first.found_at, "2026-11-20");
        assert.equal(second.source_url, null);
        assert.equal(second.found_at, null);
        const rows = data(result).table_markdown.split("\n");
        assert.equal(rows[0], "| # | Name | Role | Place | Fit | Why they fit | Reach | Source | Found |");
        assert.equal(rows[1], "|---|---|---|---|---|---|---|---|---|");
        assert.ok(rows[2].endsWith("| [techcrunch.com](https://www.techcrunch.com/2026/11/bistro-raises) | 2026-11-20 |"), rows[2]);
        assert.ok(rows[3].endsWith("| — | — |"), rows[3]);
        for (const row of rows) assert.equal(row.split("|").length, 11, row);
        assert.equal(text(result).includes(UPSTREAM), false);
    });
    // Only the column that is known.
    const { leadsTable } = await import("../build/agents-tools.js");
    assert.equal(leadsTable([{ name: "Ana", found_at: "2026-11-21" }]).split("\n")[0], "| # | Name | Role | Place | Fit | Why they fit | Reach | Found |");
    assert.equal(leadsTable([{ name: "Ana", source_url: "https://news.example/a(b)" }]).split("\n")[2], "| 1 | Ana | — | — | — | — | — | [news.example](https://news.example/a%28b%29) |");
});

// Round 9, decision 1: a run that finds few people keeps searching up to its most
// (people per run times the price); the person pays for the people found, or for
// the search itself when that cost more, never more than the most.

test("what a lead agent run may cost is said the same way everywhere", async () => {
    const { leadRunCostRule } = await import("../build/agents-tools.js");
    assert.equal(leadRunCostRule(1.25), "Up to $1.25 a run: you pay for the people found, or for the search itself when few match, never more than $1.25.");

    const { client: agents } = fakeAgents({ "GET /onboarding/readiness": READINESS, "POST /agents": { ...AGENT, run_id: "run-1" } });
    await withServer(agents, async (client) => {
        const result = await createLead(client, {
            name: "Austin restaurant owners",
            ideal_customer: "Owners of independent sit-down restaurants in Austin that take reservations.",
            person_picked_source: true,
            criteria: ["Must-have: independent restaurant in Austin", "Exclude: chains"],
            source: "company",
            people_per_run: 25,
            run: "repeat",
            monthly_spend_limit_usd: 5,
            person_said_yes: true,
        });
        const rule = "Up to $2.25 a run: you pay for the people found, or for the search itself when few match, never more than $2.25.";
        assert.equal(data(result).most_per_run_usd, 2.25);
        assert.equal(data(result).cost_rule, rule);
        assert.ok(text(result).includes(`What each run costs: ${rule}`));
    });

    // The state: the rule for the assistant, and each lead agent's own most.
    const state = fakeAgents({ "GET /onboarding/readiness": READINESS, "PAGE /agents": [AGENT], "PAGE /contacts": { items: [LEAD], total: 18 } });
    await withServer(state.client, async (client) => {
        const out = data(await call(client, "agent-start", { agent: "sales" })).state;
        assert.match(out.lead_agent_rules.cost_per_run, /a run that finds nobody can still cost money/);
        assert.match(out.lead_agent_rules.cost_per_run, /"up to \$X a run: you pay for the people found, or for the search itself when few match, never more than \$X"/);
        assert.deepEqual(
            { price: out.sources.find((source) => source.source === "company").price_per_person_usd, most: out.lead_agents[0].most_per_run_usd },
            { price: 0.09, most: 2.25 }
        );
    });

    // Every yes the tools ask for names what a run can cost, and no text says only people are charged.
    await withServer(fakeAgents().client, async (client) => {
        const { tools } = await client.listTools();
        const lead = tools.filter((tool) => tool.name.startsWith("agent-lead"));
        for (const name of ["agent-lead-create", "agent-lead-run", "agent-lead-update"]) {
            const tool = lead.find((entry) => entry.name === name);
            assert.match(tool.description, /for the search itself when few match/, name);
        }
        for (const tool of tools) assert.equal(/only the people found are charged|only people delivered are charged/i.test(tool.description), false, tool.name);
        for (const [name, args] of [["agent-lead-update", { agent_id: "agent-1", people_per_run: 50 }]]) {
            const refused = await call(client, name, args);
            assert.equal(refused.isError, true, name);
            assert.match(text(refused), /up to \$X a run: you pay for the people found, or for the search itself when few match, never more than \$X/, name);
        }
    });
    // agent-lead-create's proposal says the same, with the numbers.
    await withServer(fakeAgents({ "GET /onboarding/readiness": READINESS }).client, async (client) => {
        const proposal = await call(client, "agent-lead-create", { person_picked_source: true, name: "a", ideal_customer: "Owners of shops in Austin.", criteria: ["Must-have: a shop", "Exclude: chains"], source: "x", people_per_run: 5, run: "repeat", monthly_spend_limit_usd: 5 });
        assert.match(data(proposal).proposal_markdown, /- Price: \$0\.04 per person found; up to \$0\.20 a run: you pay for the people found, or for the search itself when few match, never more than \$0\.20\./);
    });
    const { SALES_PLAYBOOK } = await import("../build/agents/sales.js");
    assert.equal(/only the people found are charged/i.test(SALES_PLAYBOOK), false);
});

test("a run's summary says what it cost: the people found, or the search itself when few matched", async () => {
    const { describeLastRun } = await import("../build/agents-tools.js");
    const finished = (extra) => describeLastRun({ ...run("budget_used", 2), ...extra });

    const search = finished({ cost_cap_usd: 1.25, charged_usd: 1.25, search_charge_usd: 1.15 });
    assert.deepEqual({ cap: search.cost_cap_usd, charged: search.charged_usd, search: search.search_charge_usd }, { cap: 1.25, charged: 1.25, search: 1.15 });
    // B12: charged is everything; the people's part is charged minus the search's part.
    assert.ok(search.says.endsWith(" It cost $1.25: $0.10 for the 2 people found and $1.15 for the search itself, because few matched (never more than $1.25)."), search.says);
    // c21cc183 (run 8de68cca): two people at 5 cents and a 10-cent search charge, $0.20 in all.
    const c21 = describeLastRun({ ...run("no_more_matches", 2), cost_cap_usd: 0.25, charged_usd: 0.2, search_charge_usd: 0.1 });
    assert.ok(c21.says.endsWith(" It cost $0.20: $0.10 for the 2 people found and $0.10 for the search itself, because few matched (never more than $0.25)."), c21.says);
    // All of it for the search: the old sentence.
    const allSearch = finished({ cost_cap_usd: 1.25, charged_usd: 0.6, search_charge_usd: 0.6 });
    assert.ok(allSearch.says.endsWith(" It cost $0.60, for the search itself because few matched (never more than $1.25)."), allSearch.says);

    const nobody = describeLastRun({ ...run("budget_used", 0), cost_cap_usd: 1.25, charged_usd: 0.4, search_charge_usd: 0.4 });
    assert.ok(nobody.says.endsWith(" It cost $0.40, for the search itself because nobody matched (never more than $1.25)."), nobody.says);

    const people = describeLastRun({ ...run("enough_found", 25), cost_cap_usd: 1.25, charged_usd: 1.25, search_charge_usd: 0 });
    assert.equal(people.says, "The last run found 25 of the 25 people asked for. It found everyone it was asked for. It cost $1.25, for the people found (never more than $1.25).");

    const free = describeLastRun({ ...run("no_more_matches", 0), cost_cap_usd: 1.25, charged_usd: 0, search_charge_usd: 0 });
    assert.ok(free.says.endsWith(" It cost nothing."), free.says);

    const going = describeLastRun({ ...run(null, 3, 25, "running"), cost_cap_usd: 1.25, charged_usd: 0.15, search_charge_usd: null });
    assert.equal(going.says, "This run has found 3 of the 25 people asked for so far. It has checked 400 people so far. So far it cost $0.15; this run costs at most $1.25.");

    // From before the rule (or an older service): no cost fields, no cost sentence.
    const older = describeLastRun(run("budget_used", 12));
    assert.deepEqual({ cap: older.cost_cap_usd, charged: older.charged_usd, search: older.search_charge_usd }, { cap: null, charged: null, search: null });
    assert.equal(older.says, "The last run found 12 of the 25 people asked for. It stopped early: only 12 of the 400 people it checked passed every must-have before the search reached the most this run may cost (or the agent's monthly limit or the balance lowered that).");
    // A cost the service did not send as a number is not shown.
    assert.equal(finished({ charged_usd: "lots" }).charged_usd, null);

    // agent-lead-agents shows it in what it tells the assistant.
    const { client: agents } = fakeAgents({
        "GET /agents/agent-1": { ...AGENT, status: "idle", last_run: { ...run("budget_used", 2), cost_cap_usd: 2.25, charged_usd: 0.6, search_charge_usd: 0.42 } },
        "PAGE /contacts": { items: [LEAD], total: 2 },
    });
    await withServer(agents, async (client) => {
        const said = text(await call(client, "agent-lead-agents", { agent_id: "agent-1" }));
        assert.match(said, /It cost \$0\.60: \$0\.18 for the 2 people found and \$0\.42 for the search itself, because few matched \(never more than \$2\.25\)\."\nThen offer these as numbered choices/);
    });
});

test("a run that found fewer says which criteria left most people out", async () => {
    const { describeLastRun } = await import("../build/agents-tools.js");
    const run = describeLastRun({
        status: "completed",
        requested: 5,
        found: 0,
        profiles_checked: 123,
        stopped_because: "budget_used",
        cost_cap_usd: 0.45,
        charged_usd: 0.45,
        search_charge_usd: 0.45,
        rejections: [
            { criterion: "Must-have: An independent restaurant group based in Texas with 3 to 10 locations, shown on its website.", count: 118 },
            { criterion: "A named owner, founder or other leader to write to", count: 4 },
            { criterion: "", count: 9 },
        ],
    });
    assert.equal(run.rejections.length, 2);
    assert.match(run.says, /Most were left out by: "Must-have: An independent restaurant group based in Texas with 3 to 10 locations, shown on its website\." \(118\), then "A named owner, founder or other leader to write to" \(4\)\./);
    // A run that found everyone it was asked for needs no such line.
    const full = describeLastRun({ status: "completed", requested: 5, found: 5, stopped_because: "enough_found", rejections: [{ criterion: "x", count: 3 }] });
    assert.doesNotMatch(full.says, /left out/);
});

test("an empty balance: a new agent, a run and a resume say the search stopped and give the top-up link", async () => {
    const TOPUP = "https://console.desearch.ai/billing";
    const stoppedNow = { status: "failed", started_at: new Date().toISOString(), finished_at: new Date().toISOString(), requested: 25, found: 0, stopped_because: "balance_too_low", charged_usd: 0 };
    const PLAN = {
        name: "Austin restaurant owners",
        ideal_customer: "Owners of independent sit-down restaurants in Austin that take reservations.",
        person_picked_source: true,
        criteria: ["Must-have: independent restaurant in Austin", "Exclude: chains"],
        source: "company",
        run: "repeat",
        monthly_spend_limit_usd: 5,
        person_said_yes: true,
    };

    const created = fakeAgents({
        "GET /onboarding/readiness": READINESS,
        "POST /agents": { ...AGENT, id: "agent-1", run_id: "run-1" },
        "GET /agents/agent-1": { ...AGENT, status: "idle", blocked_reason: "insufficient_credits", last_run: stoppedNow },
    });
    await withServer(created.client, async (client) => {
        const result = await createLead(client, PLAN);
        assert.equal(result.isError, undefined);
        assert.match(text(result), /^The lead agent is saved, but it is not finding anyone\. The search stopped at once because the Desearch balance is too low/);
        assert.equal(text(result).includes("finding people now"), false);
        assert.equal(text(result).includes(TOPUP), true);
        assert.match(text(result), /nothing was charged/);
        assert.deepEqual(
            { id: data(result).agent_id, finding: data(result).finding_now, why: data(result).stopped_because, topup: data(result).topup_url },
            { id: "agent-1", finding: false, why: "balance_too_low", topup: TOPUP }
        );
    });

    const ran = fakeAgents({
        "GET /agents/agent-1": { ...AGENT, status: "idle", blocked_reason: "insufficient_credits", last_run: stoppedNow },
        "GET /onboarding/readiness": READINESS,
        "POST /agents/agent-1/run": { id: "run-2", status: "queued" },
    });
    await withServer(ran.client, async (client) => {
        const result = await runNow(client, "agent-1");
        assert.match(text(result), /^Find more: not finding anyone\./);
        assert.equal(text(result).includes(TOPUP), true);
        assert.equal(data(result).stopped_because, "balance_too_low");
    });

    // A stop for money from an earlier run is not this start's: the new search is running.
    const earlier = { ...stoppedNow, started_at: "2026-11-20T09:00:00Z", finished_at: "2026-11-20T09:00:01Z" };
    const toppedUp = fakeAgents({
        "GET /agents/agent-1": { ...AGENT, status: "idle", last_run: earlier },
        "GET /onboarding/readiness": READINESS,
        "POST /agents/agent-1/run": { id: "run-3", status: "queued" },
    });
    await withServer(toppedUp.client, async (client) => {
        const result = await runNow(client, "agent-1");
        assert.match(text(result), /^Finding more people now\./);
        assert.equal(data(result).stopped_because, undefined);
    });

    const resumed = fakeAgents({
        "GET /agents/agent-1": { ...AGENT, status: "paused", blocked_reason: "insufficient_credits", last_run: stoppedNow },
        "POST /agents/agent-1/run": { id: "run-4", status: "queued" },
    });
    await withServer(resumed.client, async (client) => {
        const result = await call(client, "agent-lead-update", { agent_id: "agent-1", pause: false, person_said_yes: true });
        assert.match(text(result), /^Resumed, but it is not finding anyone\./);
        assert.equal(text(result).includes("it is finding people now"), false);
        assert.equal(data(result).topup_url, TOPUP);
    });
});

test("agent-lead-agents says a search stopped for an empty balance, with the top-up link first and no pause offer", async () => {
    const stopped = {
        ...AGENT,
        status: "idle",
        blocked_reason: "insufficient_credits",
        last_run: { status: "failed", started_at: "2026-12-01T12:12:06Z", finished_at: "2026-12-01T12:12:07Z", requested: 5, found: 0, stopped_because: "balance_too_low", charged_usd: 0 },
    };
    const { client: agents } = fakeAgents({
        "PAGE /agents": [stopped],
        "GET /agents/agent-1": stopped,
        "PAGE /contacts": { items: [], total: 0 },
    });
    await withServer(agents, async (client) => {
        // The list names it in short; the top-up link comes with the agent itself (round 7: the list is short).
        const listed = data(await call(client, "agent-lead-agents", {})).lead_agents[0];
        assert.equal(listed.state, "stopped: the Desearch balance is too low");
        assert.equal(listed.last_run, "found 0 of 5, $0.00, balance too low");
        const result = await call(client, "agent-lead-agents", { agent_id: AGENT.id });
        const agent = data(result);
        assert.equal(agent.state, "stopped: the Desearch balance is too low");
        assert.equal(agent.last_run.stopped_because, "balance_too_low");
        assert.match(agent.last_run.says, /It stopped because the Desearch balance is too low to pay for a search\. It cost nothing\./);
        assert.deepEqual(agent.last_run.offer, ["Add money to your Desearch balance: https://console.desearch.ai/billing", "Run it again once you have added money."]);
        assert.deepEqual(agent.last_run.offer_actions, [null, "agent-lead-run, after the person's yes to the cost"]);
        assert.match(text(result), /1\. Add money to your Desearch balance: https:\/\/console\.desearch\.ai\/billing/);
        assert.equal(text(result).includes("insufficient"), false);
    });
});
