import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createDesearchMcpServer } from "./helpers/standard-server.mjs";
import { data } from "./result-data.mjs";

// The CRM board: where each saved person stands, their comments and moves,
// and moving them or adding a comment from the chat.

const UPSTREAM = "SupplierCo said: quota exceeded at supplier.example";

function fakeAgents(answers = {}) {
    const calls = [];
    const answer = (method, path, body) => {
        const found = answers[`${method} ${path}`];
        if (found instanceof Error) throw found;
        return typeof found === "function" ? found(body) : found ?? {};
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
            patch: async (path, body, idempotencyKey) => {
                calls.push({ method: "PATCH", path, body, idempotencyKey });
                return answer("PATCH", path, body);
            },
            delete: async (path, query) => {
                calls.push({ method: "DELETE", path, query });
                return answer("DELETE", path);
            },
            page: async (path, query) => {
                calls.push({ method: "PAGE", path, query });
                const value = answer("PAGE", path);
                return Array.isArray(value) ? { items: value, total: value.length } : value.items ? value : { items: [], total: 0 };
            },
        },
    };
}

async function withServer(agentsClient, fn) {
    const server = createDesearchMcpServer("dsr_test_key", {}, undefined, undefined, undefined, agentsClient);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "agent-board", version: "0.0.1" });
    try {
        await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
        await fn(client);
    } finally {
        await client.close();
        await server.close();
    }
}

const call = (client, name, args = {}) => client.callTool({ name, arguments: args });
const text = (result) => result.content[0].text;

const ANA = {
    id: "c-1",
    contact_group_id: "list-7",
    platform: "email",
    name: "Ana Lopez",
    position: "Owner",
    company: "Example Bistro",
    email: "ana@example-bistro.com",
    score: 91,
    status: "Warm",
    stage: "replied",
    tags: ["Book meeting"],
    owner: { ref: "m_secretref", name: "Maya Keller" },
    last_activity_at: "2026-11-27T09:00:00.000Z",
    comment_count: 2,
    metadata: { note: UPSTREAM },
};
const MAYA = { id: "c-2", contact_group_id: "list-7", platform: "telegram", handle: "maya_k", name: "Maya", status: "New", stage: "new", tags: [], last_activity_at: null, comment_count: 0 };
const BOARD = {
    total: 32,
    columns: [
        { stage: "new", name: "New", total: 30, items: [MAYA] },
        { stage: "contacted", name: "Contacted", total: 0, items: [] },
        { stage: "replied", name: "Replied", total: 2, items: [ANA] },
        { stage: "meeting", name: "Meeting", total: 0, items: [] },
        { stage: "won", name: "Won", total: 0, items: [] },
        { stage: "lost", name: "Lost", total: 0, items: [] },
        { stage: "closed", name: UPSTREAM, total: 4, items: [ANA] },
    ],
};

test("agent-board shows each stage's count and its people, as a table, with the link to the board", async () => {
    const { client: agents, calls } = fakeAgents({ "GET /contacts/board": BOARD });
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-board", { list_id: "list-7", tag: "Book meeting" });
        assert.equal(result.isError, undefined);
        assert.deepEqual(calls[0].query, { workspace_id: "ws-1", group_id: "list-7", tag: "Book meeting", limit: 10 });
        assert.equal(
            data(result).board_markdown,
            [
                "**New** 30 · **Contacted** 0 · **Replied** 2 · **Meeting** 0 · **Won** 0 · **Lost** 0",
                "",
                "### New (30)",
                "| # | Name | Score | Role | Status | Tags | Owner | Last activity | Comments |",
                "|---|---|---|---|---|---|---|---|---|",
                "| 1 | Maya | — | — | New | — | — | — | — |",
                "…and 29 more in New.",
                "",
                "### Replied (2)",
                "| # | Name | Score | Role | Status | Tags | Owner | Last activity | Comments |",
                "|---|---|---|---|---|---|---|---|---|",
                "| 1 | Ana Lopez | 91 | Owner · Example Bistro | Warm | Book meeting | Maya Keller | Nov 27 | 2 |",
                "…and 1 more in Replied.",
            ].join("\n")
        );
        assert.match(text(result), /\[Open the CRM board in Desearch\]\(https:\/\/console\.desearch\.ai\/crm\?group=list-7\)/);
        assert.deepEqual(data(result).columns.map((column) => column.stage), ["new", "contacted", "replied", "meeting", "won", "lost"]);
        assert.equal(data(result).columns[2].people[0].contact_id, "c-1");
        assert.equal(text(result).includes(UPSTREAM), false);
        assert.equal(text(result).includes("SupplierCo"), false);
        assert.equal(text(result).includes("m_secretref"), false);
    });
});

test("agent-board shows the person's own columns under their names, and leaves hidden ones out", async () => {
    const { client: agents, calls } = fakeAgents({
        "GET /contacts/board": {
            total: 3,
            columns: [
                { stage: "new", name: "To write", total: 1, items: [MAYA] },
                { stage: "c_proposal1", name: "Proposal sent", custom: true, total: 2, items: [{ ...ANA, status: "Proposal sent", stage: "c_proposal1" }] },
                { stage: "lost", name: "Lost", hidden: true, total: 5, items: [] },
            ],
        },
        "PATCH /contacts/c-1": (body) => ({ ...ANA, status: "Proposal sent", stage: body.stage }),
    });
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-board", { stage: "c_proposal1" });
        assert.equal(calls[0].query.stage, "c_proposal1");
        assert.match(data(result).board_markdown, /^\*\*To write\*\* 1 · \*\*Proposal sent\*\* 2$/m);
        assert.deepEqual(data(result).columns.map((column) => [column.stage, column.name, column.own]), [["new", "To write", false], ["c_proposal1", "Proposal sent", true]]);
        const moved = await call(client, "agent-contact-update", { person_said_yes: true, contact_id: "c-1", stage: "c_proposal1" });
        assert.equal(data(moved).stage, "c_proposal1");
        assert.deepEqual(calls.at(-1).body, { workspace_id: "ws-1", stage: "c_proposal1", author_kind: "assistant" });
    });
});

test("agent-board reads one stage, and says when nobody matches", async () => {
    const { client: agents, calls } = fakeAgents({ "GET /contacts/board": { total: 0, columns: [{ stage: "won", name: "Won", total: 0, items: [] }] } });
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-board", { stage: "won", q: "bistro", limit: 25 });
        assert.deepEqual(calls[0].query, { workspace_id: "ws-1", q: "bistro", stage: "won", limit: 25 });
        assert.match(text(result), /^Nobody on the board matches\./);
        const wrong = await call(client, "agent-board", { stage: "closed" });
        assert.equal(wrong.isError, true);
    });
});

test("agent-contact-timeline shows comments and moves, newest first, in plain words", async () => {
    const { client: agents, calls } = fakeAgents({
        "PAGE /contacts/c-1/activity": {
            items: [
                { id: "e-1", kind: "comment", text: "Wants a demo on Tuesday", author: { kind: "member", name: "Maya Keller", ref: "m_secret" }, created_at: "2026-11-27T10:00:00.000Z" },
                { id: "e-2", kind: "status", from_status: "Warm", to_status: "Meeting", from_stage: "replied", to_stage: "meeting", author: { kind: "assistant", name: null }, created_at: "2026-11-26T10:00:00.000Z" },
                { id: "e-3", kind: "status", from_status: "New", to_status: "Contacted", from_stage: "new", to_stage: "contacted", reason: "message_sent", author: { kind: "automatic", name: UPSTREAM }, created_at: "2026-11-25T10:00:00.000Z" },
                { id: "e-4", kind: "owner", owner_name: "Ana Lopez", author: { kind: "member", name: "Maya Keller" }, created_at: "2026-11-24T10:00:00.000Z" },
            ],
            total: 4,
        },
    });
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-contact-timeline", { contact_id: "c-1" });
        assert.deepEqual(calls[0].query, { workspace_id: "ws-1", limit: 50 });
        assert.equal(
            data(result).table_markdown,
            [
                "| When | Who | What |",
                "|---|---|---|",
                "| Nov 27 | Maya Keller | Wants a demo on Tuesday |",
                "| Nov 26 | An assistant | Moved from Replied to Meeting. |",
                "| Nov 25 | Desearch, by itself | Moved to Contacted: a message to them was sent. |",
                "| Nov 24 | Maya Keller | Now looked after by Ana Lopez. |",
            ].join("\n")
        );
        assert.equal(text(result).includes("m_secret"), false);
        assert.equal(text(result).includes(UPSTREAM), false);
    });
});

test("agent-contact-update moves a person by stage and adds a comment, both as the assistant's", async () => {
    const { client: agents, calls } = fakeAgents({
        "PATCH /contacts/c-1": (body) => ({ ...ANA, status: "Meeting", stage: body.stage }),
        "POST /contacts/c-1/comments": (body) => ({ id: "e-9", kind: "comment", text: body.text, author: { kind: "assistant", name: null }, created_at: "2026-11-27T11:00:00.000Z" }),
    });
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-contact-update", { person_said_yes: true, contact_id: "c-1", stage: "meeting", comment: "  Call booked for Tuesday 10:00. ", remove_tags: ["Book meeting"] });
        assert.equal(result.isError, undefined);
        assert.deepEqual(calls[0].body, { workspace_id: "ws-1", remove_tags: ["Book meeting"], stage: "meeting", author_kind: "assistant" });
        assert.deepEqual(calls[1].body, { workspace_id: "ws-1", text: "Call booked for Tuesday 10:00.", author_kind: "assistant" });
        assert.match(calls[1].idempotencyKey, /^contact-comment-/);
        assert.equal(data(result).stage, "meeting");
        assert.equal(data(result).status, "Meeting");
        assert.equal(data(result).comment.what, "Call booked for Tuesday 10:00.");
        assert.match(text(result), /^Changed\. The comment is on their timeline\./);

        // Only a comment: nothing else changes.
        const only = await call(client, "agent-contact-update", { person_said_yes: true, contact_id: "c-1", comment: "Sent the prices." });
        assert.equal(only.isError, undefined);
        assert.deepEqual(calls.slice(2).map((entry) => entry.method), ["POST"]);
        assert.equal(data(only).contact_id, "c-1");

        // A stage and a status at once is refused, and nothing is sent.
        const both = await call(client, "agent-contact-update", { person_said_yes: true, contact_id: "c-1", stage: "won", status: "Won" });
        assert.equal(both.isError, true);
        const wrong = await call(client, "agent-contact-update", { person_said_yes: true, contact_id: "c-1", stage: "closed" });
        assert.equal(wrong.isError, true);
        assert.equal(calls.length, 3);
    });
});

test("the board tools read only; the playbook offers them", async () => {
    await withServer(fakeAgents().client, async (client) => {
        const { tools } = await client.listTools();
        const byName = new Map(tools.map((tool) => [tool.name, tool]));
        for (const name of ["agent-board", "agent-contact-timeline"]) {
            assert.equal(byName.get(name)?.annotations?.readOnlyHint, true, name);
        }
        assert.equal(byName.get("agent-contact-update")?.annotations?.readOnlyHint, false);
        assert.match("c_proposal1", new RegExp(byName.get("agent-board").inputSchema.properties.stage.pattern));
    });
});
