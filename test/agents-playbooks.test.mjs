import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { AGENTS, AGENT_IDS, findAgent } from "../build/agents/index.js";
import { AGENT_TOOL_NAMES } from "../build/agents-tools.js";

// The product name that Desearch Agents replaces must not reach a client.
// This repository is public, so the name is kept here only as SHA-256 hashes
// of its spellings (one word, and two words); supplier names are kept out by review.
const NEVER_NAMED = new Set([
    "a03e9dfbe6bc128246e2d919e6cdea81a5363af71aa5b932cf744314be18dad8",
    "76f6778b543f574a4eb83f585e1700fe875971ff9a90ff9df77cf31fcc8d9b97",
]);
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
/** Every word and every pair of neighbouring words of a text, lower case. */
function wordsAndPairs(text) {
    const words = text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    return [...words, ...words.slice(1).map((word, index) => `${words[index]} ${word}`)];
}

// Tools a playbook may tell the assistant to call.
const TOOL_PATTERN = /\b(agent-[a-z-]+|people-search|company-search|company-enrich|search-api|fetch)\b/g;
const AGENT_TOOLS = new Set(AGENT_TOOL_NAMES);

test("every agent has a playbook, and none uses the old product name", () => {
    assert.deepEqual(AGENTS.map((agent) => agent.id), [...AGENT_IDS]);
    for (const agent of AGENTS) {
        assert.equal(findAgent(agent.id), agent);
        for (const text of [agent.title, agent.summary, agent.when, agent.playbook]) {
            for (const term of wordsAndPairs(text)) {
                assert.equal(NEVER_NAMED.has(sha256(term)), false, `${agent.id} names the old product`);
            }
        }
        assert.ok(agent.playbook.length > 800 && agent.playbook.length < 17000, `${agent.id} playbook size`);
    }
    assert.equal(findAgent("nope"), undefined);
});

test("every playbook makes the person approve cost and sending", () => {
    for (const agent of AGENTS) {
        const text = agent.playbook;
        assert.match(text, /say what it will cost in dollars/);
        assert.match(text, /wait for a clear yes/);
        assert.match(text, /A yes to one step is not a yes to the next/);
        assert.match(text, /Never start a campaign or send a reply the person has not approved/);
        assert.match(text, /End every answer with one next step/);
        assert.match(text, /top-up link/);
        assert.match(text, /Only on a clear yes call agent-launch/);
    }
});

test("playbooks call only agent tools that exist", () => {
    for (const agent of AGENTS) {
        for (const [name] of agent.playbook.matchAll(TOOL_PATTERN)) {
            if (name.startsWith("agent-")) {
                assert.ok(AGENT_TOOLS.has(name), `${agent.id} calls unknown tool ${name}`);
            }
        }
    }
});

test("every Desearch tool a playbook names is one the server offers", async () => {
    const { createDesearchMcpServer } = await import("./helpers/standard-server.mjs");
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
    const server = createDesearchMcpServer("dsr_test_key", {}, undefined, undefined, undefined, null);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "playbook-tools", version: "0.0.1" });
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
    const offered = new Set([...(await client.listTools()).tools.map((tool) => tool.name), ...AGENT_TOOL_NAMES]);
    await client.close();
    const named = /\b(agent-[a-z-]+|people-[a-z-]+|company-[a-z-]+|monitor-[a-z-]+|x-[a-z-]+|search-api|web-search|fetch|extract)\b/g;
    for (const agent of AGENTS) {
        for (const [name] of agent.playbook.matchAll(named)) assert.ok(offered.has(name), `${agent.id} names ${name}, which the server does not offer`);
    }
    // The ways to find customers point at the tools that do them.
    const sales = AGENTS.find((agent) => agent.id === "sales").playbook;
    for (const tool of ["agent-lead-create", "x-search", "search-api", "monitor-create", "x-post-replies", "company-enrich", "agent-import-link", "agent-save-list", "agent-replies", "agent-campaign-report", "agent-reply-mode", "agent-contacts", "agent-group-delete", "agent-signals", "people-search"]) {
        assert.ok(sales.includes(tool), `the Sales playbook should use ${tool}`);
    }
});

test("the Sales playbook has a Buying signals way: signals, the right person, the signal kept as why, openers", () => {
    const sales = AGENTS.find((agent) => agent.id === "sales").playbook;
    assert.match(sales, /G\. Buying signals \(accounts the person names, or companies a lead agent found\): agent-signals finds who raised money, is hiring or got a new leader/);
    // E2E 12-01: the dry run's price is said before the searches (A1).
    assert.match(sales, /its dry_run says how many and max_usd, say both first/);
    // Its own answer gives the next steps (company-enrich or people-search, the signal as "why", its link as source_url).
    assert.match(sales, /show its line and table as given, then follow its next steps \(the right person at each, saved with the signal as "why", then openers\)/);
    assert.match(sales, /Fill-ins: only \{\{first_name\}\}, \{\{name\}\}, \{\{position\}\}, \{\{location\}\} and \{\{opener\}\}\./);
    // Every first message opens with the person's own line, from their signal or why.
    // Round 3: the opener uses what in their why is not a criterion, never a must-have repeated.
    assert.match(sales, /start with \{\{opener\}\}, one per person in "openers", written from the detail in their why or signal that is not a criterion \(an opening, the format, the owner-chef\), never a must-have repeated \(at most 25 words, specific, no flattery, nothing made up\)/);
    assert.match(sales, /at most three sentences counting the opener/);
    assert.match(sales, /"Write to them" always means a campaign draft/);
    // The two lines themselves ("Nothing sends until you approve it." and the review link) come in the draft's own result.
    assert.match(sales, /Show its table of first lines and the two lines under it as given\./);
    // people-search only for the person at a named account, never to find customers in general.
    assert.match(sales, /people-search or company-search only find the person at a named account \(way G\)/);
    // A new account's first searches are free (a one-time allowance for agents). Show first (12-02): the
    // first-minute example search is gone (the one-off run is the first result), and so is its exception.
    assert.match(sales, /A new account gets its first searches from a one-time free allowance \("Spend this month" on the Agents page shows it\)\./);
    assert.equal(sales.includes("example search"), false);
    assert.ok(sales.length < 17000, `${sales.length}`);
});
