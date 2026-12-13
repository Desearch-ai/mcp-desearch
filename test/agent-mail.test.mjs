import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AgentsError } from "../build/agents-client.js";
import { AGENT_TOOL_NAMES } from "../build/agents-tools.js";
import { createDesearchMcpServer } from "./helpers/standard-server.mjs";
import { data } from "./result-data.mjs";

// Mailboxes added to a domain later, a mailbox cancelled, and the reply
// instructions every suggested answer follows. A domain is paid once, for one
// year, and does not renew (2 Dec 2026), so there is no renewal to turn off or on.

// Text the agents service may have picked up from elsewhere. It must never reach a tool result.
const UPSTREAM = "SupplierCo said: quota exceeded at supplier.example";
const BILLING = "https://console.desearch.ai/billing";

function fakeAgents(answers = {}) {
    const calls = [];
    const answer = (method, path) => {
        const found = answers[`${method} ${path}`];
        if (found instanceof Error) throw found;
        return typeof found === "function" ? found(calls.at(-1)) : found ?? {};
    };
    const record = (method) => async (path, second, idempotencyKey) => {
        calls.push(method === "GET" || method === "DELETE" ? { method, path, query: second } : { method, path, body: second, idempotencyKey });
        return answer(method, path);
    };
    return {
        calls,
        client: {
            workspaceId: async () => "ws-1",
            get: record("GET"),
            post: record("POST"),
            patch: record("PATCH"),
            put: record("PUT"),
            delete: record("DELETE"),
            page: async () => ({ items: [], total: 0 }),
        },
    };
}

async function withServer(agentsClient, fn) {
    const server = createDesearchMcpServer("dsr_test_key", {}, undefined, undefined, undefined, agentsClient);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "agent-mail", version: "0.0.1" });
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

test("the new tools are listed", async () => {
    for (const name of ["agent-domain-mailboxes-add", "agent-domain-mailbox-cancel", "agent-reply-instructions"]) {
        assert.ok(AGENT_TOOL_NAMES.includes(name), name);
    }
    await withServer(fakeAgents().client, async (client) => {
        const tools = (await client.listTools()).tools;
        const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
        assert.equal(byName["agent-domain-mailboxes-add"].annotations.destructiveHint, true);
        assert.equal(byName["agent-domain-mailbox-cancel"].annotations.destructiveHint, true);
        for (const name of ["agent-domain-mailboxes-add", "agent-domain-mailbox-cancel", "agent-reply-instructions"]) {
            // The person reads only Desearch's own words: no other company is named.
            assert.match(byName[name].description, /Desearch|agent-domains|suggested/, name);
            assert.equal(byName[name].description.includes(UPSTREAM), false, name);
        }
    });
});

test("agent-domains: the day each domain is paid until (no renewal), each mailbox's price and paid-through date", async () => {
    const { client: agents } = fakeAgents({
        "GET /domains": [
            {
                // What GET /domains answers since 2 Dec 2026: no renews_at, auto_renew or renewal_usd.
                domain: "tablenest-mail.com", status: "active", expires_at: "2027-11-25T00:00:00Z",
                managed_here: true, mailbox_monthly_usd: 7,
                mailboxes: [
                    { email: "anna@tablenest-mail.com", status: "active", monthly_usd: 7, paid_through: "2026-12-20T00:00:00Z" },
                    { email: "old@tablenest-mail.com", status: "canceled", monthly_usd: null, paid_through: null },
                    { email: "max@tablenest-mail.com", status: "setting_up", monthly_usd: 7, paid_through: "2026-12-26T00:00:00Z" },
                ],
            },
            { domain: "tablenest.io", status: "active", expires_at: "2027-01-10T00:00:00Z", managed_here: true, mailboxes: [], note: UPSTREAM },
        ],
    });
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-domains");
        assert.equal(
            data(result).table_markdown,
            [
                "| Domain | State | Paid until | Mailboxes |",
                "|---|---|---|---|",
                "| tablenest-mail.com | ready | 2027-11-25 | anna@tablenest-mail.com (ready, $7.00/month paid to 2026-12-20), old@tablenest-mail.com (cancelled), max@tablenest-mail.com (being set up, $7.00/month paid to 2026-12-26) |",
                "| tablenest.io | ready | 2027-01-10 | — |",
            ].join("\n")
        );
        assert.equal(data(result).domains[0].changeable_here, true);
        assert.equal(data(result).domains[0].mailbox_monthly_usd, 7);
        assert.equal(text(result).includes(UPSTREAM), false);
    });
});

test("agent-domain-mailboxes-add adds only after a yes to the total, and sends the mailboxes and that total", async () => {
    const { client: agents, calls } = fakeAgents({ "POST /domains/tablenest-mail.com/mailboxes": { order_id: "order-2", status: "setting_up", total_usd: 14, note: UPSTREAM } });
    const order = {
        domain: "TableNest-Mail.com",
        mailboxes: [
            { first_name: " Max ", last_name: "Ray", username: "Max" },
            { first_name: "Zoe", last_name: "Lin", username: "zoe.lin" },
        ],
        confirmed_total_usd: 14,
    };
    await withServer(agents, async (client) => {
        for (const args of [
            { ...order, person_said_yes: false },
            { ...order, domain: "not a domain", person_said_yes: true },
            { ...order, mailboxes: [order.mailboxes[0], { ...order.mailboxes[1], username: "max" }], person_said_yes: true },
            { ...order, mailboxes: [], person_said_yes: true },
        ]) {
            const refused = await call(client, "agent-domain-mailboxes-add", args);
            assert.equal(refused.isError, true, JSON.stringify(args));
        }
        assert.equal(calls.length, 0);
        assert.match(text(await call(client, "agent-domain-mailboxes-add", { ...order, person_said_yes: false })), /add them only after a clear yes to that total/);

        const added = await call(client, "agent-domain-mailboxes-add", { ...order, person_said_yes: true });
        assert.equal(added.isError, undefined, text(added));
        assert.equal(calls[0].path, "/domains/tablenest-mail.com/mailboxes");
        assert.deepEqual(calls[0].body, {
            workspace_id: "ws-1",
            mailboxes: [
                { first_name: "Max", last_name: "Ray", username: "max" },
                { first_name: "Zoe", last_name: "Lin", username: "zoe.lin" },
            ],
            confirmed_total_usd: 14,
        });
        assert.match(calls[0].idempotencyKey, /^domain-mailboxes-[0-9a-f]{40}$/);
        assert.deepEqual(data(added), { order_id: "order-2", state: "being set up", total_usd: 14, domain: "tablenest-mail.com", mailboxes: ["max@tablenest-mail.com", "zoe.lin@tablenest-mail.com"] });
        assert.match(text(added), /^Added: \$14\.00 was taken from the Desearch balance for the first month\./);
        assert.equal(text(added).includes(UPSTREAM), false);
    });
});

test("agent-domain-mailboxes-add: a changed price is asked again; no room, a taken address and an empty balance are said plainly", async () => {
    const order = { domain: "tablenest-mail.com", mailboxes: [{ first_name: "Max", last_name: "Ray", username: "max" }], confirmed_total_usd: 7, person_said_yes: true };
    const cases = [
        [new AgentsError("price_changed", `${UPSTREAM} (price_changed)`, 409, { total_usd: 8 }), "Mailboxes: not added. The price changed: the total is now $8.00, not $7.00. Tell the person the new total and ask again; add them only after a clear yes, with confirmed_total_usd 8."],
        [new AgentsError("mailbox_limit_reached", `${UPSTREAM} (mailbox_limit_reached)`, 409, { available_mailboxes: 0 }), "Mailboxes: not added. A domain holds at most 5 mailboxes; this one has room for 0 more."],
        [new AgentsError("mailbox_taken", `${UPSTREAM} (mailbox_taken)`, 409, { email: "max@tablenest-mail.com" }), "Mailboxes: not added. max@tablenest-mail.com is already used on this domain (a cancelled one stays taken). Ask the person for another name before the @."],
        [new AgentsError("insufficient_balance", `${UPSTREAM} (insufficient_balance)`, 402), `Mailboxes: not added. The Desearch balance is too low for $7.00. Give the person the top-up link: ${BILLING}. When they have topped up, add them again.`],
    ];
    for (const [error, said] of cases) {
        await withServer(fakeAgents({ "POST /domains/tablenest-mail.com/mailboxes": error }).client, async (client) => {
            const result = await call(client, "agent-domain-mailboxes-add", order);
            assert.equal(result.isError, true);
            assert.equal(text(result), said);
        });
    }
});

test("agent-domain-mailbox-cancel cancels only after a yes, says what stopped and that the paid month is not refunded", async () => {
    const { client: agents, calls } = fakeAgents({
        "DELETE /domains/tablenest-mail.com/mailboxes/anna%40tablenest-mail.com": {
            email: "anna@tablenest-mail.com", status: "canceled", already_canceled: false, paid_until: "2026-12-20T00:00:00Z",
            campaigns: { paused: [{ id: "camp-1", name: "Berlin", note: UPSTREAM }], sender_removed: [{ id: "camp-2", name: "Munich" }] },
        },
    });
    await withServer(agents, async (client) => {
        const refused = await call(client, "agent-domain-mailbox-cancel", { email: "anna@tablenest-mail.com", person_said_yes: false });
        assert.equal(refused.isError, true);
        assert.match(text(refused), /the month already paid is not refunded/);
        assert.equal((await call(client, "agent-domain-mailbox-cancel", { email: "not an address", person_said_yes: true })).isError, true);
        assert.equal(calls.length, 0);

        const result = await call(client, "agent-domain-mailbox-cancel", { email: "Anna@TableNest-Mail.com", person_said_yes: true });
        assert.equal(result.isError, undefined, text(result));
        assert.deepEqual(calls[0], { method: "DELETE", path: "/domains/tablenest-mail.com/mailboxes/anna%40tablenest-mail.com", query: { workspace_id: "ws-1" } });
        assert.equal(
            text(result).split("\n\n")[0],
            "Cancelled anna@tablenest-mail.com. It sends nothing more and nothing more is taken for it. The month already paid (until 2026-12-20) is not refunded. Paused 1 campaign that sent only from it: tell the person. 1 email campaign keeps sending from its other mailboxes. Conversations and contacts stay."
        );
        assert.deepEqual(data(result).paused, [{ campaign_id: "camp-1", name: "Berlin" }]);
        assert.equal(text(result).includes(UPSTREAM), false);
    });
    await withServer(fakeAgents({ "DELETE /domains/tablenest-mail.com/mailboxes/anna%40tablenest-mail.com": new AgentsError("not_managed_here", `${UPSTREAM} (not_managed_here)`, 409) }).client, async (client) => {
        assert.match(text(await call(client, "agent-domain-mailbox-cancel", { email: "anna@tablenest-mail.com", person_said_yes: true })), /paid by card where it was bought/);
    });
});

test("agent-domain-renewal is gone: a domain is paid for one year and does not renew, and no tool promises a renewal", async () => {
    assert.equal(AGENT_TOOL_NAMES.includes("agent-domain-renewal"), false);
    const { client: agents, calls } = fakeAgents();
    await withServer(agents, async (client) => {
        const tools = (await client.listTools()).tools;
        assert.equal(tools.some((tool) => tool.name === "agent-domain-renewal"), false);
        // No description points at it, and none says a domain renews.
        for (const tool of tools) {
            assert.equal(tool.description.includes("agent-domain-renewal"), false, tool.name);
            assert.doesNotMatch(tool.description, /renewal|renews each|yearly/i, tool.name);
        }
        const called = await call(client, "agent-domain-renewal", { domain: "tablenest-mail.com", auto_renew: true, person_said_yes: true });
        assert.equal(called.isError, true);
        assert.equal(calls.some((entry) => entry.method === "PATCH"), false);
    });
});

test("agent-reply-instructions reads them, and sets the exact text only once the person agreed", async () => {
    const { client: agents, calls } = fakeAgents({
        "GET /inbox-automation/instructions": { prompt_context: "Book a call: https://cal.example/anna.", updated_at: "2026-11-25T10:00:00Z", policy_id: UPSTREAM },
        "PUT /inbox-automation/instructions": (last) => ({ prompt_context: last.body.prompt_context, updated_at: "2026-11-26T10:00:00Z" }),
    });
    await withServer(agents, async (client) => {
        const read = await call(client, "agent-reply-instructions");
        assert.match(text(read), /^The reply instructions every suggested answer follows:\n\nBook a call: https:\/\/cal\.example\/anna\./);
        assert.equal(text(read).includes(UPSTREAM), false);
        assert.deepEqual(calls[0], { method: "GET", path: "/inbox-automation/instructions", query: { workspace_id: "ws-1" } });

        const unasked = await call(client, "agent-reply-instructions", { text: "Never promise a discount." });
        assert.equal(unasked.isError, true);
        assert.equal(calls.length, 1);

        const set = await call(client, "agent-reply-instructions", { text: " Book a call: https://cal.example/anna.\r\nNever promise a discount. ", person_agreed: true });
        assert.deepEqual(calls[1].body, { workspace_id: "ws-1", prompt_context: "Book a call: https://cal.example/anna.\nNever promise a discount." });
        assert.match(text(set), /^Saved\. Every suggested or automatic answer follows these/);
        const cleared = await call(client, "agent-reply-instructions", { text: "", person_agreed: true });
        assert.deepEqual(calls[2].body, { workspace_id: "ws-1", prompt_context: null });
        assert.match(text(cleared), /^Cleared\./);
    });
    await withServer(fakeAgents({ "GET /inbox-automation/instructions": { prompt_context: null } }).client, async (client) => {
        assert.match(text(await call(client, "agent-reply-instructions")), /^No reply instructions yet\./);
    });
});
