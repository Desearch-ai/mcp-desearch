import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AgentsError } from "../build/agents-client.js";
import { createDesearchMcpServer } from "./helpers/standard-server.mjs";
import { data } from "./result-data.mjs";

// The person's Desearch account around the agents: what they spent, domains to send email from, the daily email.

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
    const client = new Client({ name: "agent-account", version: "0.0.1" });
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

const USAGE = {
    month: "2026-11",
    currency: "usd",
    total_usd: 7.254,
    by_kind: [
        { kind: "people_found", count: 120, amount_usd: 6, note: UPSTREAM },
        { kind: "messages", count: 40, amount_usd: 0.8 },
        { kind: "ai_replies", count: 9, amount_usd: 0.004 },
        { kind: "supplier_fee", count: 1, amount_usd: 0.25 },
        { kind: "other", count: 2, amount_usd: 0.2 },
    ],
    by_agent: [
        { agent_id: "agent-2", name: "Berlin | designers", amount_usd: 1.5, people: 30 },
        { agent_id: "agent-1", name: "Austin restaurant owners", amount_usd: 4.5, people: 90 },
        { agent_id: "agent-3", name: "Nothing yet", amount_usd: 0, people: 0 },
    ],
    by_day: [{ date: "2026-11-24", amount_usd: 7.254 }],
};

test("agent-spend: this month by kind in plain names, the total, the top lead agents and the billing link", async () => {
    const { client: agents, calls } = fakeAgents({ "GET /usage": USAGE });
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-spend");
        assert.equal(result.isError, undefined, text(result));
        assert.deepEqual(calls[0], { method: "GET", path: "/usage", query: { workspace_id: "ws-1" } });
        const shown = data(result).table_markdown;
        assert.equal(
            shown,
            [
                "**Spent in November 2026: $7.25**",
                "",
                "| What | For | How many | Amount |",
                "|---|---|---|---|",
                "| People found | each person (or company) a lead agent found, searched and scored, or the search itself when few matched | 120 | $6.00 |",
                "| Messages | messages sent, at the price per message shown before (on X, X's own price), plus any AI writing | 40 | $0.80 |",
                // A kind this server does not know is added up with "Other".
                "| Other | anything else, such as older agent runs | 3 | $0.45 |",
                "| Suggested replies | each answer Desearch wrote for you | 9 | under $0.01 |",
                "| **Total** | | | **$7.25** |",
                "",
                "By day:",
                "",
                "| Day | Amount |",
                "|---|---|",
                "| 2026-11-24 | $7.25 |",
                "",
                "Agents that spent most:",
                "",
                "| Lead agent | People found | Amount |",
                "|---|---|---|",
                "| Austin restaurant owners | 90 | $4.50 |",
                "| Berlin / designers | 30 | $1.50 |",
                "",
                // Searches the person runs in the chat are paid from the Desearch balance directly, not from this ledger.
                "Searches run in the chat (X, web, page reads, company lookups) are not in this table: each is paid from the Desearch balance when it runs, at the price said before it.",
                "",
                `[See billing in Desearch](${BILLING})`,
            ].join("\n")
        );
        assert.ok(text(result).startsWith("Show the person this exactly as it is"));
        assert.ok(text(result).includes(shown));
        assert.equal(data(result).total_usd, 7.254);
        assert.equal(data(result).billing_page, BILLING);
        assert.deepEqual(data(result).top_lead_agents.map((agent) => agent.agent_id), ["agent-1", "agent-2"]);
        assert.equal(text(result).includes(UPSTREAM), false);
        assert.equal(text(result).includes("supplier_fee"), false);

        await call(client, "agent-spend", { month: "2026-10" });
        assert.deepEqual(calls[1].query, { workspace_id: "ws-1", month: "2026-10" });
        const bad = await call(client, "agent-spend", { month: "October" });
        assert.equal(bad.isError, true);
        assert.equal(calls.length, 2);
    });
});

test("agent-spend says when nothing was spent, and when the spend cannot be read", async () => {
    await withServer(fakeAgents({ "GET /usage": { month: "2026-11", total_usd: 0, by_kind: [], by_agent: [] } }).client, async (client) => {
        const result = await call(client, "agent-spend");
        assert.match(text(result), /^Nothing was spent by the agents in November 2026\. Searches run in the chat .* \[See billing in Desearch\]/);
    });
    await withServer(fakeAgents({ "GET /usage": new AgentsError("unavailable", "Desearch Agents is not available right now. Try again in a moment.", 503) }).client, async (client) => {
        const result = await call(client, "agent-spend");
        assert.equal(result.isError, true);
        assert.match(text(result), /^Spend: Desearch Agents is not available right now/);
    });
});

test("the state carries this month's total when it can be read, and is whole without it", async () => {
    const readiness = { billing: { sending_allowed: true }, counts: {} };
    await withServer(fakeAgents({ "GET /onboarding/readiness": readiness, "GET /usage": USAGE, "GET /contact-groups": [] }).client, async (client) => {
        assert.equal(data(await call(client, "agent-status")).spent_this_month_usd, 7.25);
        assert.equal(data(await call(client, "agent-start", { agent: "sales" })).state.spent_this_month_usd, 7.25);
    });
    const unread = fakeAgents({ "GET /onboarding/readiness": readiness, "GET /usage": new AgentsError("http_404", "Not found (http_404)", 404), "GET /contact-groups": [] });
    await withServer(unread.client, async (client) => {
        const status = await call(client, "agent-status");
        assert.equal(status.isError, undefined);
        assert.equal("spent_this_month_usd" in data(status), false);
        assert.equal(data(status).sending_allowed, true);
    });
});

test("reading the spend is marked read-only", async () => {
    await withServer(fakeAgents().client, async (client) => {
        const tool = (await client.listTools()).tools.find((entry) => entry.name === "agent-spend");
        assert.equal(tool.annotations.readOnlyHint, true);
        assert.equal(tool.annotations.destructiveHint, false);
    });
});

// What the service answers since 2 Dec 2026: one year's price, paid once, and no renewal price.
const FOUND = [
    { domain: "tablenest.com", available: false, price_usd: null },
    { domain: "TableNest-Mail.com", available: true, price_usd: 12, registrar: UPSTREAM },
    { domain: "tablenest.io", available: true, price_usd: 39.99 },
    { domain: `${UPSTREAM}.com`, available: true, price_usd: 1 },
];

test("agent-domains-search: each domain, whether it is free, its one year (paid once, no renewal), the mailbox price, and why once", async () => {
    const { client: agents, calls } = fakeAgents({ "GET /domains/search": FOUND, "GET /domains/prices": { mailbox_monthly_usd: 3.5 } });
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-domains-search", { query: "tablenest" });
        assert.equal(result.isError, undefined, text(result));
        assert.deepEqual(calls.map((entry) => [entry.path, entry.query]), [
            ["/domains/search", { workspace_id: "ws-1", query: "tablenest" }],
            ["/domains/prices", { workspace_id: "ws-1" }],
        ]);
        assert.equal(
            data(result).table_markdown,
            [
                "| Domain | Available | One year |",
                "|---|---|---|",
                "| tablenest.com | no | — |",
                "| tablenest-mail.com | yes | $12.00 |",
                "| tablenest.io | yes | $39.99 |",
            ].join("\n")
        );
        const said = text(result);
        assert.match(said, /A mailbox on the domain costs \$3\.50 a month: the first month is paid with the domain, later months come from the Desearch balance until the mailbox is cancelled or the domain's year ends\./);
        assert.match(said, /The domain is paid once, for one year, and does not renew\. The total to buy is that year plus the first month of each mailbox \(up to 5\)\. Show that total in dollars, say the domain is paid for one year and does not renew, and buy with agent-domain-buy only after a clear yes to it\./);
        // No renewal is shown or promised any more (2 Dec 2026: a domain is paid for one year and does not renew).
        assert.doesNotMatch(said, /renewal|renews each|a year while|yearly/i);
        assert.deepEqual(data(result).domains[1], { domain: "tablenest-mail.com", available: true, one_year_usd: 12 });
        assert.equal(JSON.stringify(data(result)).includes("renewal"), false);
        assert.match(said, /say why in one sentence: Messages sent from a separate domain keep the person's main email's reputation safe/);
        assert.equal(data(result).mailbox_monthly_usd, 3.5);
        assert.equal(said.includes(UPSTREAM), false);
    });
    // Without the mailbox price the domains are still shown, and buying with mailboxes waits for it.
    const noPrice = fakeAgents({ "GET /domains/search": FOUND.slice(1, 2), "GET /domains/prices": new AgentsError("unavailable", UPSTREAM, 503) });
    await withServer(noPrice.client, async (client) => {
        const result = await call(client, "agent-domains-search", { query: "tablenest" });
        assert.equal(data(result).mailbox_monthly_usd, null);
        assert.match(text(result), /The mailbox price could not be read right now/);
    });
    await withServer(fakeAgents({ "GET /domains/search": [] }).client, async (client) => {
        assert.match(text(await call(client, "agent-domains-search", { query: "zzz" })), /^No domain found for that/);
    });
});

test("domains say plainly when they are not available yet", async () => {
    const off = new AgentsError("not_available", `${UPSTREAM} (not_available)`, 409);
    const { client: agents } = fakeAgents({ "GET /domains/search": off, "GET /domains/prices": off, "GET /domains": off, "POST /domains/orders": off });
    await withServer(agents, async (client) => {
        for (const [name, args] of [
            ["agent-domains-search", { query: "tablenest" }],
            ["agent-domains", {}],
            ["agent-domain-buy", { domain: "tablenest-mail.com", confirmed_total_usd: 12, person_said_yes: true }],
        ]) {
            const result = await call(client, name, args);
            assert.equal(result.isError, true, name);
            assert.match(text(result), /^Domains: buying a domain or mailboxes in Desearch isn't available yet, and nothing was bought or changed\./, name);
            assert.equal(text(result).includes(UPSTREAM), false, name);
        }
    });
});

test("agent-domains: the domains the person owns, until when each is paid, and their mailboxes", async () => {
    const { client: agents } = fakeAgents({
        "GET /domains": [
            {
                domain: "tablenest-mail.com",
                status: "active",
                expires_at: "2027-11-25T00:00:00Z",
                mailboxes: [
                    { email: "anna@tablenest-mail.com", status: "active" },
                    { email: "ben@tablenest-mail.com", status: "provisioning" },
                    { email: UPSTREAM, status: "active" },
                ],
            },
            { domain: "tablenest.io", status: "dns_pending", expires_at: null, mailboxes: [] },
        ],
    });
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-domains");
        assert.equal(
            data(result).table_markdown,
            [
                "| Domain | State | Paid until | Mailboxes |",
                "|---|---|---|---|",
                "| tablenest-mail.com | ready | 2027-11-25 | anna@tablenest-mail.com (ready), ben@tablenest-mail.com (being set up) |",
                "| tablenest.io | dns pending | — | — |",
            ].join("\n")
        );
        assert.equal(text(result).includes(UPSTREAM), false);
        // Paid once, for one year: no renewal date, price or switch (2 Dec 2026).
        assert.match(text(result), /A domain bought in Desearch is paid for one year and does not renew: on its "paid until" day it and its mailboxes stop\./);
        assert.equal(data(result).domains[0].paid_until, "2027-11-25T00:00:00Z");
        for (const field of ["renews_at", "auto_renew", "renewal_usd", "expires_at"]) assert.equal(field in data(result).domains[0], false, field);
        assert.doesNotMatch(text(result), /renewal|renews each|agent-domain-renewal/);
    });
    await withServer(fakeAgents({ "GET /domains": [] }).client, async (client) => {
        const none = await call(client, "agent-domains");
        assert.match(text(none), /^No domain yet\. .*agent-domains-search/);
    });
});

test("agent-domain-buy buys only after a yes to the total, and checks what it sends", async () => {
    const { client: agents, calls } = fakeAgents({ "POST /domains/orders": { order_id: "order-1", status: "provisioning", total_usd: 19, note: UPSTREAM } });
    const order = {
        domain: "TableNest-Mail.com",
        mailboxes: [
            { first_name: " Anna ", last_name: "Lopez", username: "Anna" },
            { first_name: "Ben", last_name: "Ortiz", username: "ben.ortiz" },
        ],
        confirmed_total_usd: 19,
    };
    await withServer(agents, async (client) => {
        for (const args of [
            { ...order, person_said_yes: false },
            { ...order, domain: "not a domain", person_said_yes: true },
            { ...order, mailboxes: [order.mailboxes[0], { ...order.mailboxes[1], username: "anna" }], person_said_yes: true },
            { ...order, mailboxes: Array.from({ length: 6 }, (_, index) => ({ first_name: "A", last_name: "B", username: `a${index}` })), person_said_yes: true },
            { ...order, mailboxes: [{ first_name: "A", last_name: "B", username: "a@b" }], person_said_yes: true },
        ]) {
            const refused = await call(client, "agent-domain-buy", args);
            assert.equal(refused.isError, true, JSON.stringify(args));
        }
        assert.equal(calls.length, 0);
        assert.match(text(await call(client, "agent-domain-buy", { ...order, person_said_yes: false })), /buy only after a clear yes to that total/);

        const bought = await call(client, "agent-domain-buy", { ...order, person_said_yes: true });
        assert.equal(bought.isError, undefined, text(bought));
        assert.deepEqual(calls[0].body, {
            workspace_id: "ws-1",
            domain: "tablenest-mail.com",
            mailboxes: [
                { first_name: "Anna", last_name: "Lopez", username: "anna" },
                { first_name: "Ben", last_name: "Ortiz", username: "ben.ortiz" },
            ],
            confirmed_total_usd: 19,
        });
        assert.match(calls[0].idempotencyKey, /^domain-order-[0-9a-f]{40}$/);
        assert.deepEqual(data(bought), {
            order_id: "order-1",
            state: "being set up",
            total_usd: 19,
            domain: "tablenest-mail.com",
            mailboxes: ["anna@tablenest-mail.com", "ben.ortiz@tablenest-mail.com"],
        });
        assert.match(text(bought), /^Bought: \$19\.00 was taken from the Desearch balance\./);
        assert.equal(text(bought).includes(UPSTREAM), false);
        // A retry right away is the same order.
        await call(client, "agent-domain-buy", { ...order, person_said_yes: true });
        assert.equal(calls[1].idempotencyKey, calls[0].idempotencyKey);
    });
});

test("agent-domain-buy: a changed price is asked again, an empty balance gets the top-up link", async () => {
    const order = { domain: "tablenest-mail.com", confirmed_total_usd: 12, person_said_yes: true };
    const changed = fakeAgents({ "POST /domains/orders": new AgentsError("price_changed", `${UPSTREAM} (price_changed)`, 409, { total_usd: 13.5 }) });
    await withServer(changed.client, async (client) => {
        const result = await call(client, "agent-domain-buy", order);
        assert.equal(result.isError, true);
        assert.equal(
            text(result),
            "Domain: not bought. The price changed: the total is now $13.50, not $12.00. Tell the person the new total and ask again; buy only after a clear yes to it, with confirmed_total_usd 13.5."
        );
    });
    const vague = fakeAgents({ "POST /domains/orders": new AgentsError("price_changed", "x (price_changed)", 409) });
    await withServer(vague.client, async (client) => {
        assert.match(text(await call(client, "agent-domain-buy", order)), /The price changed\. Search again with agent-domains-search/);
    });
    const broke = fakeAgents({ "POST /domains/orders": new AgentsError("insufficient_balance", `${UPSTREAM} (insufficient_balance)`, 402) });
    await withServer(broke.client, async (client) => {
        const result = await call(client, "agent-domain-buy", order);
        assert.equal(result.isError, true);
        assert.equal(
            text(result),
            `Domain: not bought. The Desearch balance is too low for $12.00. Give the person the top-up link: ${BILLING}. When they have topped up, buy again.`
        );
    });
});

test("buying a domain is marked as spending; finding and listing domains read only", async () => {
    await withServer(fakeAgents().client, async (client) => {
        const byName = Object.fromEntries((await client.listTools()).tools.map((tool) => [tool.name, tool]));
        assert.equal(byName["agent-domain-buy"].annotations.destructiveHint, true);
        assert.equal(byName["agent-domain-buy"].annotations.readOnlyHint, false);
        assert.equal(byName["agent-domain-buy"].annotations.idempotentHint, false);
        for (const name of ["agent-domains-search", "agent-domains"]) {
            assert.equal(byName[name].annotations.readOnlyHint, true, name);
            assert.equal(byName[name].annotations.destructiveHint, false, name);
        }
        assert.match(byName["agent-domain-buy"].description, /only after the person saw the domain, the mailboxes and the total in dollars \(from agent-domains-search\), heard that the domain is paid for one year and does not renew, and clearly said yes/);
        assert.doesNotMatch(byName["agent-domain-buy"].description, /renewal|yearly/i);
        // Domains do not renew: there is no tool to turn a renewal off or on (2 Dec 2026).
        assert.equal(byName["agent-domain-renewal"], undefined);
    });
});

const DIGEST = { enabled: true, timezone: "Europe/Berlin", recipient_email: "maya@example.com", last_sent_at: "2026-11-24T07:00:00Z", template: UPSTREAM };

test("agent-digest without arguments shows the daily email settings", async () => {
    const { client: agents, calls } = fakeAgents({ "GET /digest": DIGEST });
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-digest");
        assert.deepEqual(calls, [{ method: "GET", path: "/digest", query: { workspace_id: "ws-1" } }]);
        assert.deepEqual(data(result), {
            enabled: true,
            timezone: "Europe/Berlin",
            recipient_email: "maya@example.com",
            last_sent_at: "2026-11-24T07:00:00Z",
        });
        assert.match(text(result), /^The daily email is on: it goes to maya@example\.com, following the Europe\/Berlin time zone\. Last sent 2026-11-24\./);
        assert.equal(text(result).includes(UPSTREAM), false);
    });
    await withServer(fakeAgents({ "GET /digest": { enabled: false, timezone: "UTC", recipient_email: null, last_sent_at: null } }).client, async (client) => {
        assert.match(text(await call(client, "agent-digest")), /^The daily email is off\. Tell the person in one line, and offer to turn it on\./);
    });
});

test("agent-digest sets only what it is given, each change applied anew", async () => {
    const { client: agents, calls } = fakeAgents({ "PUT /digest": (sent) => ({ ...DIGEST, ...sent.body }) });
    await withServer(agents, async (client) => {
        const on = await call(client, "agent-digest", { enabled: true, timezone: "America/Chicago" });
        assert.deepEqual(calls[0].body, { workspace_id: "ws-1", enabled: true, timezone: "America/Chicago" });
        assert.match(text(on), /^Changed\. The daily email is on: it goes to maya@example\.com, following the America\/Chicago time zone\./);

        const off = await call(client, "agent-digest", { enabled: false });
        assert.deepEqual(calls[1].body, { workspace_id: "ws-1", enabled: false });
        assert.match(text(off), /^Changed\. The daily email is off\./);
        await call(client, "agent-digest", { recipient_email: "sales@example.com" });
        assert.deepEqual(calls[2].body, { workspace_id: "ws-1", recipient_email: "sales@example.com" });
        assert.notEqual(calls[0].idempotencyKey, calls[1].idempotencyKey);
        assert.match(calls[0].idempotencyKey, /^digest-/);

        // Refused before anything is written.
        assert.equal((await call(client, "agent-digest", { timezone: "Mars/Olympus" })).isError, true);
        assert.equal((await call(client, "agent-digest", { recipient_email: "not an email" })).isError, true);
        assert.equal(calls.length, 3);
    });
    await withServer(fakeAgents({ "PUT /digest": new AgentsError("unavailable", "Desearch Agents is not available right now. Try again in a moment.", 503) }).client, async (client) => {
        const result = await call(client, "agent-digest", { enabled: true });
        assert.equal(result.isError, true);
        assert.match(text(result), /^Daily email: Desearch Agents is not available right now/);
    });
});

test("the daily email setting is a write that destroys nothing", async () => {
    await withServer(fakeAgents().client, async (client) => {
        const tool = (await client.listTools()).tools.find((entry) => entry.name === "agent-digest");
        assert.equal(tool.annotations.readOnlyHint, false);
        assert.equal(tool.annotations.destructiveHint, false);
    });
});
