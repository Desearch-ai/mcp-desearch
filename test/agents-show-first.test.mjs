import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AgentsError } from "../build/agents-client.js";
import { createDesearchMcpServer } from "./helpers/standard-server.mjs";
import { data, allParts } from "./result-data.mjs";

// Chat option B, "show first" (12-02): one question at most (the place), one confirm with the price, a one-off
// run, the people with why each fits and "from N checked, $X", then keep finding (weekly, under a monthly limit),
// writing to them, or both.

function fakeAgents(answers = {}) {
    const calls = [];
    const answer = (method, path, body) => {
        const key = `${method} ${path}`;
        const found = answers[key];
        if (found instanceof Error) throw found;
        return typeof found === "function" ? found(body) : (found ?? {});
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
                return answer("POST", path, body);
            },
            patch: async (path, body) => {
                calls.push({ method: "PATCH", path, body });
                return answer("PATCH", path, body);
            },
            delete: async (path) => answer("DELETE", path),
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
    const client = new Client({ name: "show-first", version: "0.0.1" });
    try {
        await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
        await fn(client);
    } finally {
        await client.close();
        await server.close();
    }
}

const call = (client, name, args = {}) => client.callTool({ name, arguments: args });
const first = (result) => result.content[0].text;
const posts = (calls) => calls.filter((entry) => entry.method === "POST" || entry.method === "PATCH");

const READINESS = {
    billing: { sending_allowed: true, blocked_reason: null },
    lead_prices_usd: { linkedin: 0.05, x: 0.04, company: 0.09, youtube: 0.05, tiktok: 0.05 },
    counts: { contacts: 0, draft_campaigns: 0 },
};

const ASK = "I need more restaurants to sign up for TableNest. Find me customers in Dallas, Texas.";

const PLAN = {
    name: "Dallas independent restaurants",
    ideal_customer: "Owners and managers of independent sit-down restaurants in Dallas that take bookings by phone.",
    who: "Owners and managers of independent restaurants",
    criteria: ["Must-have: an independent restaurant", "Must-have: in Dallas, Texas", "Evidence: takes bookings by phone"],
    source: "company",
    person_asked: ASK,
    filters: { places: ["Dallas, Texas"] },
};

const PEOPLE = [
    ["Ana Lopez", "Owner", "Casa Verde", "Takes bookings by phone only."],
    ["James Carter", "Owner", "Oakfield Grill", "Phone only, no online booking."],
    ["Priya Shah", "GM", "Blue Fig Bistro", "No online booking on its site."],
    ["Tom Nguyen", "Co-owner", "Nori House", "Bookings by phone."],
    ["Leah Brooks", "Owner", "Lone Star Smokehouse", "Phone only."],
].map(([name, position, company, why], index) => ({
    id: `c-${index + 1}`,
    agent_id: "agent-9",
    contact_group_id: "group-9",
    platform: "company",
    name,
    position,
    company,
    location: "Dallas, US",
    email: `owner${index + 1}@example.com`,
    score: 90 - index,
    why,
}));

const DONE_RUN = {
    status: "completed",
    started_at: "2026-12-02T12:00:00Z",
    finished_at: "2026-12-02T12:05:00Z",
    requested: 5,
    found: 5,
    profiles_checked: 89,
    stopped_because: "enough_found",
    cost_cap_usd: 0.45,
    charged_usd: 0.45,
    search_charge_usd: 0,
};

const ONE_OFF = { id: "agent-9", name: PLAN.name, status: "paused", discovery_platforms: ["company"], leads_per_run: 5, run_interval_minutes: 10080, last_run: DONE_RUN };

test("propose run once: one confirm line with the price, and only the place asked when the ask names none", async () => {
    const { client: agents, calls } = fakeAgents({ "GET /onboarding/readiness": READINESS });
    await withServer(agents, async (client) => {
        const proposed = await call(client, "agent-lead-propose", PLAN);
        assert.equal(proposed.isError, undefined);
        assert.equal(first(proposed), 'Say: "I\'ll look for owners and managers of independent restaurants in Dallas, Texas. Finding 5 costs at most $0.45. Go?"');
        assert.equal(data(proposed).run, "once");
        assert.equal(data(proposed).monthly_spend_limit_usd, null);
        assert.match(data(proposed).proposal_token, /\S/);

        // No place in the ask: nothing proposed, the one question to ask.
        const noPlace = await call(client, "agent-lead-propose", { ...PLAN, person_asked: "Find me restaurant customers", filters: undefined });
        assert.equal(first(noPlace), 'Say: "Which city or state should I look in?"');
        assert.equal(data(noPlace).needs, "place");

        // Desearch picks where to look for local businesses: no "How should I find them?", and LinkedIn is refused.
        const linkedin = await call(client, "agent-lead-propose", { ...PLAN, source: "linkedin" });
        assert.equal(linkedin.isError, true);
        assert.match(first(linkedin), /For this ask Desearch looks on Companies: propose again with source "company"/);
        assert.equal(allParts(proposed).includes("How should I find them"), false);
        assert.equal(posts(calls).length, 0);
    });
});

test("create run once: made paused with no run, then one run that stays paused; at most its one run is spent", async () => {
    const { client: agents, calls } = fakeAgents({
        "GET /onboarding/readiness": READINESS,
        "POST /agents": { id: "agent-9", name: PLAN.name, status: "paused" },
        "POST /agents/agent-9/run": { id: "run-9", status: "queued" },
        "GET /agents/agent-9": { ...ONE_OFF, last_run: { status: "running", started_at: new Date().toISOString(), stopped_by_pause: false } },
    });
    await withServer(agents, async (client) => {
        const proposed = await call(client, "agent-lead-propose", PLAN);
        const notYet = await call(client, "agent-lead-create", { ...PLAN, proposal_token: data(proposed).proposal_token });
        assert.equal(notYet.isError, true);
        assert.equal(posts(calls).length, 0);

        const created = await call(client, "agent-lead-create", { ...PLAN, proposal_token: data(proposed).proposal_token, person_said_yes: true });
        assert.equal(created.isError, undefined);
        const [make, run] = posts(calls);
        assert.equal(make.path, "/agents");
        assert.deepEqual(
            { status: make.body.status, auto_run: make.body.auto_run, limit: make.body.monthly_spend_limit_usd, every: make.body.run_interval_minutes, per_run: make.body.leads_per_run },
            // A one-off's limit is the least the service takes ($1), above its one run's most ($0.45).
            { status: "paused", auto_run: false, limit: 1, every: 10080, per_run: 5 }
        );
        assert.equal(run.path, "/agents/agent-9/run");
        assert.deepEqual(run.body, { workspace_id: "ws-1", keep_paused: true });
        assert.match(run.idempotencyKey, /^lead-once-run-/);
        assert.match(first(created), /^Looking once now: up to 5 people, at most \$0\.45 \(about 5 minutes, up to 10\)\. It stays paused after this run/);
        assert.match(first(created), /agent-lead-agents with agent_id "agent-9" and wait_seconds 45/);
        assert.deepEqual({ run: data(created).run, paused: data(created).stays_paused, run_id: data(created).run_id }, { run: "once", paused: true, run_id: "run-9" });
        assert.equal(posts(calls).length, 2);
    });
});

test("agent-lead-agents waits for a one-off run, then points to agent-leads", async () => {
    let reads = 0;
    const { client: agents } = fakeAgents({
        "GET /agents/agent-9": () => {
            reads += 1;
            return reads < 3 ? { ...ONE_OFF, last_run: { status: "running", started_at: "2026-12-02T12:00:00Z", stopped_by_pause: false } } : ONE_OFF;
        },
        "PAGE /contacts": { items: PEOPLE.slice(0, 1), total: 5 },
    });
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-lead-agents", { agent_id: "agent-9", wait_seconds: 45 });
        assert.equal(reads, 3);
        assert.match(first(result), /^The run is done\. Say nothing yet: call agent-leads with agent_id "agent-9"/);
        assert.equal(data(result).run_done, true);
    });
    const going = fakeAgents({
        "GET /agents/agent-9": { ...ONE_OFF, last_run: { status: "running", started_at: "2026-12-02T12:00:00Z", stopped_by_pause: false } },
        "PAGE /contacts": { items: [], total: 0 },
    });
    await withServer(going.client, async (client) => {
        const result = await call(client, "agent-lead-agents", { agent_id: "agent-9", wait_seconds: 45 });
        assert.match(first(result), /^Still finding people \(about 5 minutes, up to 10\)\./);
        assert.equal(data(result).run_done, false);
    });
});

test("agent-leads after a one-off run: the people one line each, from N checked and the cost, then the three choices", async () => {
    const { client: agents } = fakeAgents({ "GET /agents/agent-9": ONE_OFF, "PAGE /contacts": { items: PEOPLE, total: 5 } });
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-leads", { agent_id: "agent-9" });
        assert.equal(
            first(result),
            [
                'Say: "5 found, from 89 checked. $0.45."',
                "Then say these people as they are, one line each (a list, not a table):",
                "- Ana Lopez, Owner, Casa Verde · Takes bookings by phone only.",
                "- James Carter, Owner, Oakfield Grill · Phone only, no online booking.",
                "- Priya Shah, GM, Blue Fig Bistro · No online booking on its site.",
                "- Tom Nguyen, Co-owner, Nori House · Bookings by phone.",
                "- Leah Brooks, Owner, Lone Star Smokehouse · Phone only.",
                'Say: "What next?"',
                "Then offer these as numbered choices, word for word and in this order, and ask which one:",
                // $0.45 a run x 52/12 runs a month = $1.95: $2, as on the design.
                "1. Keep finding new ones every week, up to $2 a month",
                "2. Write to these 5",
                "3. Both",
            ].join("\n")
        );
        const keep = data(result).keep_finding;
        assert.deepEqual({ repeat: keep.repeat, limit: keep.monthly_spend_limit_usd }, { repeat: "weekly", limit: 2 });
        assert.match(keep.keep_token, /^keep-/);
        assert.match(allParts(result), /1: agent-keep-finding with agent_id "agent-9", repeat "weekly", monthly_spend_limit_usd 2, keep_token "keep-/);
        assert.match(allParts(result), /2: Write to people with list_id "group-9" \(a channel they named with their pick is their channel/);
    });

    // A repeating agent's people (not paused) still come as the table.
    const repeating = fakeAgents({ "GET /agents/agent-9": { ...ONE_OFF, status: "idle" }, "PAGE /contacts": { items: PEOPLE, total: 5 } });
    await withServer(repeating.client, async (client) => {
        const result = await call(client, "agent-leads", { agent_id: "agent-9" });
        assert.match(first(result), /^Show the person this table exactly as it is/);
        assert.equal(data(result).keep_finding, undefined);
    });
});

test("agent-keep-finding: the pick with its token turns the agent weekly under its limit; anything else changes nothing", async () => {
    const leads = fakeAgents({ "GET /agents/agent-9": ONE_OFF, "PAGE /contacts": { items: PEOPLE, total: 5 } });
    let token = null;
    await withServer(leads.client, async (client) => {
        token = data(await call(client, "agent-leads", { agent_id: "agent-9" })).keep_finding.keep_token;
    });

    const keep = { repeat: "weekly", next_run_at: "2026-12-09T12:00:00.000Z", run_in_progress: false, suggested_monthly_limit_usd: 2, spent_this_month_usd: 0.45, left_this_month_usd: 1.55, people_per_run: 5, price_per_person_usd: 0.09, most_per_run_usd: 0.45 };
    const { client: agents, calls } = fakeAgents({
        "POST /agents/agent-9/keep-finding": (body) => ({ agent: { ...ONE_OFF, status: body.dry_run ? "paused" : "idle" }, keep_finding: { ...keep, monthly_spend_limit_usd: body.monthly_spend_limit_usd ?? 2, dry_run: body.dry_run === true } }),
    });
    await withServer(agents, async (client) => {
        // No token: a dry run, and the confirm to say.
        const ask = await call(client, "agent-keep-finding", { agent_id: "agent-9" });
        assert.equal(first(ask), 'Say: "Keep finding new ones every week, up to $2 a month. Go?"');
        assert.equal(data(ask).changed, false);
        assert.equal(data(ask).keep_token, token);
        // Another limit than the one the person saw: a dry run with it, nothing changed.
        const other = await call(client, "agent-keep-finding", { agent_id: "agent-9", monthly_spend_limit_usd: 5, keep_token: token, person_said_yes: true });
        assert.equal(first(other), 'Say: "Keep finding new ones every week, up to $5 a month. Go?"');
        assert.equal(calls.every((entry) => entry.body.dry_run === true), true);

        const done = await call(client, "agent-keep-finding", { agent_id: "agent-9", repeat: "weekly", monthly_spend_limit_usd: 2, keep_token: token, person_said_yes: true });
        assert.equal(first(done), 'Say: "Done. New ones every week, and it stops at $2 a month."');
        const set = calls.at(-1);
        assert.deepEqual(set.body, { workspace_id: "ws-1", repeat: "weekly", monthly_spend_limit_usd: 2 });
        assert.match(set.idempotencyKey, /^keep-finding-/);
        assert.match(allParts(done), /It looks next on Wed 9 Dec/);
        assert.match(allParts(done), /finds only people not already in the contacts/);
        assert.deepEqual({ changed: data(done).changed, limit: data(done).monthly_spend_limit_usd, left: data(done).left_this_month_usd }, { changed: true, limit: 2, left: 1.55 });
    });

    // A service without the keep-finding route: nothing changed, the agent stays paused.
    const old = fakeAgents({ "POST /agents/agent-9/keep-finding": new AgentsError("not_found", "Not found (not_found)", 404) });
    await withServer(old.client, async (client) => {
        const result = await call(client, "agent-keep-finding", { agent_id: "agent-9", monthly_spend_limit_usd: 2, keep_token: token, person_said_yes: true });
        assert.equal(result.isError, true);
        assert.match(first(result), /cannot set it yet\. Nothing changed: the lead agent stays paused/);
    });
});

test("keep finding's suggested limit is a month of runs in whole dollars, at least $1, as the service computes it", async () => {
    const { keepFindingLimitUsd, keepFindingChoice, dollarsWord } = await import("../build/agents-tools.js");
    assert.equal(keepFindingLimitUsd(0.45, "weekly"), 2);
    assert.equal(keepFindingLimitUsd(0.45, "daily"), 14);
    assert.equal(keepFindingLimitUsd(0.05, "weekly"), 1);
    assert.equal(keepFindingLimitUsd(1.5, "daily"), 45);
    assert.equal(keepFindingChoice("daily", 14), "Keep finding new ones every day, up to $14 a month");
    assert.equal(dollarsWord(1.55), "$1.55");
});
