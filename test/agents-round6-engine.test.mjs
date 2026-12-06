import assert from "node:assert/strict";
import test from "node:test";
import { registerAgentTools, describeLastRun, wholeCountry } from "../build/agents-tools.js";
import { data, allParts } from "./result-data.mjs";

// Round 6 engine items 18-20 (B's note, 12-02) on the MCP side: the skipped fund search, no "more countries"
// for a whole country, and the blocked-draft words that name the draft or campaign holding the people.

function fakeAgents(answers = {}) {
    const calls = [];
    const answer = (method, path) => {
        const found = answers[`${method} ${path}`];
        return typeof found === "function" ? found() : found ?? {};
    };
    return {
        calls,
        client: {
            workspaceId: async () => "ws-1",
            get: async (path, query) => (calls.push({ method: "GET", path, query }), answer("GET", path)),
            post: async (path, body) => (calls.push({ method: "POST", path, body }), answer("POST", path)),
            patch: async (path, body) => (calls.push({ method: "PATCH", path, body }), answer("PATCH", path)),
            delete: async (path) => (calls.push({ method: "DELETE", path }), answer("DELETE", path)),
            page: async (path) => (calls.push({ method: "PAGE", path }), { items: [], total: 0 }),
        },
    };
}

function handlersOf(agents) {
    const handlers = {};
    registerAgentTools((name, _title, _description, _schema, handler) => (handlers[name] = handler), agents, {
        topupUrl: "https://console.desearch.ai/billing",
        contactsPageUrl: "https://console-dev.desearch.ai/contacts",
    });
    return handlers;
}

// The investors agent of round 6 (27d3095d), as the service sends it.
const INVESTORS = {
    status: "paused",
    template_id: "investors",
    discovery_platforms: ["linkedin"],
    leads_per_run: 5,
    description: "US-based venture partners, principals, and active angel investors with a track record of investing at seed in restaurant technology or software for small businesses.",
    criteria: [
        "Must-have: Is based in the United States and currently invests as a venture partner, principal, or active angel.",
        "Must-have: Has a public seed-stage investment or works at a firm that publicly lists seed as an active investment stage.",
    ],
    icp_profile: { places: ["United States"], place_match: "must" },
};
const RUN = {
    status: "completed",
    requested: 5,
    found: 1,
    profiles_checked: 21,
    stopped_because: "no_more_matches",
    cost_cap_usd: 0.25,
    charged_usd: 0.05,
    search_charge_usd: 0,
    rejections: [{ criterion: "The criteria, scored one by one", count: 10, kind: "criterion" }],
    fallback: { source: "company", status: "skipped", reason: "cap_too_small", min_cost_usd: 0.45, people_per_run_needed: 10 },
};

test("18: a fund search skipped for a small run is said, and raising people per run to its number is the first offer", () => {
    const run = describeLastRun(RUN, INVESTORS);
    assert.deepEqual(run.fallback, { source: "company", status: "skipped", reason: "cap_too_small", min_cost_usd: 0.45, people_per_run_needed: 10 });
    assert.match(run.says, /It did not search funds too: that needs 10 people a run \(it costs at least \$0\.45\)\./);
    assert.equal(run.offer[0], "Searching funds too needs 10 people a run (it costs at least $0.45). Raise it to 10?");
    assert.equal(run.offer_actions[0], "agent-lead-update with people_per_run 10, after the person's yes to what a run can cost");
    // Round 7 item 22: with the most a run of that size costs, it is offered at that, "up to".
    const upTo = describeLastRun({ ...RUN, fallback: { ...RUN.fallback, people_per_run_needed: 9, run_cost_up_to_usd: 0.45 } }, INVESTORS);
    assert.equal(upTo.fallback.run_cost_up_to_usd, 0.45);
    assert.match(upTo.says, /It did not search funds too: that needs 9 people a run, up to \$0\.45 a run\./);
    assert.equal(upTo.offer[0], "Searching funds too needs 9 people a run. Raise it to 9? Up to $0.45 a run.");
    assert.doesNotMatch(upTo.says + upTo.offer.join(" "), /at least/);
    // Not twice: the plain "more people per run" offer of a budget stop gives way to it.
    const budget = describeLastRun({ ...RUN, stopped_because: "budget_used" }, INVESTORS).offer;
    assert.match(budget[0], /^Searching funds too needs 10 people a run/);
    assert.equal(budget.some((line) => line.startsWith("Ask for more people per run")), false);
    // Already at 10 a run, a fund search that ran, or everyone found: no such offer.
    assert.doesNotMatch(describeLastRun(RUN, { ...INVESTORS, leads_per_run: 10 }).offer.join("\n"), /Searching funds/);
    assert.doesNotMatch(describeLastRun({ ...RUN, fallback: { source: "company", status: "searched" } }, INVESTORS).offer.join("\n"), /Searching funds/);
    assert.deepEqual(describeLastRun({ ...RUN, found: 5, stopped_because: "enough_found" }, INVESTORS).offer, []);
    // A run that found nobody on an agent that is not paused still offers the pause first.
    const zero = describeLastRun({ ...RUN, found: 0 }, { ...INVESTORS, status: "idle" }).offer;
    assert.match(zero[0], /^Pause it/);
    assert.match(zero[1], /^Searching funds too/);
});

test("19: no 'more countries' for a whole country, nor when the fund search is what a bigger run adds", () => {
    assert.equal(wholeCountry(INVESTORS), true);
    assert.equal(wholeCountry({ ...INVESTORS, icp_profile: { places: ["Austin, Texas"] } }), false);
    assert.equal(wholeCountry({ ...INVESTORS, icp_profile: { places: ["UK", "Germany"] } }), true);
    // Without a place filter, from the words: "in the United States" is a country, "in Austin" is not.
    assert.equal(wholeCountry({ description: "Angel investors in the United States who back restaurant software." }), true);
    assert.equal(wholeCountry({ description: "Restaurant owners in Austin who take bookings by phone." }), false);
    assert.equal(wholeCountry({ description: "Anyone who posts about no-shows." }), false);

    const noFallback = { ...RUN, fallback: undefined };
    const offers = describeLastRun(noFallback, INVESTORS).offer;
    assert.doesNotMatch(offers.join("\n"), /more countries|Widen the place/);
    assert.match(offers[0], /^Loosen a must-have, or widen the kind of person or company/);
    // A city agent still gets the wider place.
    const city = { ...INVESTORS, template_id: "b2b-sales", icp_profile: { places: ["Austin, Texas"] }, description: "Restaurant owners in Austin, Texas.", criteria: ["Must-have: owns a restaurant in Austin."] };
    assert.match(describeLastRun(noFallback, city).offer[0], /^Widen the place/);
    // The fallback applies: its raise is the way to more, not the place.
    const withFallback = describeLastRun(RUN, { ...city, template_id: "investors" }).offer;
    assert.match(withFallback[0], /^Searching funds too/);
    assert.doesNotMatch(withFallback.join("\n"), /more countries|Widen the place/);
});

const LAUNCH = {
    ready: false,
    approval_token: null,
    recipients: 0,
    steps: [{ order: 1, kind: "email", subject: "Hi", body: "Hello", delay_hours: 0 }],
    pace: { daily_cap: 5, timezone: "UTC", window: { start: "09:00", end: "17:00" }, sending_days: [true, true, true, true, true, false, false] },
    cost: {},
};
const HELD_MESSAGE =
    'Nobody on this list can get this campaign. A person is in one campaign at a time: 1 person is in your draft "TableNest — Dallas first touch" (not sent yet), 2 people are in your campaign "TableNest — Houston" (1 already written to). Delete that draft, or remove them from it, to write to them here. 3 people already have a conversation with you, and more words to pass 300 characters.';

test("20: the no_recipients blocker keeps up to 500 characters, names who holds the people, and carries held_back", async () => {
    assert.ok(HELD_MESSAGE.length > 300 && HELD_MESSAGE.length <= 500);
    const blocker = {
        code: "no_recipients",
        message: HELD_MESSAGE,
        details: {
            held_back: {
                by_campaigns: [
                    { campaign_id: "camp-d", name: "TableNest — Dallas first touch", status: "draft", people: 1, written_to: 0 },
                    { campaign_id: "camp-h", name: "TableNest — Houston", status: "running", people: 2, written_to: 1 },
                ],
                already_contacted: 3,
            },
        },
    };
    const agents = fakeAgents({ "POST /campaigns/camp-1/preview": { launch: { ...LAUNCH, blockers: [blocker] } } });
    const preview = await handlersOf(agents.client)["agent-launch"]({ campaign_id: "camp-1" });
    const blockers = data(preview).blockers;
    assert.equal(blockers[0].message, HELD_MESSAGE);
    assert.deepEqual(blockers[0].held_back, {
        by_campaigns: [
            { campaign_id: "camp-d", name: "TableNest — Dallas first touch", status: "draft", people: 1, written_to: 0 },
            { campaign_id: "camp-h", name: "TableNest — Houston", status: "running", people: 2, written_to: 1 },
        ],
        already_contacted: 3,
    });
    // Said in the words too, so a client that reads only the text says who holds them.
    assert.match(allParts(preview), /Nobody can get this campaign yet: Nobody on this list can get this campaign\. A person is in one campaign at a time: 1 person is in your draft "TableNest — Dallas first touch" \(not sent yet\)/);
    assert.match(allParts(preview), /Tell the person this as written, with the drafts and campaigns it names \(each one's campaign_id is in held_back of the no_recipients blocker\)\./);

    // The old generic message still gets the plain words, and another blocker keeps its 300-character cap.
    const old = fakeAgents({
        "POST /campaigns/camp-1/preview": {
            launch: { ...LAUNCH, blockers: [{ code: "no_recipients", message: "No remaining saved contacts are available for this campaign." }, { code: "other", message: "x".repeat(450) }] },
        },
    });
    const oldPreview = data(await handlersOf(old.client)["agent-launch"]({ campaign_id: "camp-1" }));
    assert.match(oldPreview.blockers[0].message, /^Nobody on this list can get this campaign: each person was already written to/);
    assert.equal(oldPreview.blockers[0].held_back, undefined);
    assert.equal(oldPreview.blockers[1].message.length <= 300, true);
});
