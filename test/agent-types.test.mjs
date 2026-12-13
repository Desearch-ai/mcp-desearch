import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AgentsError } from "../build/agents-client.js";
import { BACKLINKS_PLAYBOOK } from "../build/agents/backlinks.js";
import { OUTREACH_PLAYBOOK } from "../build/agents/outreach.js";
import { AGENTS } from "../build/agents/index.js";
import { SALES_PLAYBOOK } from "../build/agents/sales.js";
// An agent type's playbook leaves out "what does the person need?" (the type is picked; round 7, size).
const TYPED_BASE = SALES_PLAYBOOK.replace(/\n## First: what does the person need\?[\s\S]*?(?=\n## )/, "");
import { AGENT_TEMPLATES, TEMPLATE_IDS, readTemplate } from "../build/agents/templates.js";
import { createDesearchMcpServer } from "./helpers/standard-server.mjs";
import { data } from "./result-data.mjs";

// Agent types: each is a template (who to look for, where, what to write
// first, how to answer) on top of the Sales or Backlinks playbook.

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
    const client = new Client({ name: "agent-types", version: "0.0.1" });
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

const READINESS = {
    billing: { sending_allowed: true },
    lead_prices_usd: { linkedin: 0.05, x: 0.04, company: 0.09, youtube: 0.05, tiktok: 0.05 },
    counts: { contacts: 0, draft_campaigns: 0 },
};

const builtIn = (id) => AGENT_TEMPLATES.find((template) => template.id === id);

test("the built-in templates: one per agent type, with the service's fields and a short, plain first message", () => {
    assert.deepEqual(AGENT_TEMPLATES.map((template) => template.id), [...TEMPLATE_IDS]);
    assert.deepEqual(AGENTS.filter((agent) => agent.templateId).map((agent) => agent.id), [...TEMPLATE_IDS]);
    for (const template of AGENT_TEMPLATES) {
        assert.deepEqual(Object.keys(template).sort(), [
            "channel", "default_criteria", "first_message", "follow_ups", "id", "ideal_customer_hint", "playbook", "reply_rules", "sort_order", "sources", "summary", "title", "use_when",
        ]);
        const sentences = template.first_message.split(/[.?!](?:\s|$)/).filter((part) => part.trim()).length;
        assert.ok(sentences <= 3, `${template.id}: ${sentences} sentences`);
        for (const text of [template.first_message, ...template.follow_ups.map((step) => step.body)]) {
            for (const [, field] of text.matchAll(/\{\{(\w+)\}\}/g)) {
                assert.ok(["first_name", "name", "position", "location", "opener"].includes(field), `${template.id} uses {{${field}}}`);
            }
        }
        // Each person's own first line opens only the first message, and only where an agent type finds signals.
        for (const step of template.follow_ups) assert.equal(step.body.includes("{{opener}}"), false, template.id);
        assert.equal(template.first_message.includes("{{opener}}"), template.id === "buying-signals", template.id);
        for (const criterion of template.default_criteria) assert.match(criterion, /^(Must-have|Trigger|Evidence|Exclude): /);
        for (const source of template.sources) assert.ok(["linkedin", "x", "company", "youtube", "tiktok"].includes(source));
        assert.equal(template.sources.length === 0, template.playbook === "backlinks", template.id);
        // The service's copy is read field by field; the built-in one reads back as it is.
        assert.deepEqual(readTemplate(template, template.id), template);
    }
    assert.deepEqual(builtIn("creators").sources, ["youtube", "tiktok"]);
});

test("agent-start with an agent type returns the base playbook and the service's template as its own section", async () => {
    const remote = {
        ...builtIn("local-business"),
        ideal_customer_hint: "Dental clinics in Lyon that take bookings by phone only.",
        first_message: "Bonjour {{first_name}}, a quick idea for your clinic.\n\nIt is short.",
        follow_ups: [{ after_days: 2, body: "Any thoughts, {{first_name}}?" }, { after_days: 0, body: "dropped: too soon" }],
        reply_rules: "Answer in French.",
    };
    const { client: agents, calls } = fakeAgents({
        "GET /onboarding/readiness": READINESS,
        "GET /agent-templates": [{ ...builtIn("creators"), title: "Not this one" }, remote],
    });
    await withServer(agents, async (client) => {
        const out = data(await call(client, "agent-start", { agent: "local-business" }));
        assert.equal(out.agent, "local-business");
        assert.equal(out.agent_type, "local-business");
        // The Sales playbook comes first; a pointer to a way this type does not offer (way C, way G) is the tool or nothing.
        const base = TYPED_BASE.slice(0, TYPED_BASE.indexOf("\n## 2.")).split(" (way G)").join("").split(" (way C)").join(" (monitor-estimate, then monitor-create after a yes)");
        assert.ok(out.playbook.startsWith(base), "the Sales playbook comes first");
        assert.doesNotMatch(out.playbook, /\(way [B-DG]\)/);
        assert.equal(out.playbook.includes("## First: what does the person need?"), false);
        // Round 7 (58): the later steps in short, and only the ways its choices offer.
        assert.match(out.playbook, /\n## What next\nClose every answer with one next step from "suggested"/);
        assert.equal(out.playbook.includes("## How it is going"), false);
        assert.equal(out.playbook.includes("\nD. A competitor's crowd"), false);
        assert.match(out.playbook, /\nE\. Companies the person already knows/);
        const section = out.playbook.slice(out.playbook.indexOf("\n## This agent"));
        assert.match(section, /^\n## This agent: Local business agent\n/);
        assert.match(section, /- Who it is for: The person sells to shops, restaurants/);
        // Show first (12-02): Desearch picks where to look, said once; the other ways only when asked.
        assert.match(section, /- How to find people:\n  - Find first \(above\): a lead agent on Companies that looks once \(agent-lead-propose run "once", template_id "local-business"\)\. The other ways in section 2 only when the person asks for one\./);
        assert.match(section, /- Who to look for \(the start of the ideal customer\): Dental clinics in Lyon that take bookings by phone only\./);
        assert.match(section, /  - Must-have: an independent business of the target kind/);
        // One line per field: a line break in the service's text cannot start a heading of its own.
        assert.match(section, /First message, the starting draft \(by email unless .*\): "Bonjour \{\{first_name\}\}, a quick idea for your clinic\. It is short\."/);
        assert.match(section, /Follow-up after 2 days: "Any thoughts, \{\{first_name\}\}\?"/);
        assert.equal(section.includes("dropped: too soon"), false);
        assert.match(section, /- Answers: Answer in French\./);
        assert.equal(section.includes("Not this one"), false);
        assert.ok(out.state, "the state is read too");
        assert.deepEqual(
            calls.filter((entry) => entry.method === "GET").map((entry) => entry.path).sort(),
            ["/agent-templates", "/domains", "/inbox", "/onboarding/readiness", "/usage"]
        );
    });
});

test("agent-start uses the built-in template when the service cannot give one", async () => {
    const cases = [
        new AgentsError("not_found", "Not found (not_found)", 404),
        new AgentsError("unavailable", "Desearch Agents is not available right now. Try again in a moment.", 503),
        [],
        [{ ...builtIn("b2b-sales"), id: "creators-old" }],
        // Not usable: no base playbook, or a sales agent with nowhere to look.
        [{ ...builtIn("creators"), playbook: "growth", ideal_customer_hint: "REMOTE" }],
        [{ ...builtIn("creators"), sources: ["myspace"], ideal_customer_hint: "REMOTE" }],
    ];
    for (const templates of cases) {
        const { client: agents } = fakeAgents({ "GET /onboarding/readiness": READINESS, "GET /agent-templates": templates });
        await withServer(agents, async (client) => {
            const result = await call(client, "agent-start", { agent: "creators" });
            assert.notEqual(result.isError, true);
            const playbook = data(result).playbook;
            assert.match(playbook, /## This agent: Creators agent/);
            assert.ok(playbook.includes(builtIn("creators").ideal_customer_hint));
            assert.equal(playbook.includes("REMOTE"), false);
            // Show first (12-02): Desearch picks the type's first source (YouTube); no "How should I find them?".
            assert.match(playbook, /Find first \(above\): a lead agent on YouTube that looks once \(agent-lead-propose run "once", template_id "creators"\)\./);
            assert.match(result.content[0].text, /^## Find first \(a new ask to find people\)\n/);
            assert.match(result.content[0].text, /Desearch looks on YouTube \(/);
            assert.match(result.content[0].text, /agent-lead-propose with run "once", source "youtube", template_id "creators"/);
            assert.equal(result.content.some((part) => part.text.includes("**How should I find them?**")), false);
        });
    }
    // The service's list may also come wrapped.
    const wrapped = fakeAgents({ "GET /agent-templates": { templates: [{ ...builtIn("creators"), reply_rules: "Wrapped rules." }] } });
    await withServer(wrapped.client, async (client) => {
        assert.match(data(await call(client, "agent-start", { agent: "creators" })).playbook, /- Answers: Wrapped rules\./);
    });
});

test("the backlinks agent keeps its own playbook and gets its section, with no lead agent", async () => {
    const { client: agents } = fakeAgents({ "GET /onboarding/readiness": READINESS, "GET /agent-templates": new AgentsError("unavailable", "x", 503) });
    await withServer(agents, async (client) => {
        const out = data(await call(client, "agent-start", { agent: "backlinks" }));
        assert.ok(out.playbook.startsWith(BACKLINKS_PLAYBOOK));
        assert.match(out.playbook, /## This agent: Backlinks agent/);
        assert.match(out.playbook, /search-api, then company-enrich\); no lead agent/);
        assert.equal(out.playbook.includes("template_id"), false);
    });
});

test("the Outreach agent writes to people the person has: its own playbook, no template, no lead agent", async () => {
    const { client: agents, calls } = fakeAgents({ "GET /onboarding/readiness": READINESS });
    await withServer(agents, async (client) => {
        const out = data(await call(client, "agent-start", { agent: "outreach" }));
        assert.equal(out.agent, "outreach");
        assert.equal(out.title, "Outreach agent");
        assert.equal(out.playbook, OUTREACH_PLAYBOOK);
        assert.equal("agent_type" in out, false);
        assert.equal(calls.some((entry) => entry.path === "/agent-templates"), false);
        const offered = new Set((await client.listTools()).tools.map((tool) => tool.name));
        for (const [name] of out.playbook.matchAll(/\b(agent-[a-z-]+|company-enrich|search-api)\b/g)) assert.ok(offered.has(name), `outreach names ${name}`);
        // It finds nobody new: it never creates a lead agent or runs a search for people.
        assert.doesNotMatch(out.playbook, /agent-lead-create|people-search|company-search/);
        assert.match(out.playbook, /agent-import-link/);
        assert.match(out.playbook, /agent-start with agent sales/);
        const listed = data(await call(client, "agent-start", {})).agents.map((entry) => entry.agent);
        assert.deepEqual(listed.slice(0, 2), ["sales", "outreach"]);
    });
});

test("the Sales agent stays the general one: no template is read", async () => {
    const { client: agents, calls } = fakeAgents({ "GET /onboarding/readiness": READINESS });
    await withServer(agents, async (client) => {
        const out = data(await call(client, "agent-start", { agent: "sales" }));
        assert.equal(out.playbook, SALES_PLAYBOOK);
        assert.equal("agent_type" in out, false);
        assert.equal(calls.some((entry) => entry.path === "/agent-templates"), false);
    });
});

test("every generated playbook names only tools the server offers and stays a readable size", async () => {
    const { client: agents } = fakeAgents({ "GET /agent-templates": [] });
    await withServer(agents, async (client) => {
        const offered = new Set((await client.listTools()).tools.map((tool) => tool.name));
        for (const id of TEMPLATE_IDS) {
            const playbook = data(await call(client, "agent-start", { agent: id })).playbook;
            // agent-start sends the playbook once, as text (round 5): it was in the text and the structured result.
            assert.ok(playbook.length < 20500, `${id}: ${playbook.length}`);
            for (const [name] of playbook.matchAll(/\b(agent-[a-z-]+|company-enrich|search-api)\b/g)) assert.ok(offered.has(name), `${id} names ${name}`);
        }
    });
});

test("agent-lead-create passes the agent type through", async () => {
    const { client: agents, calls } = fakeAgents({
        "GET /onboarding/readiness": READINESS,
        "POST /agents": { id: "agent-7", name: "Lyon clinics", template_id: "local-business" },
    });
    const plan = {
        name: "Lyon clinics",
        ideal_customer: "Dental clinics in Lyon that take bookings by phone only.",
        person_picked_source: true,
        criteria: ["Must-have: a dental clinic in Lyon", "Exclude: chains"],
        source: "company",
        run: "repeat",
        monthly_spend_limit_usd: 5,
        person_said_yes: true,
    };
    await withServer(agents, async (client) => {
        const created = await createLead(client, { ...plan, template_id: "local-business" });
        assert.equal(data(created).agent_type, "local-business");
        assert.equal(calls.find((entry) => entry.method === "POST").body.template_id, "local-business");

        const odd = await createLead(client, { ...plan, template_id: "Local Business!" });
        assert.equal(odd.isError, true);
        assert.equal(calls.filter((entry) => entry.method === "POST").length, 1);

        // A one-off (show first) passes it too.
        const once = await createLead(client, { ...plan, run: "once", filters: { places: ["Lyon, France"] }, template_id: "local-business" });
        assert.equal(data(once).agent_type, "local-business");
        const made = calls.filter((entry) => entry.method === "POST" && entry.path === "/agents");
        assert.deepEqual({ type: made.at(-1).body.template_id, status: made.at(-1).body.status }, { type: "local-business", status: "paused" });
    });
});

test("the Outreach starter and one starter per agent type follow the Sales starters", async () => {
    await withServer(fakeAgents().client, async (client) => {
        const { prompts } = await client.listPrompts();
        assert.deepEqual(prompts.map((prompt) => prompt.name), [
            "what-can-desearch-do",
            "find-customers",
            "check-answers",
            "outreach-agent",
            ...TEMPLATE_IDS.map((id) => `${id}-agent`),
        ]);
        const outreach = await client.getPrompt({ name: "outreach-agent" });
        assert.match(outreach.messages[0].content.text, /agent-start with agent outreach/);
        const creators = prompts.find((prompt) => prompt.name === "creators-agent");
        assert.equal(creators.title, "Creators agent");
        const opened = await client.getPrompt({ name: "creators-agent" });
        assert.match(opened.messages[0].content.text, /agent-start with agent creators/);
    });
});

test("the buying-signals agent type: companies with news, reached by email, a first message that opens with each person's own line", async () => {
    const template = builtIn("buying-signals");
    assert.equal(template.playbook, "sales");
    assert.deepEqual(template.sources, ["company", "linkedin"]);
    assert.equal(template.channel, "email");
    assert.ok(template.first_message.startsWith("{{opener}} "), template.first_message);
    assert.match(template.default_criteria[0], /^Must-have: the kind of company, the place and the size/);
    assert.match(template.default_criteria[1], /^Evidence: a funding round, a hiring post for the role the product serves, or a new leader, with a source link from the last 30 days \(preferred\)$/);
    // The service's copy reads the same way.
    assert.equal(readTemplate({ ...template, first_message: "{{opener}} Remote words." }, "buying-signals").first_message, "{{opener}} Remote words.");

    const { client: agents } = fakeAgents({ "GET /onboarding/readiness": READINESS, "GET /agent-templates": [] });
    await withServer(agents, async (client) => {
        const out = data(await call(client, "agent-start", { agent: "buying-signals" }));
        assert.equal(out.agent_type, "buying-signals");
        const section = out.playbook.slice(out.playbook.indexOf("\n## This agent"));
        assert.match(section, /^\n## This agent: Buying signals agent\n/);
        assert.match(section, /template_id "buying-signals"/);
        assert.match(out.playbook, /\nG\. Buying signals/);
        assert.match(section, /First message, the starting draft \(by email unless .*\): "\{\{opener\}\} We help teams like yours/);
        assert.match(section, /\{\{opener\}\} stays too: each person's own first line, from their signal \(Write to people, step 3\), sent with agent-draft-campaign openers\. Find the signals with agent-signals\./);
        // Only the agent type that opens with it says so.
        const b2b = data(await call(client, "agent-start", { agent: "b2b-sales" })).playbook;
        assert.equal(b2b.includes("{{opener}} stays too"), false);

        const listed = await call(client, "agent-start");
        const entry = data(listed).agents.find((agent) => agent.agent === "buying-signals");
        assert.equal(entry.title, "Buying signals agent");
        const start = (await client.listTools()).tools.find((tool) => tool.name === "agent-start");
        assert.match(start.description, /buying-signals \(companies that just raised money, are hiring or got a new leader/);
    });
});

test("the buying-signals starter is the person's own question", async () => {
    await withServer(fakeAgents().client, async (client) => {
        const { prompts } = await client.listPrompts();
        const starter = prompts.find((prompt) => prompt.name === "buying-signals-agent");
        assert.equal(starter.title, "Find accounts with buying signals");
        assert.equal(starter.description, builtIn("buying-signals").summary);
        const opened = await client.getPrompt({ name: "buying-signals-agent" });
        assert.match(opened.messages[0].content.text, /^Which companies I could sell to just raised money, are hiring or got a new leader\? /);
        assert.match(opened.messages[0].content.text, /agent-start with agent buying-signals/);
        // The others keep their agent's title.
        assert.equal(prompts.find((prompt) => prompt.name === "partnerships-agent").title, "Partnerships agent");
    });
});
