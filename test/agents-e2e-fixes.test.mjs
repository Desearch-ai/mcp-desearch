import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { registerAgentTools } from "../build/agents-tools.js";
import { createDesearchMcpServer } from "./helpers/standard-server.mjs";
import { AGENTS } from "../build/agents/index.js";
import { SEARCH_PRICES, priceUsd, upTo } from "../build/search-prices.js";

// What the 12-agent end-to-end test on dev (2026-12-01) found in the MCP, item by
// item (A1-A11 of the fix plan): each test is the failure it saw, then the fix.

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

/** The agent tools on their own, called as the server calls them (no schema defaults applied). */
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

/** The whole server with a fake agents service, for the tools' real input checks. */
async function withServer(agentsClient, fn, desearchClient = {}) {
    const server = createDesearchMcpServer("dsr_test_key", desearchClient, undefined, undefined, undefined, agentsClient);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "e2e-fixes", version: "0.0.1" });
    try {
        await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
        await fn(client);
    } finally {
        await client.close();
        await server.close();
    }
}

const text = (result) => result.content[0].text;
/** agent-start's playbook part (the route choices, and a line to say, come before it). */
const playbookText = (result) => result.content.map((part) => part.text).find((part) => part.startsWith("Follow this playbook"));
const allText = (result) => result.content.map((part) => part.text).join("\n");

const READINESS = {
    billing: { sending_allowed: true, blocked_reason: null },
    lead_prices_usd: { linkedin: 0.05, x: 0.04, company: 0.09, youtube: 0.05, tiktok: 0.05 },
    counts: { contacts: 0, draft_campaigns: 0 },
};

// ---------------------------------------------------------------- A1: prices before a paid call

test("A1: list prices of the searches, as the Console pricing table bills them", () => {
    const of = (tool) => SEARCH_PRICES.find((entry) => entry.tools.includes(tool));
    assert.equal(of("x-search").price, "$0.15 per 1,000 posts");
    assert.equal(of("x-post-replies"), of("x-search"));
    assert.equal(of("x-search").per_call_usd, 0.003);
    assert.equal(of("x-user-posts").price, "$0.15 per 1,000 timeline posts or unique retweeters");
    assert.equal(of("x-user-posts").per_call_usd, 0.009);
    assert.equal(of("x-post-retweeters").per_call, "$0.009/60 posts, $0.003/20 users");
    assert.equal(of("search-api").per_call, "$0.003 a search of 10 results, at most $0.006");
    assert.equal(of("agent-signals").per_call_usd, 0.003);
    assert.equal(of("company-enrich").per_call_usd, 0.05);
    assert.equal(of("fetch").price, "$0.0005 a page ($0.0015 when it needs JavaScript, at most $0.0015 for a PDF)");
    assert.equal(priceUsd(0.015), "$0.015");
    assert.equal(priceUsd(0.05), "$0.05");
    assert.equal(priceUsd(1), "$1.00");
    assert.equal(upTo(17, 0.003), "up to $0.051 for 17 searches");
    assert.equal(upTo(1, 0.05, "domain", "domains"), "up to $0.05 for 1 domain");
});

test("A1: the state the playbook reads has a price for every paid search and the rule to say it first", async () => {
    const agents = fakeAgents({ "GET /onboarding/readiness": READINESS, "PAGE /agents": [], "PAGE /campaigns": [], "GET /usage": { total_usd: 0 } });
    const { handlers } = agentTools(agents.client);
    const result = await handlers["agent-start"]({ agent: "competitor-crowd" });
    const state = data(result).state;
    const tools = state.search_prices.flatMap((entry) => entry.tools.split(", "));
    for (const tool of ["x-search", "x-post-replies", "x-user-posts", "search-api", "company-enrich", "agent-signals"]) {
        assert.ok(tools.includes(tool), `no price for ${tool}`);
    }
    // The playbook points at those prices for the ways that search.
    assert.match(data(result).playbook, /search_prices/);
});

test("A1: the X, search-api and company-enrich tools say their price in their description", async () => {
    await withServer(fakeAgents().client, async (client) => {
        const tools = Object.fromEntries((await client.listTools()).tools.map((tool) => [tool.name, tool.description]));
        for (const name of ["x-search", "x-posts-by-user", "x-user-replies", "x-post-replies",
                            "x-user-posts", "x-post-by-id", "x-posts-by-urls"]) {
            assert.match(tools[name], /\$0\.15 per 1,000 posts/, name);
        }
        assert.match(tools["x-post-retweeters"], /\$0\.15 per 1,000 unique users returned/);
        assert.match(tools["x-trends"], /\$0\.15 per 1,000 trends/);
        assert.match(tools["x-trends"], /30 trends \(\$0\.0045\)/);
        assert.match(tools["search-api"], /\$0\.30 per 1,000 results, 10 to 20 billed a call/);
        assert.match(tools["company-enrich"], /\$0\.05 a company read/);
    });
});

test("A1: the agent-signals dry run gives a price per check and the most it can cost", async () => {
    const { handlers } = agentTools(fakeAgents().client, { webSearch: async () => ({ results: [] }) });
    const dry = await handlers["agent-signals"]({ accounts: ["Harbor Grill", "Lantern Hospitality", "Mesa Group"], kinds: ["funding", "hiring", "expansion"], days: 30, dry_run: true });
    assert.equal(data(dry).searches, 9);
    assert.equal(data(dry).price_usd, 0.003);
    assert.equal(data(dry).max_usd, 0.027);
    assert.match(text(dry), /makes 9 Desearch web searches at \$0\.003 each: up to \$0\.027 in all\./);
    assert.match(text(dry), /Tell the person that price/);
});

// ---------------------------------------------------------------- A2: X results an assistant can read whole

/** A post the way the X search returns it: every media size and entity (one is ~6,700 characters of JSON). */
function fullPost(index) {
    const sizes = Object.fromEntries(["large", "medium", "small", "thumb", "orig"].map((size) => [size, { w: 1080, h: 810, resize: "fit", faces: [{ x: 450, y: 189, w: 120, h: 120 }] }]));
    return {
        user: {
            id: `u${index}`,
            url: `https://x.com/owner${index}`,
            name: `Owner ${index}`,
            username: `owner${index}`,
            created_at: "Sun Dec 14 16:46:36 +0000 2025",
            description: "Chef-owner of a small bistro. Opinions on reservation fees.",
            followers_count: 1200 + index,
            location: "Austin, TX",
            profile_image_url: "https://pbs.twimg.com/profile_images/x_normal.jpg",
            entities: { description: { urls: [] }, url: null },
            professional: { professional_type: "Business", category: [{ id: 714, name: "Restaurant" }] },
        },
        id: `20000000000000${index}`,
        text: `OpenTable charged us another cover fee on a no-show (${index}).`,
        reply_count: 3,
        view_count: 400,
        retweet_count: 1,
        like_count: 9,
        url: `https://x.com/owner${index}/status/20000000000000${index}`,
        created_at: "Fri Nov 27 15:19:03 +0000 2026",
        media: Array.from({ length: 4 }, () => ({ media_url: "https://pbs.twimg.com/media/a.jpg", type: "photo" })),
        entities: { hashtags: [], media: Array.from({ length: 4 }, (_, n) => ({ id_str: `${n}`, display_url: "pic.x.com/a", sizes, features: sizes, original_info: { height: 810, width: 1080, focus_rects: [sizes.large, sizes.small] } })) },
        in_reply_to_screen_name: index % 2 ? "OpenTable" : null,
        is_quote_tweet: false,
    };
}

test("A2: a long X result comes back compact (who, bio, place, text, link, date), with a note; compact false keeps every field", async () => {
    const posts = Array.from({ length: 20 }, (_, index) => fullPost(index));
    assert.ok(JSON.stringify(posts, null, 2).length > 70_000, "the e2e's size");
    const desearch = { xSearch: async () => posts, xPostReplies: async () => posts.slice(0, 2), xUserPosts: async () => ({ user: posts[0].user, tweets: posts, next_cursor: "c2" }) };
    await withServer(fakeAgents().client, async (client) => {
        const auto = await client.callTool({ name: "x-search", arguments: { query: "OpenTable fee" } });
        const compact = JSON.parse(text(auto));
        assert.ok(text(auto).length < 12_000, `${text(auto).length}`);
        assert.deepEqual(compact[1], {
            author: { name: "Owner 1", username: "owner1", url: "https://x.com/owner1", bio: "Chef-owner of a small bistro. Opinions on reservation fees.", location: "Austin, TX", followers: 1201 },
            text: "OpenTable charged us another cover fee on a no-show (1).",
            url: "https://x.com/owner1/status/200000000000001",
            date: "Fri Nov 27 15:19:03 +0000 2026",
            replies: 3,
            reposts: 1,
            likes: 9,
            views: 400,
            in_reply_to: "OpenTable",
        });
        assert.match(auto.content[1].text, /^Shortened to who posted .* Call again with compact false for every field\.$/);

        const full = await client.callTool({ name: "x-search", arguments: { query: "OpenTable fee", compact: false } });
        assert.deepEqual(JSON.parse(text(full)), posts);
        assert.equal(full.content.length, 1);

        // A short result stays as it was; compact true shortens it anyway.
        const short = await client.callTool({ name: "x-post-replies", arguments: { post_id: "1" } });
        assert.deepEqual(JSON.parse(text(short)), posts.slice(0, 2));
        const asked = await client.callTool({ name: "x-post-replies", arguments: { post_id: "1", compact: true } });
        assert.equal(JSON.parse(text(asked))[0].author.username, "owner0");

        // An object keeps its other fields: the timeline's cursor and its user.
        const timeline = JSON.parse(text(await client.callTool({ name: "x-user-posts", arguments: { username: "owner0" } })));
        assert.equal(timeline.next_cursor, "c2");
        assert.equal(timeline.user.username, "owner0");
        assert.equal(timeline.tweets.length, 20);
        assert.equal(timeline.tweets[0].media, undefined);
    }, desearch);
});

// ---------------------------------------------------------------- A3: pausing keeps the last run and says what it stopped

const RUNNING_RUN = { status: "running", started_at: "2026-11-30T21:12:41Z", requested: 5, found: 2, profiles_checked: 9, cost_cap_usd: 0.25, charged_usd: 0.1, search_charge_usd: 0 };

test("A3: pausing a running agent says the search was stopped, keeps last_run and its cost (the service answered last_run null)", async () => {
    const agents = fakeAgents({
        "GET /agents/agent-1": { id: "agent-1", name: "AE Austin", status: "running", discovery_platforms: ["linkedin"], last_run: RUNNING_RUN, last_run_at: null },
        "PATCH /agents/agent-1": { id: "agent-1", name: "AE Austin", status: "paused", discovery_platforms: ["linkedin"], last_run: null },
    });
    const { handlers } = agentTools(agents.client);
    const paused = await handlers["agent-lead-update"]({ agent_id: "agent-1", pause: true });
    assert.equal(paused.isError, undefined);
    // One sentence to say as it is, first (Codex summarised a longer answer and dropped the run and its cost).
    assert.match(allText(paused), /^Say: "Paused\. The search it was running was stopped; the people it found so far stay in its list\. That run found 2 of 5 and has cost \$0\.10 so far\."\nIt finds nobody new and spends nothing until it is resumed\. Its final cost shows in agent-lead-agents in a minute or two\./);
    assert.equal(data(paused).say, "Paused. The search it was running was stopped; the people it found so far stay in its list. That run found 2 of 5 and has cost $0.10 so far.");
    const out = data(paused);
    assert.equal(out.state, "paused (finds nobody new until it is resumed)");
    assert.equal(out.last_run.found, 2);
    assert.equal(out.last_run.charged_usd, 0.1);
    assert.equal(out.stopped_running_search, true);
    assert.equal(out.run_closing, true);
});

test("A3: with the service's own pause answer (stopped_search, run_closed, held_usd) it says the final cost; an idle agent stopped nothing", async () => {
    const closed = { ...RUNNING_RUN, status: "completed", finished_at: "2026-11-30T21:14:00Z", charged_usd: 0.2, held_usd: 0, stopped_by_pause: true, stopped_because: "enough_found", found: 4 };
    const agents = fakeAgents({
        "GET /agents/agent-1": { id: "agent-1", status: "running", last_run: RUNNING_RUN },
        "PATCH /agents/agent-1": { id: "agent-1", status: "paused", last_run: closed, pause: { stopped_search: true, run_closed: true } },
    });
    const said = allText(await agentTools(agents.client).handlers["agent-lead-update"]({ agent_id: "agent-1", pause: true }));
    assert.match(said, /^Say: "Paused\. The search it was running was stopped; the people it found so far stay in its list\. That run found 4 of 5 and cost \$0\.20\."\nIt finds nobody new/);
    assert.doesNotMatch(said, /still closing/);

    const idle = fakeAgents({
        "GET /agents/agent-2": { id: "agent-2", status: "idle", last_run: { ...closed, stopped_by_pause: false } },
        "PATCH /agents/agent-2": { id: "agent-2", status: "paused", last_run: null },
    });
    const quiet = await agentTools(idle.client).handlers["agent-lead-update"]({ agent_id: "agent-2", pause: true });
    assert.match(text(quiet), /^Say: "Paused\. No search was running\. Its last run found 4 of 5 and cost \$0\.20\."/);
    assert.equal(data(quiet).stopped_running_search, false);
    assert.equal(data(quiet).last_run.charged_usd, 0.2);
});

// ---------------------------------------------------------------- A4: a limit over the most is read as the most

test("A4: agent-contacts with limit 100 shows 50 instead of failing (and so do the other list tools)", async () => {
    const agents = fakeAgents({ "PAGE /contacts": { items: [], total: 0 }, "GET /contact-groups": [] });
    await withServer(agents.client, async (client) => {
        const result = await client.callTool({ name: "agent-contacts", arguments: { limit: 100 } });
        assert.equal(result.isError, undefined, text(result));
        assert.equal(agents.calls.find((entry) => entry.path === "/contacts").query.limit, 50);
        const tools = Object.fromEntries((await client.listTools()).tools.map((tool) => [tool.name, tool.inputSchema]));
        assert.equal(tools["agent-contacts"].properties.limit.maximum, undefined);
        assert.match(tools["agent-contacts"].properties.limit.description, /at most 50 \(a larger number is read as 50\)/);
        for (const name of ["agent-leads", "agent-replies", "agent-board"]) assert.equal(tools[name].properties.limit.maximum, undefined, name);
        const leads = await client.callTool({ name: "agent-leads", arguments: { agent_id: "a-1", limit: 80 } });
        assert.equal(leads.isError, undefined, text(leads));
        assert.equal(agents.calls.filter((entry) => entry.path === "/contacts").at(-1).query.limit, 25);
    });
});

// ---------------------------------------------------------------- A5: times said in the campaign's own zone

import { localTime, sendingNow, timeLeft } from "../build/agent-times.js";

test("A5: how long an approval holds, and an instant in a zone, with no UTC math left to the assistant", () => {
    const now = Date.parse("2026-12-01T21:25:07Z") - 24 * 3600_000;
    // The e2e read "2026-12-01T21:25:07Z" as "2 December" and "today": it is 24 hours from the draft.
    assert.equal(timeLeft("2026-12-01T21:25:07Z", now), "in 24 hours");
    assert.equal(timeLeft("2026-12-01T21:25:07Z", Date.parse("2026-12-01T18:05:07Z")), "in 3 hours 20 minutes");
    assert.equal(timeLeft("2026-12-01T21:25:07Z", Date.parse("2026-12-01T21:13:07Z")), "in 12 minutes");
    assert.equal(timeLeft("2026-12-01T21:25:07Z", Date.parse("2026-12-02T00:00:00Z")), "already expired");
    assert.equal(timeLeft("not a time"), null);
    assert.equal(localTime("2026-12-01T21:25:07Z", "America/Chicago"), "Tue 1 Dec, 15:25 (America/Chicago)");
    assert.equal(localTime("2026-12-01T21:25:07Z", "Not/AZone"), "Tue 1 Dec, 21:25 (UTC)");
});

test("A5: sending now, or when the next window starts, by the service's own whole-hour rule", () => {
    const window = { timezone: "America/Chicago", from: "09:00", to: "17:00", sending_days: ["mon", "tue", "wed", "thu", "fri"] };
    // Tue 1 Dec 14:05 in Chicago: inside (the e2e said "the next 09:00-17:00 window" while it was inside it).
    const inside = sendingNow(window, Date.parse("2026-12-01T20:05:00Z"));
    assert.equal(inside.sending_now, true);
    assert.equal(inside.line, "Sending now: it is Tue 1 Dec, 14:05 (America/Chicago), inside the sending hours 09:00–17:00; messages leave in small batches every few minutes.");
    // Tue 21:30 in Chicago: tomorrow at 09:00.
    const evening = sendingNow(window, Date.parse("2026-12-02T03:30:00Z"));
    assert.equal(evening.sending_now, false);
    assert.equal(evening.next_window_local, "Wed 2 Dec at 09:00 (America/Chicago)");
    assert.match(evening.line, /^Not sending right now: it is Tue 1 Dec, 21:30 \(America\/Chicago\), outside the sending hours 09:00–17:00\. The first messages go out tomorrow, Wed 2 Dec at 09:00 \(America\/Chicago\), in about 12 hours\.$/);
    // Friday after hours: Monday, said in days. 16:00-17:00 is inside; 17:00 is not (end hour excluded).
    const friday = sendingNow(window, Date.parse("2026-12-04T23:10:00Z"));
    assert.match(friday.line, /go out on Mon 7 Dec at 09:00 \(America\/Chicago\), in about 3 days\.$/);
    assert.equal(sendingNow(window, Date.parse("2026-12-01T22:59:00Z")).sending_now, true);
    assert.equal(sendingNow(window, Date.parse("2026-12-01T23:00:00Z")).sending_now, false);
    // The service's own in_window_now wins; seven booleans work as days; no zone or hours: nothing to say.
    assert.equal(sendingNow({ ...window, in_window_now: false }, Date.parse("2026-12-01T20:05:00Z")).sending_now, false);
    assert.equal(sendingNow({ ...window, sending_days: [true, false, false, false, false, false, false] }, Date.parse("2026-12-01T20:05:00Z")).next_window_local, "Mon 7 Dec at 09:00 (America/Chicago)");
    assert.equal(sendingNow({ ...window, timezone: null }), null);
});

test("A5: the draft and the preview give approval_expires_in, the expiry in local time and the sending line", async () => {
    const expires = new Date(Date.now() + 24 * 3600_000 + 30_000).toISOString();
    const launch = {
        ready: true,
        blockers: [],
        recipients: 1,
        steps: [{ order: 1, kind: "message", subject: "Hi", body: "Hello", delay_hours: 0 }],
        pace: { daily_cap: 2, days_to_reach_everyone: 1, sending_days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], window: { start: "00:00", end: "23:00" }, timezone: "America/Chicago", in_window_now: true },
        cost: { per_message_usd: 0.01, max_total_usd: 0.03 },
        approval_token: "tok-1",
        approval_expires_at: expires,
    };
    const agents = fakeAgents({ "POST /campaigns/camp-1/preview": { launch } });
    const preview = await agentTools(agents.client).handlers["agent-launch"]({ campaign_id: "camp-1" });
    const out = data(preview);
    assert.equal(out.approval_expires_in, "in 24 hours");
    assert.match(out.approval_expires_local, /^[A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2}, \d{2}:\d{2} \(America\/Chicago\)$/);
    assert.equal(out.sending.sending_now, true);
    assert.match(text(preview), /\nSending now: it is .* \(America\/Chicago\)/);
    assert.match(text(preview), /The person's yes must come within 24 hours \(by [A-Z][a-z]{2} .*\(America\/Chicago\)\); after that, preview it again\. Say these times as they are; do not convert them\./);
});

// ---------------------------------------------------------------- A6: playbook and offer rules

test("A6: each agent type carries its own rules, whichever copy of the template the service sends", async () => {
    const agents = fakeAgents({ "GET /onboarding/readiness": READINESS, "PAGE /agents": [], "PAGE /campaigns": [], "GET /usage": { total_usd: 0 } });
    const { handlers } = agentTools(agents.client);
    const playbook = async (agent) => data(await handlers["agent-start"]({ agent })).playbook;
    assert.match(await playbook("b2b-sales"), /- Rules for this agent type:\n  - A count a site or profile rarely shows \(locations, staff, revenue\) goes in as Evidence \(preferred\), not a Must-have/);
    assert.match(await playbook("local-business"), /The owner's email is Evidence \(preferred\), never a Must-have/);
    const creators = await playbook("creators");
    assert.match(creators, /On TikTok, propose "Must-have: a public business email in the bio" by default/);
    // Round 4 (33): 5 a run for every agent type's first proposal, not only creators (show first, 12-02: a one-off of 5).
    assert.match(creators, /Call agent-lead-propose \(read-only, it creates nothing\) with run "once" and the fields of any lead agent: .*the source and 5 people\./);
    // Round 4 (27): for local business owners, Companies, then the post search only on request; X lead agents only on request.
    // Show first (12-02): Desearch looks on Companies itself (no "How should I find them?"), and the competitor's widget is a must-have.
    assert.match(await playbook("social-listening"), /When the buyer is a local business owner .*Desearch looks on Companies \(source "company"\): businesses of that kind whose own site shows the problem .*Way B \(a few X post searches, priced from search_prices\) only when the person asks for posts\. A lead agent on X only if the person asks/);
    assert.match(await playbook("competitor-crowd"), /When the buyer is a local business .*Desearch looks on Companies \(source "company"\): businesses of that kind whose own site shows the competitor, with "Must-have: its own website books or sells through \[the competitor\] \(its widget, button or links\)", never as Evidence \(that only ranks\)\. Way D only when the person asks for the competitor's crowd\. A lead agent on X only if the person asks/);
    // Round 4 (39): years and seniority ranges are Evidence for recruiting.
    assert.match(await playbook("recruiting"), /- Rules for this agent type:\n  - A skill, industry or field the ask names \("who knows restaurants", "with SaaS experience"\) is a Must-have/);
    assert.match(await playbook("recruiting"), /\n  - Years of experience and a seniority range/);
    // Round 7 (55): who a firm's clients are is Evidence for partnerships.
    assert.match(await playbook("partnerships"), /- Rules for this agent type:\n  - Who a firm's clients are \(case studies, a client portfolio\) is Evidence \(preferred\)/);
});

test("A6: the base playbooks ask before contacts change, sign off by name, claim nothing, and send a test list the first message only", () => {
    const of = (id) => AGENTS.find((agent) => agent.id === id).playbook;
    const sales = of("sales");
    assert.match(sales, /1\. Propose a new lead agent \(change an existing one only when the person asks; an older one for the same ask: mention it in one line, still propose a new one\)\. Call agent-lead-propose \(read-only, it creates nothing\) with run "once"/);
    // Show first (12-02): one confirm with the price; a repeating agent's whole proposal only when the person asks for one.
    assert.match(sales, /2\. Say its Say: line word for word \("I'll look for … Finding 5 costs at most \$0\.45\. Go\?"\), nothing more\./);
    assert.match(sales, /A repeating agent from the start \(run "repeat"\) only when the person asks for one: its proposal is the whole plan \(how often, a monthly limit, what a run costs\), shown as given, then "Start\?"\./);
    assert.match(sales, /Never say or hint that they use or know the product\. Sign off as in How to talk\./);
    assert.match(sales, /agent-contact-update only when the person asks or says yes, never on your own/);
    assert.match(sales, /first message only, unless they want reminders/);
    assert.match(sales, /search X \(x-search, compact true\)/);
    const outreach = of("outreach");
    assert.match(outreach, /A test list gets the first message only: offer that/);
    assert.match(outreach, /Change a contact \(tags, notes, status, list\) only when the person asks or says yes to it\./);
    assert.match(outreach, /Written to yet: from each list's written_to, "—" when a list has none; never guess it/);
    const backlinks = of("backlinks");
    assert.match(backlinks, /1\. Read the author's name on the page \(its byline\) with fetch/);
    assert.match(backlinks, /2\. With a name, always before company-enrich: people-search for that person by name and site/);
    assert.match(backlinks, /Before charging, say each lookup's price, and that a lookup can return only shared inboxes \(info@, support@\)/);
    assert.match(backlinks, /Give the person its list_page link/);
    assert.ok(sales.length < 17000 && outreach.length < 17000 && backlinks.length < 17000);
});

import { describeLastRun, leadsTable, namesPlace } from "../build/agents-tools.js";

test("A6: a run that ran out of people offers what fits the agent: no place to widen for a worldwide X agent, posts instead", () => {
    const worldwide = {
        status: "idle",
        discovery_platforms: ["x"],
        description: "Restaurant owners or co-owners who post on X complaining about reservation fees or no-shows.",
        criteria: ["Must-have: Is a restaurant owner or co-owner, supported by their X profile", "Must-have: posted about the problem in the last weeks", "Exclude: diners, vendors and bots"],
    };
    assert.equal(namesPlace(worldwide), false);
    assert.equal(namesPlace({ description: "Owners of independent restaurants in Austin" }), true);
    assert.equal(namesPlace({ criteria: ["Must-have: located in the target city or region"] }), true);
    const run = { status: "completed", requested: 5, found: 0, profiles_checked: 175, stopped_because: "no_more_matches", charged_usd: 0.18, search_charge_usd: 0.18, rejections: [{ criterion: "Is a restaurant owner or co-owner", count: 173 }] };
    const described = describeLastRun(run, worldwide);
    const offer = described.offer;
    // Round 7 item 24: the person hears the words; the tool call is in offer_actions, never in the offer.
    assert.equal(offer[0], "Pause it, so it does not run again on its schedule and cost money for nobody. Pausing is free.");
    assert.equal(described.offer_actions[0], "agent-lead-update with pause true; free, no yes needed");
    assert.match(offer[1], /^Loosen "Is a restaurant owner or co-owner", the criterion that left most out: drop it, or make it preferred instead of required \(when a profile rarely says it, like years of experience\)/);
    assert.match(offer[2], /^Look for posts instead: a few searches of X posts for the words such people use/);
    assert.equal(described.offer_actions[2], "x-search (price in search_prices), then agent-save-list");
    assert.equal(offer.some((line) => /agent-|x-search|\(preferred\)/.test(line)), false);
    assert.equal(described.offer_actions.length, offer.length);
    assert.equal(offer.some((line) => /Widen the place/.test(line)), false);
    // Paused already: no pause offer. Found some, and most of the cost was the people: no pause offer either.
    assert.equal(describeLastRun(run, { ...worldwide, status: "paused" }).offer[0].startsWith("Pause it"), false);
    assert.equal(describeLastRun({ ...run, found: 2, charged_usd: 0.27, search_charge_usd: 0.09 }, worldwide).offer[0].startsWith("Pause it"), false);
    // Found some, but the search itself was most of the cost: pause first (round 5 item 16).
    assert.match(describeLastRun({ ...run, found: 2 }, worldwide).offer[0], /^Pause it, so it does not run again on its schedule: \$0\.18 of this run's \$0\.18 paid for the search itself/);
});

// ---------------------------------------------------------------- A7: the creators table

test("A7: creators show followers and their city, not an empty Role and a country", () => {
    const creators = [
        { name: "Rosa Diaz", profile_url: "https://www.tiktok.com/@rosa.eats", position: null, company: null, location: "US", city: "Houston", followers: 12601, score: 86, why: "Houston food creator", email: "b@example.com" },
        { name: "Mia K", profile_url: "https://www.tiktok.com/@miaeatshouston", position: null, company: null, location: "US", followers: 67656, score: 83, why: "Houston food reviews" },
    ];
    const table = leadsTable(creators);
    assert.equal(table.split("\n")[0], "| # | Name | Followers | Place | Fit | Why they fit | Reach |");
    assert.match(table, /\| 1 \| \[Rosa Diaz\]\(https:\/\/www\.tiktok\.com\/@rosa\.eats\) \| 12.6k \| Houston, US \| 86 \|/);
    assert.match(table, /\| 2 \| \[Mia K\]\(https:\/\/www\.tiktok\.com\/@miaeatshouston\) \| 67\.7k \| US \| 83 \|/);
    // People with a role keep the Role column.
    assert.equal(leadsTable([{ name: "Ana", position: "Owner", company: "Bistro", location: "Austin, US" }]).split("\n")[0], "| # | Name | Role | Place | Fit | Why they fit | Reach |");
});

// ---------------------------------------------------------------- A8: more than one account can send

test("A8: a draft without account_id is refused while two accounts on the channel can send", async () => {
    const accounts = [
        { id: "mail-1", channel: "email", handle: "hello@other-brand.example", display_name: "Other Brand Team", status: "connected", can_send: true },
        { id: "mail-2", channel: "email", handle: "founder@example.com", display_name: "TableNest", status: "connected", can_send: true },
    ];
    const agents = fakeAgents({ "GET /connected-accounts": { accounts } });
    const draft = await agentTools(agents.client).handlers["agent-draft-campaign"]({ person_saw_messages: true,
        channel: "email",
        name: "Test",
        list_id: "list-1",
        message: "Hello",
        subject: "Hi",
        timezone: "America/Chicago",
        from: "09:00",
        to: "17:00",
        daily_limit: 2,
        weekends: false,
        max_recipients: 100,
        follow_ups: [{ message: "Hi again", after_days: 3 }],
    });
    assert.equal(draft.isError, true);
    assert.match(text(draft), /^Draft campaign: nothing was drafted\. 2 Email accounts can send \(Other Brand Team \(hello@other-brand\.example\), TableNest \(founder@example\.com\)\)\. Ask the person "Which should I send from\?" with those choices, wait for their answer, then draft again with that account_id and person_picked_account true\./);
    assert.equal(agents.calls.some((entry) => entry.method === "POST"), false);
});

// ---------------------------------------------------------------- A9: the saved list's link

test("A9: agent-save-list gives the list's Contacts page (the e2e said only 'it is in your console')", async () => {
    const agents = fakeAgents({ "POST /contacts/bulk": { list_id: "list-9", list: { id: "list-9", name: "Booking fees links", created: true }, total: 1, created: 1, updated: 0, skipped: 0 } });
    const { handlers } = agentTools(agents.client);
    const saved = await handlers["agent-save-list"]({ list_name: "Booking fees links", contacts: [{ email: "editor@site.example", name: "Ed" }], dry_run: false });
    assert.equal(data(saved).list_page, "https://console-dev.desearch.ai/contacts/list-9");
    assert.match(text(saved), /\[Booking fees links in Desearch Contacts\]\(https:\/\/console-dev\.desearch\.ai\/contacts\/list-9\)/);
    const dry = await handlers["agent-save-list"]({ list_name: "Booking fees links", contacts: [{ email: "editor@site.example" }], dry_run: true });
    assert.equal(data(dry).list_page, null);
});

// ---------------------------------------------------------------- A10: a funding filing the news index misses

import { findSignals, readWebHits, signalKinds } from "../build/agent-signals.js";

const FORM_D_WEB = {
    data: [
        { title: "Marlowe's Management Company, LLC Form D Filings", link: "https://filings-a.example/form-d/marlowe-s-management-company-llc", snippet: "Form D Filings Location Houston, TX Industry Group Restaurants Related People R. Marlowe" },
        { title: "Marlowe's Management Company, LLC - $330K sold, Form D filed Nov 2026", link: "https://filings-b.example/issuers/marlowe-s-management-company-llc", snippet: "Marlowe's Management Company, LLC (Houston, TX) filed an initial Form D with the SEC on November 12, 2026, reporting $330,000 sold to 7 investors." },
        { title: "Marlowe's Management Company, LLC raised $330.0K — SEC Form D", link: "https://filings-c.example/funding/marlowe-s", snippet: "Marlowe's Management Company, LLC filed a Form D with the U.S. Securities and Exchange Commission on November 12, 2026, reporting $330,000" },
    ],
    cost_usd: 0.001,
};

test("A10: a Form D reads as funding (the e2e's restaurant group filing was rejected: no 'raises', no 'million')", () => {
    const [undated, filed] = readWebHits(FORM_D_WEB);
    assert.equal(undated.page_date, null);
    assert.equal(filed.page_date, "2026-11-12");
    assert.deepEqual(signalKinds(filed), ["funding"]);
    // A filing named without a sale is not news.
    assert.deepEqual(signalKinds({ title: "What is a Form D?", snippet: "A guide to exempt offerings", url: "https://example.com/form-d" }), []);
});

test("A10: with funding, one web search per account finds its filing: one signal, with the filing's own date", async () => {
    const searched = [];
    const serped = [];
    const found = await findSignals(
        async (body) => (searched.push(body), { results: [], cost_usd: 0.003 }),
        [{ account: "Marlowe's", name: "Marlowe's", domain: null }, { account: "Harbor Grill", name: "Harbor Grill", domain: null }],
        ["funding", "hiring"],
        "2026-11-01",
        async (query) => (serped.push(query), query.includes("Marlowe") ? FORM_D_WEB : { data: [], cost_usd: 0.001 })
    );
    assert.deepEqual(serped, ['"Marlowe\'s" "Form D"', '"Harbor Grill" "Form D"']);
    assert.equal(searched.length, 4);
    assert.equal(found.searches, 4);
    assert.equal(found.filing_checks, 2);
    assert.equal(found.cost_usd, 0.014);
    const marlowes = found.accounts[0].signals;
    assert.equal(marlowes.length, 1);
    assert.deepEqual(
        { kind: marlowes[0].kind, date: marlowes[0].date, from: marlowes[0].date_from, url: marlowes[0].url },
        { kind: "funding", date: "2026-11-12", from: "page", url: "https://filings-b.example/issuers/marlowe-s-management-company-llc" }
    );
    assert.equal(found.counts.funding, 1);
    // Without funding asked, no filing check.
    const hiringOnly = await findSignals(async () => ({ results: [] }), [{ account: "Harbor Grill", name: "Harbor Grill", domain: null }], ["hiring"], "2026-11-01", async () => {
        throw new Error("no filing check without funding");
    });
    assert.equal(hiringOnly.filing_checks, 0);
});

test("A10: the dry run counts the filing checks and their price", async () => {
    const { handlers } = agentTools(fakeAgents().client, { webSearch: async () => ({ results: [] }), webSerp: async () => ({ data: [] }) });
    const dry = await handlers["agent-signals"]({ accounts: ["Marlowe's", "Harbor Grill"], kinds: ["funding", "hiring"], days: 30, dry_run: true });
    assert.equal(data(dry).searches, 4);
    assert.equal(data(dry).filing_checks, 2);
    assert.equal(data(dry).max_usd, 0.014);
    assert.match(text(dry), /makes 4 Desearch web searches at \$0\.003 each and 2 funding filing checks at \$0\.001 each \(a Form D on the web\): up to \$0\.014 in all\./);
});

// ---------------------------------------------------------------- A11: what the engine adds, shown only when it is there

test("A11: agent-status shows each list's written_to as a table, and nothing when the service does not send it", async () => {
    const base = { "GET /onboarding/readiness": READINESS, "PAGE /agents": [], "PAGE /campaigns": [], "GET /usage": { total_usd: 0 } };
    const withWritten = fakeAgents({
        ...base,
        "PAGE /contact-groups": [
            { id: "l-1", name: "TableNest — email test only", contact_count: 1, written_to: { campaigns: 1, people_written: 1, last_sent_at: "2026-11-30T21:15:00Z" } },
            { id: "l-2", name: "Dallas restaurants", contact_count: 5, written_to: { campaigns: 0, people_written: 0, last_sent_at: null } },
        ],
    });
    const status = await agentTools(withWritten.client).handlers["agent-status"]({});
    assert.deepEqual(data(status).lists[0].written_to, { campaigns: 1, people_written: 1, last_sent_at: "2026-11-30T21:15:00Z" });
    assert.equal(
        data(status).lists_table,
        ["| List | People | Written to yet |", "|---|---|---|", "| Dallas restaurants | 5 | Not yet |", "| TableNest — email test only | 1 | Yes: 1 person by 1 campaign, last on 2026-11-30 |"].join("\n")
    );
    const without = fakeAgents({ ...base, "PAGE /contact-groups": [{ id: "l-1", name: "Dallas restaurants", contact_count: 5 }] });
    const plain = await agentTools(without.client).handlers["agent-status"]({});
    assert.equal("written_to" in data(plain).lists[0], false);
    assert.equal("lists_table" in data(plain), false);
    // The first agent-status answer of a server says Agents is in beta first, as its own part.
    assert.equal(text(plain), 'Say: "Agents (beta): results and prices can change."');
    assert.deepEqual(plain.content[1].text.split("\n").slice(0, 2), ["The person's current state.", "1 list in all."]);
});

const WAITING = [
    { id: "conv-x", platform: "x", connected_account_id: "x-acc", contact: { name: "Sam Lee" }, last_message: { direction: "inbound", body: "Got it, thanks.", created_at: "2026-11-30T20:00:00Z" } },
    { id: "conv-m", platform: "email", email_account_id: "mail-1", contact: { email: "sam@example.com" }, last_message: { direction: "inbound", body: "Test reply, please ignore.", created_at: "2026-11-30T19:00:00Z" } },
];

test("A11: agent-replies says why there is no suggested reply: the account's reply mode is off (outreach#1)", async () => {
    const agents = fakeAgents({
        "GET /conversations": WAITING,
        "GET /inbox-automation/candidates": [],
        // Only the other mailbox is in suggest mode; the X account and this mailbox have no setting (off).
        "GET /inbox-automation/policies": [{ account_kind: "email", channel: "email", account_id: "mail-9", enabled: true, mode: "suggest" }],
    });
    const result = await agentTools(agents.client).handlers["agent-replies"]({ limit: 10, campaign_id: "camp-1" });
    assert.deepEqual(data(result).replies.map((reply) => reply.suggestion_missing_reason), ["reply_mode_off", "reply_mode_off"]);
    assert.match(data(result).table_markdown, /\| — \(reply mode is off for this account\) \|/);
    assert.match(text(result), /None has a suggested reply because the account that got them has its reply mode off: Desearch writes suggestions only in suggest mode\. .*agent-reply-suggest, at the suggested-reply price, after a yes/);
});

test("A11: agent-replies takes the service's own suggestion and reason when it sends them", async () => {
    const agents = fakeAgents({
        "GET /conversations": WAITING,
        "GET /inbox-automation/candidates": [],
        "GET /inbox-automation/policies": [],
        "GET /inbox-automation/suggestions": {
            suggestions: [
                { conversation_id: "conv-x", suggested_reply: "Thanks, glad it came through.", suggested_reply_kind: "acknowledgement", suggestion_missing_reason: null },
                { conversation_id: "conv-m", suggested_reply: null, suggestion_missing_reason: "no_reply_needed" },
            ],
        },
    });
    const result = await agentTools(agents.client).handlers["agent-replies"]({ limit: 10, campaign_id: "camp-1" });
    const [x, mail] = data(result).replies;
    assert.equal(x.suggested_reply, "Thanks, glad it came through.");
    assert.equal(x.suggestion_missing_reason, null);
    assert.equal(mail.suggestion_missing_reason, "no_reply_needed");
    assert.match(data(result).table_markdown, /\| — \(Desearch judged it needs no answer\) \|/);
    assert.deepEqual(agents.calls.find((entry) => entry.path === "/inbox-automation/suggestions").query, { workspace_id: "ws-1", conversation_ids: "conv-x,conv-m" });
});

test("A11: agent-reply-suggest writes one now only after a yes to its price, and never sends it", async () => {
    const agents = fakeAgents({
        "POST /inbox-automation/suggest": { conversation_id: "conv-m", suggested_reply: "Thanks for testing!", suggested_reply_kind: "other", suggestion_missing_reason: null, written_now: true, charged_usd: 0.02 },
    });
    const { handlers } = agentTools(agents.client);
    const refused = await handlers["agent-reply-suggest"]({ conversation_id: "conv-m", person_said_yes: false });
    assert.equal(refused.isError, true);
    assert.equal(agents.calls.length, 0);
    const written = await handlers["agent-reply-suggest"]({ conversation_id: "conv-m", person_said_yes: true });
    assert.match(text(written), /^Desearch wrote this suggested reply \(\$0\.02\)\. Show it to the person as it is; send it with agent-reply only after a yes to its exact text\./);
    assert.equal(data(written).suggested_reply, "Thanks for testing!");
    assert.deepEqual(agents.calls[0].body, { workspace_id: "ws-1", conversation_id: "conv-m" });
    assert.equal(agents.calls.some((entry) => /\/reply|\/messages/.test(entry.path)), false);

    // Nothing written: why, in plain words, and that nothing was charged.
    const none = fakeAgents({ "POST /inbox-automation/suggest": { conversation_id: "conv-x", suggested_reply: null, suggestion_missing_reason: "reply_mode_off", not_written_because: "account_disconnected", written_now: false, charged_usd: 0 } });
    const nothing = await agentTools(none.client).handlers["agent-reply-suggest"]({ conversation_id: "conv-x", person_said_yes: true });
    assert.equal(text(nothing).split("\n")[0], "No suggestion was written: the account it came through is disconnected. Nothing was charged. Offer to write a reply yourself.");
    assert.equal(data(nothing).not_written_because, "account_disconnected");
});

import { spendReport } from "../build/agents-tools.js";

test("A11: spend by day and what each day went to, and where the searches are (competitor#5)", () => {
    const report = spendReport({
        month: "2026-12",
        total_usd: 1.11,
        by_kind: [{ kind: "people_found", count: 3, amount_usd: 0.6 }, { kind: "connected_accounts", count: 3, amount_usd: 0.51 }],
        by_agent: [],
        by_day: [
            { date: "2026-11-30", amount_usd: 0.71, by_kind: { people_found: 0.2, connected_accounts: 0.51 } },
            { date: "2026-12-01", amount_usd: 0.4, by_kind: { people_found: 0.4 } },
        ],
        searches_note: "Searches you run yourself (X, web, Reddit and the other search tools) are not in this report.",
        searches_url: "https://console-dev.desearch.ai/logs",
    });
    assert.equal(
        report.day_table,
        ["| Day | Amount | For |", "|---|---|---|", "| 2026-12-01 | $0.40 | People found $0.40 |", "| 2026-11-30 | $0.71 | Connected accounts $0.51, People found $0.20 |"].join("\n")
    );
    assert.equal(report.searches_url, "https://console-dev.desearch.ai/logs");
    assert.equal(report.searches_note, "Searches you run yourself (X, web, Reddit and the other search tools) are not in this report.");
    // A service without by_day: no day table.
    assert.equal(spendReport({ month: "2026-12", total_usd: 0, by_kind: [] }).day_table, null);
});

test("A8 and R3-17: the sender the people see is said in one sentence to quote when it is not the brief's company", async () => {
    const accounts = [
        { id: "mail-1", channel: "email", handle: "hello@other-brand.example", display_name: "Other Brand Team", status: "connected", can_send: true },
        { id: "mail-2", channel: "email", handle: "founder@example.com", status: "connected", can_send: true },
        { id: "mail-3", channel: "email", handle: "hello@tablenest.example", display_name: "Ana at TableNest", status: "connected", can_send: true },
    ];
    const launch = { ready: true, blockers: [], recipients: 1, steps: [], pace: {}, cost: {}, approval_token: "tok", approval_expires_at: null };
    const answers = {
        "GET /connected-accounts": { accounts },
        "GET /onboarding/readiness": { company: { name: "TableNest" } },
        "POST /campaigns/email": { id: "camp-9", status: "draft" },
        "POST /campaigns/camp-9/preview": { launch },
    };
    const args = { channel: "email", name: "Test", list_id: "list-1", message: "Hello", subject: "Hi", timezone: "America/Chicago", from: "09:00", to: "17:00", daily_limit: 2, weekends: false, max_recipients: 100, follow_ups: [{ message: "Hi again", after_days: 3 }], person_picked_account: true };
    const draft = await agentTools(fakeAgents(answers).client).handlers["agent-draft-campaign"]({ person_saw_messages: true, ...args, account_id: "mail-1" });
    assert.equal(draft.isError, undefined, text(draft));
    assert.equal(
        data(draft).sender_say,
        'The people you write to will see the sender name "Other Brand Team" (hello@other-brand.example), not TableNest. It can also go from founder@example.com, Ana at TableNest (hello@tablenest.example).'
    );
    // First in the answer, as a sentence to say.
    assert.equal(text(draft).split("\n")[0], `Say: "${data(draft).sender_say}"`);
    // A personal address is not the company either (the investors draft from gmail went unremarked).
    const personal = await agentTools(fakeAgents(answers).client).handlers["agent-draft-campaign"]({ person_saw_messages: true, ...args, account_id: "mail-2" });
    assert.match(data(personal).sender_say, /^The people you write to will see it come from founder@example\.com, not TableNest\./);
    // The company's own mailbox: nothing to say.
    const own = await agentTools(fakeAgents(answers).client).handlers["agent-draft-campaign"]({ person_saw_messages: true, ...args, account_id: "mail-3" });
    assert.equal(data(own).sender_say, undefined);
});

test("D (routing): the server instructions send buying-signals asks to agent-start too", async () => {
    const { AGENT_INSTRUCTIONS } = await import("../build/agents-tools.js");
    assert.match(AGENT_INSTRUCTIONS, /asks which companies just raised money, are hiring, opened a location or got a new leader/);
});

test("A5 with B1: the next send is when the campaign's and the account's hours are both open, and the account's hours are named", async () => {
    const { accountLimitsLine } = await import("../build/agent-times.js");
    const campaign = { timezone: "America/Chicago", from: "09:00", to: "17:00", sending_days: ["mon", "tue", "wed", "thu", "fri"] };
    // The account sends 11:00-21:00 New York (10:00-20:00 Chicago): at 08:30 Chicago the first hour both are open is 10:00 Chicago.
    const account = { timezone: "America/New_York", from: "11:00", to: "21:00", sending_days: ["mon", "tue", "wed", "thu", "fri"] };
    const early = sendingNow(campaign, Date.parse("2026-12-01T14:30:00Z"), "The first messages", account);
    assert.equal(early.next_window_local, "Tue 1 Dec at 10:00 (America/Chicago)");
    assert.match(early.line, /outside the sending hours 09:00–17:00 or the sending account's own hours\. The first messages go out today, Tue 1 Dec at 10:00 \(America\/Chicago\), in about 2 hours\.$/);
    assert.equal(accountLimitsLine(campaign, account), "The sending account's own hours, 11:00–21:00 (America/New_York), also apply: messages go out only while both are open.");
    assert.equal(accountLimitsLine(campaign, campaign), null);
    assert.equal(accountLimitsLine(campaign, null), null);
});

test("after #878 on dev: agent-lead-agents lists every lead agent and names those not paused (four older ones hid behind the newest ten)", async () => {
    const agent = (n, status, extra = {}) => ({ id: `agent-${n}`, name: `Agent ${n}`, status, discovery_platforms: ["company"], next_run_at: status === "paused" ? null : "2026-12-01T14:58:06Z", ...extra });
    const newest = Array.from({ length: 10 }, (_, n) => agent(n, "paused"));
    const all = [...newest, agent(10, "idle"), agent(11, "paused")];
    const agents = fakeAgents({ "PAGE /contacts": { items: [], total: 0 } });
    agents.client.page = async (path, query) => {
        agents.calls.push({ method: "PAGE", path, query });
        if (path === "/agents") return query.limit === 10 ? { items: newest, total: 12 } : { items: all, total: 12 };
        return { items: [], total: 0 };
    };
    const listed = await agentTools(agents.client).handlers["agent-lead-agents"]({});
    const out = data(listed);
    // Round 7 (58): ten at a time in short (the whole list in full was 53.6 KB for 69 agents).
    assert.equal(out.lead_agents.length, 10);
    assert.deepEqual(Object.keys(out.lead_agents[0]).sort(), ["agent_id", "last_run", "looks_on", "name", "people_found", "state"].sort());
    assert.equal(out.total_lead_agents, 12);
    assert.equal(out.next_offset, 10);
    assert.deepEqual(out.not_paused.map((entry) => entry.agent_id), ["agent-10"]);
    assert.match(text(listed), /^The person's lead agents, newest first: 1-10 of 12\. The next ones: offset 10; one by name: name\. One in full, with its last run and what to offer: agent_id\./);
    assert.match(text(listed), /Not paused \(1\): "Agent 10" \(waiting for its next run, next run 2026-12-01 14:58 UTC\)\. Each still runs on its schedule and can spend; pause one with agent-lead-update \(free\)\./);
    assert.deepEqual(agents.calls.filter((entry) => entry.path === "/agents").map((entry) => entry.query.limit), [10, 200]);
    // The next page, and one by name.
    const next = data(await agentTools(agents.client).handlers["agent-lead-agents"]({ offset: 10 }));
    assert.deepEqual(next.lead_agents.map((entry) => [entry.agent_id, entry.state, entry.next_run_at ?? null]), [["agent-10", "waiting for its next run", "2026-12-01T14:58:06Z"], ["agent-11", "paused", null]]);
    assert.equal(next.next_offset, undefined);
    const byName = await agentTools(agents.client).handlers["agent-lead-agents"]({ name: "agent 11" });
    assert.deepEqual(data(byName).lead_agents.map((entry) => entry.agent_id), ["agent-11"]);
    assert.match(text(byName), /^The person's lead agents whose name has "agent 11", newest first: 1-1 of 1\./);
    const none = await agentTools(agents.client).handlers["agent-lead-agents"]({ name: "Nope" });
    assert.match(text(none), /^No lead agent whose name has "Nope"\. Say so, and offer the newest/);

    // All paused, and no more than shown: one read, and it says so.
    const few = fakeAgents({ "PAGE /agents": [agent(1, "paused")], "PAGE /contacts": { items: [], total: 0 } });
    const quiet = await agentTools(few.client).handlers["agent-lead-agents"]({});
    assert.match(text(quiet), /\nEvery lead agent is paused\./);
    assert.equal(few.calls.filter((entry) => entry.path === "/agents").length, 1);
});

// ================================================================ Round 3 (2026-12-01): what the rerun still found in the MCP

const longAgent = (n, extra = {}) => ({
    id: `agent-${String(n).padStart(2, "0")}-0000-0000-0000-000000000000`,
    name: `TableNest — Texas restaurant groups, run ${n}`,
    status: "paused",
    discovery_platforms: ["company"],
    template_id: "b2b-sales",
    description: "Owners and operations heads of independent restaurant groups with 3 to 10 locations in Texas that take reservations. ".repeat(3),
    criteria: Array.from({ length: 6 }, (_, k) => `Must-have: a long, checkable criterion number ${k} about restaurant groups in Texas and their booking systems`),
    leads_per_run: 5,
    run_interval_minutes: 10080,
    monthly_spend_limit_usd: 1,
    last_run: { status: "completed", requested: 5, found: 1, profiles_checked: 124, stopped_because: "budget_used", cost_cap_usd: 0.45, charged_usd: 0.45, search_charge_usd: 0.36, rejections: [{ criterion: "A company's own website", count: 125 }] },
    ...extra,
});

test("R3-1: agent-start stays under 25 KB for an account with ten lead agents: one short entry each, the tour left out", async () => {
    const readiness = { ...READINESS, company: { name: "TableNest", description: "A booking app for independent restaurants." }, workspace: { description: "Who buys: owners of independent restaurants" }, counts: { contacts: 271, draft_campaigns: 3, campaigns: 9 } };
    const agents = fakeAgents({ "GET /onboarding/readiness": readiness, "PAGE /campaigns": [], "GET /usage": { total_usd: 7.79 } });
    agents.client.page = async (path) => (path === "/agents" ? { items: Array.from({ length: 10 }, (_, n) => longAgent(n)), total: 22 } : { items: [], total: 18 });
    const { handlers } = agentTools(agents.client);
    const started = await handlers["agent-start"]({ agent: "b2b-sales" });
    // The text parts (route choices and playbook) stay under 25 KB, the whole answer with its state under 30 KB.
    const size = Buffer.byteLength(started.content.filter((part) => !part.text.startsWith("## State")).map((part) => part.text).join("\n"), "utf8");
    assert.ok(size < 25_000, `agent-start is ${size} bytes`);
    const whole = Buffer.byteLength(allText(started), "utf8");
    assert.ok(whole < 30_000, `agent-start with its state is ${whole} bytes`);
    const state = data(started).state;
    assert.deepEqual(Object.keys(state.lead_agents[0]).sort(), ["agent_id", "last_run", "looks_on", "most_per_run_usd", "name", "people_found", "state"].sort());
    assert.equal(state.lead_agents[0].state, "paused");
    assert.equal(state.lead_agents[0].last_run, "found 1 of 5, $0.45, budget used");
    assert.equal(state.lead_agents_total, 22);
    assert.equal("what_you_pay" in state, false);
    // The playbook is plain text before the state, and the tour is only for a new account.
    assert.match(playbookText(started), /^Follow this playbook for the B2B sales agent\. A new ask to find people follows "Find first" \(above\), in order, .*they are not the answer to a new ask\): no brief question and no "How should I find them\?" before the first results\. .*\n\n# Desearch Sales agent\n/);
    assert.doesNotMatch(data(started).playbook, /## The first minute/);
    assert.match(allText(started), /\n## State\n\{"agent":"b2b-sales"/);
    // agent-status still says every price in words.
    const status = await handlers["agent-status"]({});
    assert.ok(Array.isArray(data(status).what_you_pay));
});

import { FETCH_MAX_CHARS, fetchPart } from "../build/server.js";

test("R3-2: fetch returns at most 20k characters with where to continue, or the passages a query asks for", async () => {
    const page = `By Rahul Gupta, Editor — Nov 2026\n\n${"Intro words about tools. ".repeat(400)}\n\nRestaurant booking fees: OpenTable charges $1 per cover.\n\n${"Unrelated words about AI. ".repeat(3000)}`;
    assert.ok(page.length > 72_000);
    const first = fetchPart(page, {});
    assert.equal(FETCH_MAX_CHARS, 20_000);
    assert.ok(first.text.length < 20_200);
    assert.match(first.text, /\[Truncated: [\d,]+ more characters\. Call fetch again with offset 20000 for the rest, or with query for the passages that matter\.\]$/);
    assert.deepEqual({ truncated: first.metadata.truncated, next: first.metadata.next_offset }, { truncated: "true", next: "20000" });
    const second = fetchPart(page, { offset: 20_000 });
    assert.equal(second.metadata.offset, "20000");
    const passages = fetchPart(page, { query: "booking fees" });
    assert.match(passages.text, /^By Rahul Gupta, Editor/);
    assert.match(passages.text, /Restaurant booking fees: OpenTable charges \$1 per cover\./);
    assert.ok(passages.text.length < 5_000, `${passages.text.length}`);
    assert.equal(passages.metadata.mode, "passages");
    // Through the tool, with its description saying so.
    await withServer(fakeAgents().client, async (client) => {
        const tool = (await client.listTools()).tools.find((entry) => entry.name === "fetch");
        assert.match(tool.description, /20,000 characters at a time: metadata\.next_offset says where to continue/);
        assert.ok(tool.inputSchema.properties.query && tool.inputSchema.properties.offset);
        const read = await client.callTool({ name: "fetch", arguments: { id: "https://site.example/fees", query: "booking fees" } });
        assert.match(data(read).text, /OpenTable charges \$1 per cover/);
        assert.ok(data(read).text.length < 5_000);
    }, { extract: async () => ({ text: page }) });
});

test("R3-3: backlinks asks company-enrich for editors and authors, looks the byline up first, drafts the follow-ups, drops off-audience sites", async () => {
    const backlinks = AGENTS.find((agent) => agent.id === "backlinks").playbook;
    assert.match(backlinks, /company-enrich on the domain \(\$0\.05 a domain\) with roles \["editor", "author", "cmo", "owner", "founder"\]/);
    assert.match(backlinks, /Always add the two follow-ups .* and show them with the first message/);
    assert.match(backlinks, /drop directories that sell listings, sites that sell a product like the person's \(a rival will not link to them\), and sites whose readers are not those buyers, even when the page mentions the topic/);
    assert.match(backlinks, /fetch \(query "author editor by" returns the opening and those lines\)/);
    await withServer(fakeAgents().client, async (client) => {
        const tool = (await client.listTools()).tools.find((entry) => entry.name === "company-enrich");
        assert.deepEqual(tool.inputSchema.properties.roles.items.enum.slice(-3), ["editor", "author", "partner"]);
    });
});

test("R3-4: with two accounts that can send, a draft needs the person's own pick (person_picked_account), not just an account_id", async () => {
    const accounts = [
        { id: "mail-1", channel: "email", handle: "hello@other-brand.example", display_name: "Other Brand Team", status: "connected", can_send: true },
        { id: "mail-2", channel: "email", handle: "founder@example.com", status: "connected", can_send: true },
    ];
    const launch = { ready: true, blockers: [], recipients: 1, steps: [], pace: {}, cost: {}, approval_token: "tok", approval_expires_at: null };
    const agents = fakeAgents({ "GET /connected-accounts": { accounts }, "POST /campaigns/email": { id: "camp-9" }, "POST /campaigns/camp-9/preview": { launch } });
    const args = { channel: "email", name: "Test", list_id: "list-1", message: "Hello", subject: "Hi", timezone: "America/Chicago", from: "09:00", to: "17:00", daily_limit: 2, weekends: false, max_recipients: 100, follow_ups: [{ message: "Hi again", after_days: 3 }] };
    const { handlers, schemas } = agentTools(agents.client);
    assert.ok(schemas["agent-draft-campaign"].person_picked_account);
    const picked = await handlers["agent-draft-campaign"]({ person_saw_messages: true, ...args, account_id: "mail-1" });
    assert.equal(picked.isError, true);
    assert.match(text(picked), /wait for their answer, then draft again with that account_id and person_picked_account true\. Do not pick one for them\./);
    assert.equal(agents.calls.some((entry) => entry.method === "POST"), false);
    const ok = await handlers["agent-draft-campaign"]({ person_saw_messages: true, ...args, account_id: "mail-2", person_picked_account: true });
    assert.equal(ok.isError, undefined, text(ok));
});

test("R3-5: who a new campaign skips is said before the draft; an email reply's $0 says why; agent-message is never the way around", async () => {
    const agents = fakeAgents({
        "GET /campaigns/setup": { channels: { email: true } },
        "GET /connected-accounts": { accounts: [{ id: "mail-1", channel: "email", handle: "founder@example.com", status: "connected", can_send: true }] },
        "GET /contacts/facets": { total: 1, has_email: { yes: 1, no: 0 }, has_linkedin: { yes: 0 }, has_x: { yes: 0 }, sources: [] },
        "PAGE /contacts": { items: [{ id: "c-1", name: null, email: "test@example.com", status: "contacted", contact_group_id: "list-1" }], total: 1 },
        "GET /contact-groups": [{ id: "list-1", name: "TableNest — email test only", written_to: { campaigns: 1, people_written: 1, last_sent_at: "2026-11-30T21:15:06Z" } }],
    });
    const { handlers } = agentTools(agents.client);
    const check = await handlers["agent-channel-check"]({ list_id: "list-1" });
    assert.match(allText(check), /1 person on this list was already written to by a campaign: a new campaign skips them \(each person gets one campaign\), so it writes only to the others\. Say so before drafting; agent-message is not a way around it\./);
    assert.deepEqual(data(check).list.written_to, { campaigns: 1, people_written: 1, last_sent_at: "2026-11-30T21:15:06Z" });
    const contacts = await handlers["agent-contacts"]({ list_id: "list-1", limit: 25, offset: 0 });
    assert.match(data(contacts).table_markdown, /\| contacted \(a new campaign skips them\) \|/);
    assert.match(text(contacts), /1 of these was already written to: a new campaign skips them \(each person gets one campaign\); agent-message is not a way around it\./);
    for (const id of ["sales", "outreach"]) assert.match(AGENTS.find((agent) => agent.id === id).playbook, /agent-message is never a way around that/, id);
});

test("R3-6: the pause answer opens with the one sentence to say, with the last run and its cost", async () => {
    const agents = fakeAgents({
        "GET /agents/agent-1": { id: "agent-1", status: "idle", last_run: { status: "completed", requested: 5, found: 0, charged_usd: 0.45, stopped_because: "budget_used" } },
        "PATCH /agents/agent-1": { id: "agent-1", status: "paused", last_run: { status: "completed", requested: 5, found: 0, charged_usd: 0.45, held_usd: 0, stopped_by_pause: false }, pause: { stopped_search: false, run_closed: true } },
    });
    const paused = await agentTools(agents.client).handlers["agent-lead-update"]({ agent_id: "agent-1", pause: true });
    assert.equal(text(paused).split("\n")[0], 'Say: "Paused. No search was running. Its last run found 0 of 5 and cost $0.45."');
});

test("R3-8: a new lead agent is a proposal first: nothing is created until the person saw it and said Start", async () => {
    const agents = fakeAgents({ "GET /onboarding/readiness": READINESS, "POST /agents": { id: "agent-9", name: "OpenTable complainers" } });
    const { handlers } = agentTools(agents.client);
    // A repeating agent (run "repeat", only when the person asks for one): the whole proposal, then "Start?".
    const plan = { person_picked_source: true, name: "OpenTable complainers", ideal_customer: "Restaurant owners on X who complain about OpenTable fees.", criteria: ["Must-have: runs a restaurant", "Must-have: complained about OpenTable"], source: "x", people_per_run: 5, run: "repeat", repeat: "weekly", monthly_spend_limit_usd: 1 };
    // "both": even with a yes and no token, the proposal comes back first.
    const proposal = await handlers["agent-lead-create"]({ ...plan, person_said_yes: true });
    assert.equal(data(proposal).created, false);
    assert.equal(
        data(proposal).proposal_markdown,
        [
            "**OpenTable complainers** (a new lead agent)",
            "- Looks on: X, for people who post in public about the problem or the field",
            "- Who: Restaurant owners on X who complain about OpenTable fees.",
            "- What it checks:",
            "  - Must-have: runs a restaurant",
            "  - Must-have: complained about OpenTable",
            "- 5 people a run, every week, until paused",
            "- Price: $0.04 per person found; up to $0.20 a run: you pay for the people found, or for the search itself when few match, never more than $0.20.",
            "- Monthly limit: $1.00",
        ].join("\n")
    );
    assert.equal(agents.calls.some((entry) => entry.method === "POST"), false);
    const created = await handlers["agent-lead-create"]({ ...plan, proposal_token: data(proposal).proposal_token, person_said_yes: true });
    assert.equal(data(created).agent_id, "agent-9");
    // The playbook and the agent rules say to show it and ask "Start?".
    const sales = AGENTS.find((agent) => agent.id === "sales").playbook;
    assert.match(sales, /an older one for the same ask: mention it in one line, still propose a new one/);
    const { templateSection, AGENT_TEMPLATES } = await import("../build/agents/templates.js");
    const { LEAD_SOURCES } = await import("../build/agents-tools.js");
    // Every agent type: the playbook's own step (the per-type copies were dropped in round 4 to make room).
    assert.match(sales, /its proposal is the whole plan \(how often, a monthly limit, what a run costs\), shown as given, then "Start\?"\./);
    for (const id of ["competitor-crowd", "social-listening"]) assert.ok(templateSection(AGENT_TEMPLATES.find((template) => template.id === id), LEAD_SOURCES).length > 0, id);
});

test("R3-9 and the rest: no skill or file is cited; reminders are always drafted; a rule of the source that rejected most leads the offers", async () => {
    for (const agent of AGENTS) assert.match(agent.playbook, /never cite a skill, file or path to the person/, agent.id);
    const { rejectedByBuiltInRule } = await import("../build/agents-tools.js");
    const agent = longAgent(1, { status: "idle" });
    assert.equal(rejectedByBuiltInRule("A company's own website", agent), true);
    assert.equal(rejectedByBuiltInRule("a long, checkable criterion number 2 about restaurant groups in Texas and their booking systems", agent), false);
    assert.equal(rejectedByBuiltInRule("The kind of person asked for", agent), false);
    const offer = describeLastRun(agent.last_run, agent).offer;
    // Round 5 item 16: $0.36 of this run's $0.45 was the search, so pausing comes first.
    assert.match(offer[0], /^Pause it, so it does not run again on its schedule: \$0\.36 of this run's \$0\.45 paid for the search itself/);
    assert.match(offer[1], /^Look on another source with a new lead agent: most were left out by "A company's own website", a rule of this source, not one of the criteria/);
    assert.equal(describeLastRun(agent.last_run, agent).offer_actions[1], "agent-lead-propose");
    // R3-16: a draft without reminders is refused unless the person said no to them; a list with whys needs openers.
    const launch = { ready: true, blockers: [], recipients: 3, steps: [], pace: {}, cost: {}, approval_token: "tok", approval_expires_at: null };
    const agents = fakeAgents({
        "GET /connected-accounts": { accounts: [{ id: "mail-2", channel: "email", handle: "founder@example.com", status: "connected", can_send: true }] },
        "PAGE /contacts": { items: [{ id: "c-1", why: "Partner at a seed fund that backed two restaurant-tech companies" }, { id: "c-2" }], total: 2 },
        "POST /campaigns/email": { id: "camp-9" },
        "POST /campaigns/camp-9/preview": { launch },
    });
    const handlers = agentTools(agents.client).handlers;
    const base = { channel: "email", name: "Investors", list_id: "list-1", message: "Hello, we are raising.", subject: "Hi", timezone: "America/Chicago", from: "09:00", to: "17:00", daily_limit: 2, weekends: false, max_recipients: 100 };
    const noReminders = await handlers["agent-draft-campaign"]({ person_saw_messages: true, ...base, follow_ups: [] });
    assert.match(text(noReminders), /^Draft campaign: nothing was drafted\. Add one or two reminders .* Only if the person said no to reminders .*no_follow_ups true\./);
    const noOpener = await handlers["agent-draft-campaign"]({ person_saw_messages: true, ...base, follow_ups: [{ message: "One more thing", after_days: 3 }] });
    assert.match(text(noOpener), /^Draft campaign: nothing was drafted\. 1 person on this list has a why .* start the first message with \{\{opener\}\}/);
    assert.equal(agents.calls.some((entry) => entry.method === "POST"), false);
    // R4-36: no_opener needs the person's own ask.
    const oneForAll = await handlers["agent-draft-campaign"]({ person_saw_messages: true, ...base, follow_ups: [{ message: "One more thing", after_days: 3 }], no_opener: true, no_opener_ask: "one message for all of them is fine" });
    assert.equal(oneForAll.isError, undefined, text(oneForAll));
    // Buying signals: the check is offered before finding people.
    const { templateSection, AGENT_TEMPLATES } = await import("../build/agents/templates.js");
    const { LEAD_SOURCES } = await import("../build/agents-tools.js");
    assert.match(templateSection(AGENT_TEMPLATES.find((template) => template.id === "buying-signals"), LEAD_SOURCES), /In the first answer, offer agent-signals on the accounts \(best five, its dry run price first\) before finding people; an ask about openings or new locations takes kinds expansion\./);
});

// ---------------------------------------------------------------- Round 3, tester 4 (items 10-18)

test("R3-12: the twelve signal rows from round 3: only the five about the account itself are kept", async () => {
    const rows = {
        "Bludorn Hospitality Group": [
            { title: "Bludorn hiring Sommelier in Houston, TX | Culinary Agents", url: "https://culinaryagents.com/jobs/739196-Sommelier", highlights: ["Bludorn Hospitality Group is hiring a Sommelier."] },
            { title: "General Manager - Bludorn | BeBee", url: "https://bebee.com/us/jobs/general-manager-bludorn-houston-tx--t7xk-944886217", highlights: ["Job at Bludorn Hospitality Group."] },
            { title: "Bludorn hiring General Manager in Houston, TX | Culinary Agents", url: "https://culinaryagents.com/jobs/737692-General-Manager", highlights: ["Bludorn Hospitality Group jobs."] },
        ],
        "Authentic Restaurant Brands": [
            { title: "How Burger King's Former Exec Tests New Ideas", url: "https://www.entrepreneur.com/building-a-business/burger-king-former-exec-new-ideas", highlights: ["Authentic Restaurant Brands CEO, named to lead in 2024, talks about new ideas."] },
            { title: "Primanti Bros. Parent Authentic Restaurant Brands Captures $325 Million Investment - FSR magazine", url: "https://www.fsrmagazine.com/feature/primanti-bros-parent-authentic-restaurant-brands-captures-325-million-investment/", highlights: ["Authentic Restaurant Brands raised $325 million."] },
            { title: "Pollo Tropical, P.J. Whelihan's owner gets $350M investment", url: "https://www.nrn.com/regional-chains/pollo-tropical-owner-authentic-restaurant-brands-gets-350m-investment", highlights: ["The investment in Authentic Restaurant Brands closed."] },
        ],
        "Dillas Quesadillas": [
            { title: "High-paying management Jobs in Denton (with Salary)", url: "https://www.indeed.com/explorer/high-paying-management-jobs-denton,-tx", highlights: ["Dillas Quesadillas is hiring managers in Denton."] },
            { title: "High-paying management Jobs in McKinney (with Salary)", url: "https://www.indeed.com/explorer/high-paying-management-jobs-mckinney,-tx", highlights: ["Dillas Quesadillas jobs."] },
            { title: "Business Finance Depot", url: "https://www.linkedin.com/company/businessfinancedepot", highlights: ["Careers. Partners include Dillas Quesadillas."] },
        ],
        "Trill Burgers": [
            { title: "Openings and Closings: Citizen Rec Now, Cactus Club Soon - Houston Press", url: "https://www.houstonpress.com/restaurants/openings-and-closings-citizen-rec-now-cactus-club-soon/", highlights: ["Trill Burgers is hiring for its new spot."] },
            { title: "Texans, Trill Burgers and EVERFI Host Career Day for Aldine ISD Students", url: "https://www.houstontexans.com/news/texans-trill-burgers-and-everfi-host-career-day-for-aldine-isd-students", highlights: ["Careers in food."] },
            { title: "Bun B - d-mars.com", url: "https://d-mars.com/bun-b/", highlights: ["Bun B, raised in Port Arthur, co-founded Trill Burgers and raised $2 million in sales."] },
        ],
    };
    const accounts = Object.keys(rows).map((name) => ({ account: name, name, domain: null }));
    const found = await findSignals(
        async (body) => {
            const account = Object.keys(rows).find((name) => body.query.startsWith(name));
            return { results: (rows[account] ?? []).map((row) => ({ ...row, published_date: "2026-11-20" })) };
        },
        accounts,
        ["funding", "hiring", "leadership"],
        "2026-09-01"
    );
    const kept = found.accounts.flatMap((account) => account.signals.map((signal) => `${account.account}: ${signal.kind}: ${signal.title.slice(0, 40)}`));
    assert.deepEqual(kept.sort(), [
        "Authentic Restaurant Brands: funding: Pollo Tropical, P.J. Whelihan's owner ge",
        "Authentic Restaurant Brands: funding: Primanti Bros. Parent Authentic Restaura",
        "Bludorn Hospitality Group: hiring: Bludorn hiring General Manager in Housto",
        "Bludorn Hospitality Group: hiring: Bludorn hiring Sommelier in Houston, TX ",
        "Bludorn Hospitality Group: hiring: General Manager - Bludorn | BeBee",
    ]);
    // A new location, when the ask names openings.
    assert.deepEqual(signalKinds({ title: "Bludorn opens second restaurant in The Woodlands", snippet: "", url: "https://news.example.com/x" }), ["expansion"]);
    // Live 12-01: a sous-chef job ad came back as MML's new location. An opening is said in the heading, and a job ad is never one.
    const jobAd = signalKinds({
        title: "Sous Chef, Clark's Austin (up to $6,500) - MML Hospitality in Austin / Jobstore",
        snippet: "MML Hospitality is opening new restaurant locations across Austin and is looking for a sous chef.",
        url: "https://www.jobstore.com/us/job/l41322664/sous-chef-clark's-austin-job",
    });
    assert.ok(!jobAd.includes("expansion"), jobAd.join());
    assert.ok(!signalKinds({ title: "Opening Line Cook - Bludorn Restaurant | Careers", snippet: "", url: "https://jobs.example.com/1" }).includes("expansion"));
    // Still news: a debut in the heading, an expansion said in the heading with the place in the passage.
    assert.deepEqual(signalKinds({ title: "Uchibā, a Hai Hospitality Concept, to debut in Houston", snippet: "", url: "https://whatnow.com/houston/restaurants/uchiba-a-hai-hospitality-concept-to-debut-in-houston/" }), ["expansion"]);
    assert.deepEqual(signalKinds({ title: "Larry McGuire is expanding MML Hospitality", snippet: "New restaurants in Dallas and Austin.", url: "https://news.example.com/y" }), ["expansion"]);
});

test("R3-12 live: one press release on two sites is one signal", async () => {
    const title = "VANDELAY COMPANIES MARKS EIGHT YEARS OF PARTNERSHIP WITH ST. JUDE CHILDREN'S RESEARCH HOSPITAL AMID NATIONAL EXPANSION";
    const hits = [
        { title: `${title} / / yourwyominglink.com`, snippet: "Vandelay Hospitality Group restaurants across the country.", url: "https://www.yourwyominglink.com/vandelay-companies-marks-eight-years/article_1.html", published_date: "2026-11-09" },
        { title: `${title} / Prnewswire`, snippet: "Vandelay Hospitality Group restaurants across the country.", url: "https://starlocalmedia.com/prnewswire/vandelay-companies-marks-eight-years/article_2.html", published_date: "2026-11-09" },
    ];
    const found = await findSignals(async () => ({ results: hits }), [{ account: "Vandelay Hospitality Group", name: "Vandelay Hospitality Group", domain: null }], ["expansion"], "2026-10-01");
    assert.equal(found.accounts[0].signals.length, 1);
});

import { recordResponseCost, withCostMeter } from "../build/cost-meta.js";

test("R3-13: a call's cost comes from the body when the response has no cost header (dev /search), so the line is not $0.0000", async () => {
    const none = { get: () => null };
    const metered = await withCostMeter(async () => {
        for (let i = 0; i < 15; i += 1) recordResponseCost(none, { cost_usd: 0.003, usage_count: 10 });
    });
    assert.equal(metered.cost.cost_usd, 0.045);
    // A header wins when it says a cost; a free call stays free.
    const header = { get: (name) => (name === "x-desearch-cost-usd" ? "0.001" : name === "x-desearch-usage-count" ? "1" : null) };
    assert.equal((await withCostMeter(async () => recordResponseCost(header, { cost_usd: 0.5 }))).cost.cost_usd, 0.001);
    const free = { get: (name) => (name === "x-desearch-cost-usd" ? "0" : null) };
    assert.equal((await withCostMeter(async () => recordResponseCost(free, { cost_usd: 0 }))).cost.cost_usd, 0);
});

test("R3-15: a contact is changed only on the person's yes; a message draft never goes into notes", async () => {
    const agents = fakeAgents({ "PATCH /contacts/c-1": { id: "c-1" } });
    const refused = await agentTools(agents.client).handlers["agent-contact-update"]({ contact_id: "c-1", notes: "Draft: Hi Ana, …", move_to_list_id: "list-2" });
    assert.equal(refused.isError, true);
    assert.match(text(refused), /Change a contact only when the person asked for it or said yes to it.*A message draft never goes in notes: draft it with agent-draft-campaign\./);
    assert.equal(agents.calls.length, 0);
});

test("R3-11 and R3-18: the server instructions say no shell, no local files, no other skill, and never cite a skill or file", async () => {
    const { AGENT_INSTRUCTIONS } = await import("../build/agents-tools.js");
    assert.match(AGENT_INSTRUCTIONS, /instead of your own web search or web fetch, a browser, computer use, a shell, local files or another skill \(prospecting, cold email, research\)/);
    assert.match(AGENT_INSTRUCTIONS, /Never cite a skill or a file to the person\./);
    for (const agent of AGENTS) assert.match(agent.playbook, /a shell, local files or another skill/, agent.id);
});

import { AgentsError } from "../build/agents-client.js";
import { data } from "./result-data.mjs";

test("R4 test_list: a small list of the person's own addresses is marked a test list, on their yes, and can be written to again", async () => {
    const agents = fakeAgents({ "PATCH /contact-groups/list-1": { id: "list-1", name: "TableNest — email test only", description: null, test_list: true } });
    const { handlers, schemas } = agentTools(agents.client);
    assert.ok(schemas["agent-group-update"].test_list, "agent-group-update takes test_list");
    // No yes: nothing changes.
    const refused = await handlers["agent-group-update"]({ list_id: "list-1", test_list: true });
    assert.equal(refused.isError, true);
    assert.match(text(refused), /nothing was changed/i);
    assert.equal(agents.calls.length, 0);
    // On a yes: PATCH with test_list, and the answer says what it means.
    const marked = await handlers["agent-group-update"]({ list_id: "list-1", test_list: true, person_said_yes: true });
    assert.deepEqual(agents.calls[0].body, { workspace_id: "ws-1", test_list: true });
    assert.equal(data(marked).test_list, true);
    assert.match(text(marked), /test list/i);
    assert.match(text(marked), /even if another campaign wrote to them/);
    // More than 10 people: the service refuses, and the answer says why.
    const big = fakeAgents({ "PATCH /contact-groups/list-2": new AgentsError("test_list_too_large", "Too large", 422, { people: 37, max: 10 }) });
    const tooLarge = await agentTools(big.client).handlers["agent-group-update"]({ list_id: "list-2", test_list: true, person_said_yes: true });
    assert.equal(tooLarge.isError, true);
    assert.match(text(tooLarge), /37 people/);
    assert.match(text(tooLarge), /at most 10/);
    // Neither a name nor test_list: nothing to change.
    const nothing = await handlers["agent-group-update"]({ list_id: "list-1" });
    assert.equal(nothing.isError, true);
});

test("R4 test_list: agent-status, agent-contacts and channel-check say a list is a test list, and a test list skips nobody", async () => {
    const groups = [
        { id: "list-1", name: "TableNest — email test only", contact_count: 1, test_list: true, written_to: { campaigns: 1, people_written: 1, last_sent_at: "2026-11-30T21:15:06Z" } },
        { id: "list-2", name: "Austin owners", contact_count: 12, test_list: false, written_to: { campaigns: 0, people_written: 0, last_sent_at: null } },
    ];
    const agents = fakeAgents({
        "GET /onboarding/readiness": READINESS,
        "GET /contact-groups": groups,
        "PAGE /contact-groups": groups,
        "GET /campaigns/setup": { channels: { email: true } },
        "GET /connected-accounts": { accounts: [{ id: "mail-1", channel: "email", handle: "founder@example.com", status: "connected", can_send: true }] },
        "GET /contacts/facets": { total: 1, has_email: { yes: 1, no: 0 }, has_linkedin: { yes: 0 }, has_x: { yes: 0 }, sources: [] },
        "PAGE /contacts": { items: [{ id: "c-1", name: null, email: "test@example.com", status: "contacted", contact_group_id: "list-1" }], total: 1 },
    });
    const { handlers } = agentTools(agents.client);
    const status = await handlers["agent-status"]({});
    const testList = data(status).lists.find((list) => list.list_id === "list-1");
    assert.equal(testList.test_list, true);
    assert.equal(data(status).lists.find((list) => list.list_id === "list-2").test_list, undefined);
    assert.match(status.content.map((part) => part.text).join("\n"), /\| TableNest — email test only \(test list\) \| 1 \|/);
    const contacts = await handlers["agent-contacts"]({ list_id: "list-1", limit: 25, offset: 0 });
    assert.doesNotMatch(data(contacts).table_markdown, /a new campaign skips them/);
    assert.match(data(contacts).table_markdown, /\| TableNest — email test only \(test list\) \|/);
    assert.equal(data(contacts).test_list, true);
    const check = await handlers["agent-channel-check"]({ list_id: "list-1" });
    assert.equal(data(check).skip_note, undefined);
    assert.equal(data(check).list.test_list, true);
    assert.match(allText(check), /a test list: a new campaign writes to its people even if another campaign wrote to them/);
});

test("R4 test_list: the outreach and sales playbooks mark the test list, and offer it when a draft to the person's own addresses reaches nobody", () => {
    for (const id of ["sales", "outreach"]) {
        const playbook = AGENTS.find((agent) => agent.id === id).playbook;
        assert.match(playbook, /agent-group-update with test_list true/, id);
        assert.match(playbook, /at most 10/, id);
    }
});

// ---------------------------------------------------------------- Round 4 (items 19-22)

const R4_LAUNCH = { ready: true, blockers: [], recipients: 1, steps: [], pace: {}, cost: {}, approval_token: "tok", approval_expires_at: null };
const R4_DRAFT = { channel: "email", name: "Felipe", list_id: "list-1", message: "Hello there.", subject: "Hi", timezone: "America/Chicago", from: "09:00", to: "17:00", daily_limit: 2, weekends: false, max_recipients: 100, follow_ups: [{ message: "One more thing", after_days: 3 }] };

test("R4-19: replacing a draft removes it, so it needs the person's yes, and the answer names the draft", async () => {
    const agents = fakeAgents({
        "GET /connected-accounts": { accounts: [{ id: "mail-2", channel: "email", handle: "founder@example.com", status: "connected", can_send: true }] },
        "PAGE /contacts": { items: [{ id: "c-1" }], total: 1 },
        "GET /campaigns/old-1": { id: "old-1", name: "TableNest — Texas restaurant groups (LinkedIn)", status: "draft", type: "linkedin" },
        "DELETE /campaigns/old-1": { deleted: true },
        "POST /campaigns/email": { id: "camp-9" },
        "POST /campaigns/camp-9/preview": { launch: R4_LAUNCH },
    });
    const handlers = agentTools(agents.client).handlers;
    const refused = await handlers["agent-draft-campaign"]({ person_saw_messages: true, ...R4_DRAFT, replaces: "old-1" });
    assert.equal(refused.isError, true);
    assert.match(text(refused), /nothing was drafted or removed/);
    assert.match(text(refused), /"TableNest — Texas restaurant groups \(LinkedIn\)"/);
    assert.match(text(refused), /person_said_yes true/);
    assert.equal(agents.calls.some((entry) => entry.method === "DELETE" || entry.method === "POST"), false);
    const replaced = await handlers["agent-draft-campaign"]({ person_saw_messages: true, ...R4_DRAFT, replaces: "old-1", person_said_yes: true });
    assert.equal(replaced.isError, undefined, text(replaced));
    assert.ok(agents.calls.some((entry) => entry.method === "DELETE" && entry.path === "/campaigns/old-1"));
    assert.deepEqual(data(replaced).replaced, { campaign_id: "old-1", name: "TableNest — Texas restaurant groups (LinkedIn)" });
    assert.match(text(replaced), /Removed the draft "TableNest — Texas restaurant groups \(LinkedIn\)"/);
});

test("R4-20: a redraft is a new draft: replaces is part of its key, and a draft that is gone is made again", async () => {
    // Round 4: the same message drafted again after a replace got the earlier call's draft back (same key):
    // first without the opener it skipped, then, once that draft was removed, "Campaign not found" twice.
    let previews = 0;
    const agents = fakeAgents({
        "GET /connected-accounts": { accounts: [{ id: "mail-2", channel: "email", handle: "founder@example.com", status: "connected", can_send: true }] },
        "PAGE /contacts": { items: [{ id: "c-1" }], total: 1 },
        "GET /campaigns/old-1": { id: "old-1", name: "Old", status: "draft" },
        "DELETE /campaigns/old-1": { deleted: true },
        "POST /campaigns/email": () => (previews === 0 ? { id: "gone-1" } : { id: "camp-2" }),
        "POST /campaigns/gone-1/preview": () => {
            previews += 1;
            throw new AgentsError("not_found", "Campaign not found", 404);
        },
        "POST /campaigns/camp-2/preview": { launch: R4_LAUNCH },
    });
    const handlers = agentTools(agents.client).handlers;
    const plain = await handlers["agent-draft-campaign"]({ person_saw_messages: true, ...R4_DRAFT });
    assert.equal(plain.isError, undefined, text(plain));
    assert.equal(data(plain).campaign_id, "camp-2");
    const posts = agents.calls.filter((entry) => entry.method === "POST" && entry.path === "/campaigns/email");
    assert.equal(posts.length, 2);
    assert.notEqual(posts[0].idempotencyKey, posts[1].idempotencyKey);
    // replaces is part of the key: the same message replacing a draft is not the earlier call again.
    const keys = [];
    for (const args of [{ ...R4_DRAFT }, { ...R4_DRAFT, replaces: "old-1", person_said_yes: true }]) {
        const run = fakeAgents({
            "GET /connected-accounts": { accounts: [{ id: "mail-2", channel: "email", handle: "founder@example.com", status: "connected", can_send: true }] },
            "PAGE /contacts": { items: [{ id: "c-1" }], total: 1 },
            "GET /campaigns/old-1": { id: "old-1", name: "Old", status: "draft" },
            "POST /campaigns/email": { id: "camp-3" },
            "POST /campaigns/camp-3/preview": { launch: R4_LAUNCH },
        });
        await agentTools(run.client).handlers["agent-draft-campaign"]({ person_saw_messages: true, ...args });
        keys.push(run.calls.find((entry) => entry.method === "POST" && entry.path === "/campaigns/email").idempotencyKey);
    }
    assert.notEqual(keys[0], keys[1]);
});

test("R4-21: after a zero run the choices keep the tool's order, pause first, the client's own ideas after", async () => {
    const agents = fakeAgents({
        "GET /agents/agent-1": {
            id: "agent-1",
            name: "Texas restaurant groups",
            status: "idle",
            last_run: { status: "completed", requested: 5, found: 0, profiles_checked: 141, stopped_because: "budget_used", fewer_than_asked: true, charged_usd: 0.45, says: "The last run found 0 of the 5 people asked for.", offer: ["Loosen a must-have.", "Run it again now."] },
        },
    });
    const result = await agentTools(agents.client).handlers["agent-lead-agents"]({ agent_id: "agent-1" });
    const said = text(result);
    // Round 6 (51): the reason and the choices are the first part, to say word for word.
    assert.match(said, /^Say: "The last run found 0 of the 5 people asked for\.[^"]*"\nThen offer these as numbered choices, word for word and in this order, and ask which one \(your own ideas come after them\):/);
    assert.match(said, /\n1\. Pause it/);
    // Claude Code reads only the structured result: the rule and the order are there too.
    assert.match(data(result).how_to_offer, /in that order, the first one first; your own ideas come after them/);
    assert.match(data(result).last_run.offer[0], /^Pause it/);
    const sales = AGENTS.find((agent) => agent.id === "sales").playbook;
    assert.match(sales, /Offer what last_run\.offer lists, in its order, the first one first; your ideas after\./);
});

test("R4-22 (show first, 12-02): a new ask to find people follows Find first: no brief question, no \"How should I find them?\"", async () => {
    const agents = fakeAgents({ "GET /onboarding/readiness": READINESS, "GET /agent-templates": [] });
    const started = await agentTools(agents.client).handlers["agent-start"]({ agent: "b2b-sales" });
    const first = playbookText(started).split("\n")[0];
    assert.match(first, /A new ask to find people follows "Find first" \(above\), in order/);
    assert.match(first, /no brief question and no "How should I find them\?" before the first results/);
    // Find first is its own part, before the playbook.
    const parts = started.content.map((part) => part.text);
    const findFirst = parts.findIndex((part) => part.startsWith("## Find first (a new ask to find people)\n"));
    assert.ok(findFirst >= 0 && findFirst < parts.findIndex((part) => part.startsWith("Follow this playbook")));
    // Text only (round 5): Claude Code reads the text when there is no structured result, and Codex prints it
    // whole, so the rule is the first thing both read (round 4 retest: Claude Code went straight to the proposal).
    assert.equal(started.structuredContent, undefined);
    assert.match(first, /starts with Say: is said to the person word for word/);
    assert.equal(allText(started).split('follows "Find first" (above)').length, 2);
});

test("R4-21: the lead agents list carries the offer rule in its data only when a last run has something to offer", async () => {
    const run = (offer) => ({ status: "completed", requested: 5, found: 0, fewer_than_asked: offer.length > 0, says: "The last run found 0 of the 5 people asked for.", offer });
    const listed = (agents) => fakeAgents({ "PAGE /agents": agents });
    // Round 7 (58): the list is short; the offers and their rule come with one agent (agent_id).
    const withOffer = await agentTools(listed([{ id: "a1", name: "Texas groups", status: "paused", last_run: run(["Loosen a must-have."]) }]).client).handlers["agent-lead-agents"]({});
    assert.equal(data(withOffer).how_to_offer, undefined);
    assert.match(text(withOffer), /\nFound fewer than asked \(why, and what to offer: agent-lead-agents with its agent_id\): "Texas groups": found 0 of 5\./);
    const one = await agentTools(fakeAgents({ "GET /agents/a1": { id: "a1", name: "Texas groups", status: "paused", last_run: run(["Loosen a must-have."]) } }).client).handlers["agent-lead-agents"]({ agent_id: "a1" });
    assert.match(data(one).how_to_offer, /the first one first/);
    const without = await agentTools(listed([{ id: "a2", name: "Quiet", status: "paused", last_run: { status: "completed", requested: 5, found: 5, says: "Found 5 of 5." } }]).client).handlers["agent-lead-agents"]({});
    assert.equal(data(without).how_to_offer, undefined);
    assert.doesNotMatch(text(without), /Found fewer than asked/);
});

// ---------------------------------------------------------------- Round 4, testers 4, 3 and 1 (items 23-38)

test("R4-24: a story found by a shortened name counts only with the full name, the website or the account's place", async () => {
    const { aboutAccount, namesPlace, contactAccount } = await import("../build/agent-signals.js");
    const berg = { account: "Berg Hospitality Group", name: "Berg Hospitality Group", domain: null, place: "Texas" };
    // Round 4: a St. Louis concession stand passed as Texas's Berg Hospitality Group.
    const concession = { title: "The Berg opens at Busch Stadium for the new season", snippet: "Sodexo's new stand in St. Louis, MO serves bratwurst.", url: "https://www.stltoday.com/food/the-berg-opens", page_date: "2026-11-20" };
    assert.equal(aboutAccount(berg, concession), false);
    // Kept: the full name in the passage, the place in the heading ("Houston, TX"), the place in the address.
    assert.equal(aboutAccount(berg, { title: "Berg to open a steakhouse", snippet: "Berg Hospitality Group signed a lease.", url: "https://a.example.com/x" }), true);
    assert.equal(aboutAccount(berg, { title: "Berg opens B&B Butchers in Houston, TX", snippet: "", url: "https://b.example.com/y" }), true);
    assert.equal(aboutAccount(berg, { title: "Berg names a new chef", snippet: "", url: "https://c.example.com/houston-tx/berg-chef" }), true);
    // Without a place, only the full name or the website says it is this company.
    assert.equal(aboutAccount({ ...berg, place: null }, { title: "Berg opens B&B Butchers in Houston, TX", snippet: "", url: "https://b.example.com/y" }), false);
    assert.equal(aboutAccount({ ...berg, place: null, domain: "berghospitality.com" }, { title: "Berg opens a new restaurant", snippet: "See berghospitality.com.", url: "https://d.example.com/z" }), true);
    // A distinctive full name needs nothing more, as before.
    assert.equal(aboutAccount({ account: "Bludorn", name: "Bludorn", domain: null }, { title: "Bludorn opens second restaurant", snippet: "", url: "https://e.example.com/b" }), true);
    // Places: a state's two letters only after a comma or in the address; a country is too wide to count.
    assert.equal(namesPlace("Texas", { title: "Open in Dallas, TX", snippet: "", url: "https://x.example.com/a" }), true);
    assert.equal(namesPlace("Texas", { title: "TX deals", snippet: "", url: "https://x.example.com/a" }), false);
    assert.equal(namesPlace("United States", { title: "A United States story", snippet: "", url: "https://x.example.com/a" }), false);
    // A list's contact brings its own location.
    assert.equal(contactAccount({ company: "Berg Hospitality Group", location: "Houston, Texas" }).place, "Houston, Texas");
    // The tool takes the ask's place and joins it to each account's own.
    const searched = [];
    const tools = agentTools(fakeAgents({}).client, { webSearch: async (body) => (searched.push(body), { results: [{ ...concession, published_date: "2026-11-20" }] }) });
    const result = await tools.handlers["agent-signals"]({ accounts: ["Berg Hospitality Group"], kinds: ["expansion"], place: "Texas", days: 30, dry_run: false });
    assert.equal(searched.length, 1, text(result));
    assert.equal(result.isError, undefined, text(result));
    assert.match(JSON.stringify(data(result)), /Berg Hospitality Group/);
    assert.doesNotMatch(JSON.stringify(data(result)), /Busch Stadium/);
});

test("R4-25: a company with an instruction is not saved as a person; a company inbox is saved only as itself", async () => {
    const agents = fakeAgents({ "POST /contacts/bulk": { list_id: "list-9", list: { id: "list-9", name: "Hai", created: true }, total: 2, created: 2 } });
    const result = await agentTools(agents.client).handlers["agent-save-list"]({
        list_name: "Hai",
        dry_run: false,
        contacts: [
            { name: "Hai Hospitality — ask for Carl Segal", email: "info@haihospitality.com" },
            { name: "Hai Hospitality", email: "info@haihospitality.com", company_inbox: true },
            { name: "Hai Hospitality", company_inbox: true, website: "https://haihospitality.com" },
            { name: "Carl Segal — Hai Hospitality", email: "carl@haihospitality.com" },
        ],
    });
    const rows = agents.calls.find((call) => call.path === "/contacts/bulk").body.contacts;
    assert.deepEqual(rows.map((row) => [row.name, row.position ?? null, "company_inbox" in row]), [
        ["Hai Hospitality", "Company inbox", false],
        ["Carl Segal — Hai Hospitality", null, false],
    ]);
    assert.deepEqual(data(result).not_saved.map((entry) => entry.reason), ["instruction_in_name", "company_inbox_without_email"]);
    assert.match(data(result).not_saved_note, /company_inbox true/);
});

test("R4-26/28: a reply waiting is said first; Say: lines and tables as they are are one rule, in the server instructions too", async () => {
    const { AGENT_INSTRUCTIONS, SAY_RULE } = await import("../build/agents-tools.js");
    assert.ok(AGENT_INSTRUCTIONS.endsWith(SAY_RULE));
    const agents = fakeAgents({
        "GET /onboarding/readiness": READINESS,
        "GET /agent-templates": [],
        "PAGE /campaigns": [{ id: "camp-1", name: "TableNest", status: "running" }],
        "GET /conversations": WAITING.slice(0, 1),
    });
    const started = await agentTools(agents.client).handlers["agent-start"]({ agent: "sales" });
    const [first] = text(started).split("\n");
    assert.match(first, /^Say: "1 person answered you and is waiting for a reply\.[^"]*" \(first in your answer\)$/);
    // Round 5: the line is the first part on its own, and the answer is text only.
    assert.equal(started.content[0].text, first);
    assert.equal(started.structuredContent, undefined);
    // None waiting: no line.
    const quiet = await agentTools(fakeAgents({ "GET /onboarding/readiness": READINESS, "GET /agent-templates": [] }).client).handlers["agent-start"]({ agent: "sales" });
    assert.doesNotMatch(allText(quiet), /Say: "/);
});

test("R4-30: agent-status pages the lists with a total and looks one up by name", async () => {
    const many = Array.from({ length: 50 }, (_, index) => ({ id: `l-${index}`, name: `List ${index}`, contact_count: 1 }));
    const agents = fakeAgents({ "GET /onboarding/readiness": READINESS, "PAGE /contact-groups": { items: many, total: 63 } });
    const status = await agentTools(agents.client).handlers["agent-status"]({});
    assert.equal(data(status).lists_total, 63);
    assert.equal(data(status).lists_next_offset, 50);
    assert.match(data(status).lists_note, /^These are lists 1-50 of 63, newest first\. A list not here may still exist: look it up with list_name, or see the next ones with lists_offset 50\./);
    assert.deepEqual(agents.calls.find((call) => call.path === "/contact-groups").query, { workspace_id: "ws-1", limit: 50, offset: 0 });
    const lookup = fakeAgents({ "GET /onboarding/readiness": READINESS, "PAGE /contact-groups": { items: [], total: 0 } });
    const none = await agentTools(lookup.client).handlers["agent-status"]({ list_name: "email test", lists_offset: 0 });
    assert.equal(lookup.calls.find((call) => call.path === "/contact-groups").query.search, "email test");
    assert.match(data(none).lists_note, /^No list whose name has "email test"\./);
});

test("R4-31: agent-contacts keeps to its size and says how to get the rest", async () => {
    const people = Array.from({ length: 50 }, (_, index) => ({
        id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
        name: `Person ${index}`,
        email: `p${index}@example.com`,
        contact_group_id: "l-1",
        notes: "n".repeat(5000),
        why: "w".repeat(400),
    }));
    const agents = fakeAgents({ "PAGE /contacts": { items: people, total: 277 }, "GET /contact-groups": [{ id: "l-1", name: "Everyone" }] });
    const result = await agentTools(agents.client).handlers["agent-contacts"]({ limit: 50, offset: 100 });
    const value = data(result);
    assert.ok(text(result).length < 60_000, `${text(result).length}`);
    assert.ok(JSON.stringify(value).length < 30_000, `${JSON.stringify(value).length}`);
    assert.ok(value.shown < 50 && value.shown >= 5, `${value.shown}`);
    assert.equal(value.next_offset, 100 + value.shown);
    assert.ok(value.people.every((person) => person.notes.length <= 501));
    assert.match(text(result), new RegExp(`Shown: 101-${100 + value.shown} of 277\\. With many people, ask which list they mean .*call again with offset ${100 + value.shown}\\.`));
    // The table and the data list the same people.
    assert.equal(value.table_markdown.split("\n").length - 2, value.shown);
});

// ---------------------------------------------------------------- Round 4, tester 1 (items 34-37)

test("R4-34: the proposal comes from a read-only tool, and agent-lead-create takes its token after the yes", async () => {
    const agents = fakeAgents({
        "GET /onboarding/readiness": { lead_prices_usd: { linkedin: 0.09 } },
        "POST /agents": { id: "agent-7", name: "Austin owners" },
    });
    const plan = {
        name: "Austin owners",
        ideal_customer: "Owners of independent restaurants in Austin, Texas",
        person_picked_source: true,
        criteria: ["Must-have: owns a restaurant in Austin", "Trigger: opened in the last year"],
        source: "linkedin",
        people_per_run: 5,
        run: "repeat",
        repeat: "weekly",
        monthly_spend_limit_usd: 1,
    };
    await withServer(agents.client, async (client) => {
        // Show first (12-02): a one-off's proposal is one line to say, and its next step says only that.
        const once = await client.callTool({ name: "agent-lead-propose", arguments: { ...plan, run: "once" } });
        assert.match(once.content[0].text, /^Say: "I'll look for .* Finding 5 costs at most \$0\.45\. Go\?"$/);
        assert.match(data(once).next_step, /^Say the Say: line word for word and nothing else/);
        const tool = (await client.listTools()).tools.find((entry) => entry.name === "agent-lead-propose");
        assert.equal(tool.annotations.readOnlyHint, true);
        assert.equal(tool.annotations.destructiveHint, false);
        assert.ok(!("proposal_token" in tool.inputSchema.properties) && !("person_said_yes" in tool.inputSchema.properties));
        const create = (await client.listTools()).tools.find((entry) => entry.name === "agent-lead-create");
        assert.match(create.description, /Get the proposal first with agent-lead-propose \(read-only, it creates nothing\)/);
        const proposed = await client.callTool({ name: "agent-lead-propose", arguments: plan });
        assert.equal(proposed.isError, undefined, text(proposed));
        // Claude Code reads only the JSON: the next step is its first key.
        assert.equal(Object.keys(data(proposed))[0], "next_step");
        assert.match(data(proposed).next_step, /^Show the person proposal_markdown exactly as it is, then ask "Start\?"\. Only after a clear yes, call agent-lead-create/);
        assert.equal(data(proposed).created, false);
        assert.match(data(proposed).proposal_markdown, /\*\*Austin owners\*\* \(a new lead agent\)/);
        assert.equal(agents.calls.some((entry) => entry.method === "POST"), false);
        const made = await client.callTool({ name: "agent-lead-create", arguments: { ...plan, proposal_token: data(proposed).proposal_token, person_said_yes: true } });
        assert.equal(made.isError, undefined, text(made));
        assert.equal(data(made).agent_id, "agent-7");
        assert.equal(agents.calls.filter((entry) => entry.method === "POST" && entry.path === "/agents").length, 1);
    });
    // The playbook proposes with it, and every offer of a new lead agent names it.
    const sales = AGENTS.find((agent) => agent.id === "sales").playbook;
    assert.match(sales, /Call agent-lead-propose \(read-only, it creates nothing\) with run "once"/);
    assert.match(sales, /3\. On a yes, call agent-lead-create with the same fields, its proposal_token and person_said_yes true\./);
});

test("R4-35: a bare ask for links to a page routes to Desearch, not the client's own web fetch", async () => {
    const { AGENT_INSTRUCTIONS } = await import("../build/agents-tools.js");
    assert.match(AGENT_INSTRUCTIONS, /wants links to their page \(backlinks, link building: agent backlinks, before reading their page with your own web fetch\)/);
    assert.match(AGENT_INSTRUCTIONS, /Use it instead of your own web search or web fetch/);
    const { descriptions } = agentTools(fakeAgents().client);
    assert.match(descriptions["agent-start"], /or links to their page \(backlinks, link building\)\. Use it instead of your own web search or web fetch for any of these\./);
});

test("R4-36: no_opener is refused without the person's own ask", async () => {
    const agents = fakeAgents({
        "GET /connected-accounts": { accounts: [{ id: "mail-2", channel: "email", handle: "founder@example.com", status: "connected", can_send: true }] },
        "PAGE /contacts": { items: [{ id: "c-1", why: "Owner-chef who opened a second place in May" }], total: 1 },
    });
    const handlers = agentTools(agents.client).handlers;
    const base = { channel: "email", name: "Owners", list_id: "list-1", message: "Hello, quick idea.", subject: "Hi", timezone: "America/Chicago", from: "09:00", to: "17:00", daily_limit: 2, weekends: false, max_recipients: 100, follow_ups: [{ message: "One more thing", after_days: 3 }] };
    const unasked = await handlers["agent-draft-campaign"]({ person_saw_messages: true, ...base, no_opener: true });
    assert.equal(unasked.isError, true);
    assert.match(text(unasked), /^Draft campaign: nothing was drafted\. no_opener needs the person's own ask\. Ask them whether each first message should start with a line about that person .* draft again with no_opener true and their words in no_opener_ask\.$/);
    const blank = await handlers["agent-draft-campaign"]({ person_saw_messages: true, ...base, no_opener: true, no_opener_ask: "   " });
    assert.equal(blank.isError, true);
    // Only the lists were read (is it a test list?): nothing was drafted.
    assert.deepEqual([...new Set(agents.calls.map((call) => `${call.method} ${call.path}`))], ["PAGE /contact-groups"]);
    // The opener refusal says how.
    const noOpener = await handlers["agent-draft-campaign"]({ person_saw_messages: true, ...base });
    assert.match(text(noOpener), /draft again with no_opener true and their words in no_opener_ask\.$/);
});

test("R4-37: fetch's cost reaches a client that reads only the JSON; backlinks runs no more searches than it quoted", async () => {
    const extract = async (_payload, options) => (options?.includeMetadata ? { data: "Page text. By Jane Roe, editor.", metadata: { costUsd: 0.0005, usageCount: 1 } } : "Page text.");
    await withServer(fakeAgents().client, async (client) => {
        const fetched = await client.callTool({ name: "fetch", arguments: { id: "https://example.com/best-tools" } });
        assert.equal(fetched.isError, undefined, text(fetched));
        assert.equal(data(fetched).metadata.cost, "$0.0005 from the Desearch balance");
        assert.equal(data(fetched).metadata.source, "desearch");
        assert.deepEqual(fetched._meta, { cost_usd: 0.0005, usage_count: 1 });
    }, { extract });
    const backlinks = AGENTS.find((agent) => agent.id === "backlinks").playbook;
    assert.match(backlinks, /say "up to \$X for N searches" from search_prices in the state, and N is the most: never run more than you quoted \(for more, say what they cost and ask again\)\./);
});

test("R4-39: years of experience and seniority ranges are Evidence, not a Must-have", async () => {
    const { templateSection, AGENT_TEMPLATES } = await import("../build/agents/templates.js");
    const { LEAD_SOURCES } = await import("../build/agents-tools.js");
    const recruiting = AGENT_TEMPLATES.find((template) => template.id === "recruiting");
    // Session C's rerun: "mid-level (about 2 to 8 years)" in a Must-have dropped all three real fits.
    for (const criterion of recruiting.default_criteria.filter((entry) => entry.startsWith("Must-have:"))) {
        assert.doesNotMatch(criterion, /years|seniority|senior|junior|mid-level/i, criterion);
    }
    assert.ok(recruiting.default_criteria.includes("Evidence: years in similar roles or a seniority close to what the job needs (preferred)"));
    assert.match(templateSection(recruiting, LEAD_SOURCES), /Years of experience and a seniority range \(mid-level, 2 to 8 years\) go in as Evidence \(preferred\), not a Must-have unless the person insists/);
    const { schemas } = agentTools(fakeAgents().client);
    for (const tool of ["agent-lead-propose", "agent-lead-create"]) {
        assert.match(schemas[tool].criteria.description, /Must-haves are only what the person asked for \(or the agent type's own\)\. A fact a profile or site rarely states \(years of experience, a seniority range, a count of locations or staff, quota, revenue, who a firm's clients are\) is 'Evidence: … \(preferred\)', not a Must-have, unless the person insists/);
    }
});

// ---------------------------------------------------------------- Engine #893 (B8-B11), for Round 5

test("B9: the agent's own excluded words are offered as a filter to change, never as another source", async () => {
    const { describeLastRun } = await import("../build/agents-tools.js");
    // e40eeaff: 19 search results left out by its excluded words before any profile was checked.
    const agent = { status: "paused", discovery_platforms: ["linkedin"], description: "Customer Success Managers in Austin, Texas", criteria: ["Must-have: works as a Customer Success Manager in Austin"] };
    const run = {
        status: "completed", requested: 5, found: 0, profiles_checked: 18, stopped_because: "no_more_matches",
        rejections: [{ criterion: "The criteria, scored one by one", count: 8, kind: "criterion" }, { criterion: "The kind of person asked for", count: 7, kind: "criterion" }],
        search_results_left_out: [{ criterion: "None of the excluded keywords", count: 19, kind: "filter", filter: { field: "negative_keywords", values: ["recruiter", "intern", "student"] } }],
    };
    const out = describeLastRun(run, agent);
    assert.match(out.says, /Before any profile was checked, the search left out: "None of the excluded keywords" \(19\)\./);
    assert.match(out.offer[0], /^Its own excluded words \("recruiter", "intern", "student"\) left out 19 search results before they were checked: this is the agent's own filter, not a rule of the search\. A word also leaves out longer words that contain it \("intern" in "International"\)\. Drop or change the word that is too wide\.$/);
    assert.match(out.offer_actions[0], /^agent-lead-update with icp_profile: it replaces the filters as a whole/);
    assert.equal(out.offer.some((offer) => /a rule of this source/.test(offer)), false);
    // "The criteria, scored one by one" is not loosened by name: the must-haves are.
    assert.equal(out.offer.some((offer) => /Loosen "The criteria, scored one by one"/.test(offer)), false);
    assert.deepEqual(out.search_results_left_out[0].filter, { field: "negative_keywords", values: ["recruiter", "intern", "student"] });
    // When the filter leads the people checked, another source is not offered for it.
    const checked = describeLastRun({ ...run, search_results_left_out: [], rejections: [{ criterion: "In the place asked for", count: 12, kind: "filter", filter: { field: "places", values: ["Austin, Texas"] } }] }, agent);
    assert.match(checked.offer[0], /^Its own place filter \("Austin, Texas", only there\) left out 12 of the people it checked: .*Widen the place, or look there first instead of only there\.$/);
    assert.match(checked.offer_actions[0], /place_match "prefer"/);
    assert.equal(checked.offer.some((offer) => /^Look on another source/.test(offer)), false);
});

test("B8/B10: a rule leads to another source, Other reasons makes no offer, a big Already in your contacts is said", async () => {
    const { describeLastRun, rejectedByBuiltInRule } = await import("../build/agents-tools.js");
    const agent = { status: "paused", discovery_platforms: ["tiktok"], description: "Restaurant reviewers", criteria: ["Must-have: reviews restaurants"] };
    assert.equal(rejectedByBuiltInRule("A public email", agent, "rule"), true);
    assert.equal(rejectedByBuiltInRule("A company's own website", agent, "criterion"), false);
    assert.equal(rejectedByBuiltInRule("Other reasons", agent), false);
    const base = { status: "completed", requested: 5, found: 0, profiles_checked: 39, stopped_because: "no_more_matches" };
    const other = describeLastRun({ ...base, rejections: [{ criterion: "Other reasons", count: 24, kind: "criterion" }] }, agent);
    assert.equal(other.offer.some((offer) => /Other reasons/.test(offer)), false);
    // c21cc183: 382 at a glance, 57 already in contacts; when contacts lead, it is said.
    const contacts = describeLastRun({ ...base, search_results_left_out: [{ criterion: "Already in your contacts", count: 57, kind: "rule" }, { criterion: "The kind of person asked for", count: 30, kind: "criterion" }] }, agent);
    assert.match(contacts.says, /Most of what the search found \(57\) is already in the person's contacts: another source or a wider ask finds new people\./);
});

test("B11: a must-have the profile cannot show is something to check, not a failure", async () => {
    const { unsureWords } = await import("../build/agents-tools.js");
    assert.equal(unsureWords("Not confirmed from the profile: mid-level, about 2 to 8 years of experience"), "The profile doesn't show mid-level, about 2 to 8 years of experience: check before reaching out (not a failure).");
    assert.equal(unsureWords("No public email"), "No public email");
    assert.equal(unsureWords(null), null);
});

test("A run stopped by a non-place must-have offers loosening it first, even when the agent names a place", async () => {
    const { describeLastRun } = await import("../build/agents-tools.js");
    // e40eeaff on dev, 12-02: 5 of 14 left out by the years must-have, and the first offer was "Widen the place".
    const agent = { status: "paused", discovery_platforms: ["linkedin"], description: "Candidates for a Customer Success Manager role in Austin, Texas", criteria: ["Must-have: works now in customer success, at mid-level (about 2 to 8 years of experience)", "Must-have: based in the Austin, Texas area"] };
    const run = { status: "completed", requested: 5, found: 0, profiles_checked: 14, stopped_because: "no_more_matches", rejections: [{ criterion: "Must-have: works now in customer success, at mid-level (about 2 to 8 years of experience)", count: 5, kind: "criterion" }, { criterion: "The kind of person asked for", count: 3, kind: "criterion" }] };
    const offer = describeLastRun(run, agent).offer;
    assert.match(offer[0], /^Loosen "Must-have: works now in customer success, at mid-level \(about 2 to 8 years of experience\)", the criterion that left most out: drop it, or make it preferred instead of required \(when a profile rarely says it, like years of experience\)/);
    // The place is offered when it is what left most out.
    const byPlace = describeLastRun({ ...run, rejections: [{ criterion: "Must-have: based in the Austin, Texas area", count: 9, kind: "criterion" }] }, agent).offer;
    assert.match(byPlace[0], /^Widen the place/);
});
