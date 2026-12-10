import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AgentsError, createAgentsClient } from "../build/agents-client.js";
import { AGENTS_BETA_LINE, AGENT_TOOL_NAMES, registerAgentTools } from "../build/agents-tools.js";
import { createDesearchMcpServer } from "./helpers/standard-server.mjs";

// Agents ships as Beta, behind the console's Agents switch (release plan v3, section 2).

const CONFIG = {
    linkUrl: "https://console.example.test/functions/v1/agents-link",
    apiBase: "https://agents.example.test/v1",
    topupUrl: "https://console.example.test/billing",
    connectPageUrl: null,
    importPageUrl: "https://console.example.test/agents/import",
    contactsPageUrl: null,
    inboxPageUrl: null,
    campaignsPageUrl: null,
    whatsappPageUrl: null,
    instagramPageUrl: null,
    billingPageUrl: null,
    ownMailboxPageUrl: null,
};
const OFF_SAY = `Say: "Desearch Agents isn't available right now."`;

function agentTools(client) {
    const handlers = {};
    registerAgentTools((name, _title, _description, _schema, handler) => {
        handlers[name] = handler;
    }, client, { topupUrl: CONFIG.topupUrl, importPageUrl: CONFIG.importPageUrl, connectPageUrl: "https://console.example.test/accounts/connect", webSearch: async () => {
        throw new Error("no search with Agents off");
    } });
    return handlers;
}

/** An agents client whose console link answers `answer` (status and JSON body). */
function linkAnswering(answer) {
    const fetchImpl = async () => ({ status: answer.status, text: async () => JSON.stringify(answer.body) });
    return createAgentsClient("dsr_key", CONFIG, fetchImpl);
}

const all = (result) => result.content.map((part) => part.text).join("\n");

test("the instructions say Agents (beta) once, and only where the agent tools are on", async () => {
    const instructions = async (agentsClient) => {
        const server = createDesearchMcpServer("dsr_test_key", {}, undefined, undefined, undefined, agentsClient);
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        const client = new Client({ name: "beta", version: "0.0.1" });
        try {
            await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
            return client.getInstructions() ?? "";
        } finally {
            await client.close();
            await server.close();
        }
    };
    const on = await instructions({ workspaceId: async () => "ws-1" });
    assert.ok(on.startsWith("Desearch Agents (beta): "), on.slice(0, 60));
    assert.equal(on.split("(beta)").length - 1, 1);
    assert.equal((await instructions(null)).includes("(beta)"), false);
});

test("the first agent-status answer says Agents (beta) first and alone; later answers do not repeat it", async () => {
    const client = {
        workspaceId: async () => "ws-1",
        get: async () => ({}),
        page: async () => ({ items: [], total: 0 }),
    };
    const handlers = agentTools(client);
    const first = await handlers["agent-status"]({});
    assert.equal(first.content[0].text, `Say: "${AGENTS_BETA_LINE}"`);
    assert.equal(AGENTS_BETA_LINE, "Agents (beta): results and prices can change.");
    assert.equal(all(first).split("(beta)").length - 1, 1);
    const second = await handlers["agent-status"]({});
    assert.equal(all(second).includes("(beta)"), false);
});

test("the console's Agents switch: agents-link's 403 agents_unavailable is said in plain words, not as a sign-in problem", async () => {
    // Always our own sentence (S1): the console's text is never shown.
    // The console's answer (A1 contract, 12-05) first, then other spellings.
    for (const body of [
        { error: "agents_unavailable", message: "Agents isn't available on this account yet." },
        { error: "agents_unavailable" },
        { error: { code: "agents_unavailable" } },
        { error: "agents_off", message: "See https://example.test for why" },
    ]) {
        await assert.rejects(linkAnswering({ status: 403, body }).workspaceId(), (error) => {
            assert.ok(error instanceof AgentsError);
            assert.equal(error.code, "agents_unavailable");
            assert.equal(error.message, "Desearch Agents isn't available right now.");
            return true;
        });
    }
    // The switch cannot be read: the console answers 502 unavailable, which is the usual "try again in a moment".
    await assert.rejects(linkAnswering({ status: 502, body: { error: "unavailable" } }).workspaceId(), (error) => {
        assert.equal(error.code, "unavailable");
        return true;
    });
    // A 403 without the switch's code is still the sign-in answer.
    await assert.rejects(linkAnswering({ status: 403, body: { error: "sign_in_required" } }).workspaceId(), (error) => {
        assert.equal(error.code, "sign_in_required");
        return true;
    });
});

test("the switch's refusal from the agents service (agents-fund's agents_unavailable passed on) is said without a code", async () => {
    const answers = [
        { status: 200, body: { linked: true, organization_id: "org-1", workspace_id: "ws-1", api_key: "engine-key" } },
        { status: 403, body: { error: { code: "agents_unavailable", message: "Raw text from the service" } } },
    ];
    const fetchImpl = async () => {
        const answer = answers.shift();
        return { status: answer.status, text: async () => JSON.stringify(answer.body) };
    };
    const client = createAgentsClient("dsr_key", CONFIG, fetchImpl);
    await assert.rejects(client.get("/agents"), (error) => {
        assert.equal(error.code, "agents_unavailable");
        assert.equal(error.message, "Desearch Agents isn't available right now.");
        return true;
    });
});

test("with Agents off, every agent tool says so first, word for word, and does nothing", async () => {
    const off = new AgentsError("agents_unavailable", "Desearch Agents isn't available right now.", 403);
    const writes = [];
    const refuse = async () => {
        throw off;
    };
    const write = async (path) => {
        writes.push(path);
        throw off;
    };
    const client = {
        workspaceId: async () => {
            throw off;
        },
        get: refuse,
        post: write,
        patch: write,
        put: write,
        delete: write,
        page: refuse,
    };
    const handlers = agentTools(client);
    const lead = {
        name: "Dallas restaurants",
        ideal_customer: "Owners of independent restaurants in Dallas",
        criteria: ["Must-have: owns a restaurant", "Must-have: in Dallas"],
        source: "companies",
        run: "once",
        people_per_run: 5,
        repeat: "weekly",
    };
    for (const [name, args] of [
        ["agent-start", {}],
        ["agent-start", { agent: "sales", ask: "Find restaurants in Dallas" }],
        ["agent-status", {}],
        ["agent-lead-propose", lead],
        ["agent-import-link", {}],
        ["agent-signals", { accounts: ["acme.com"], days: 30, dry_run: false }],
        ["agent-leads", {}],
        ["agent-campaigns", {}],
    ]) {
        const result = await handlers[name](args);
        assert.equal(result.isError, true, name);
        assert.equal(result.content[0].text.split("\n")[0], OFF_SAY, name);
        assert.match(result.content[0].text, /Nothing was done\. Do not try again/, name);
        assert.equal(all(result).includes("(beta)"), false, name);
    }
    // Nothing was written.
    assert.deepEqual(writes, []);

    // B8 I2: every agent tool, whatever its arguments, answers the same and asks nothing else of the service.
    const asked = [];
    const counting = Object.fromEntries(Object.entries(client).map(([name, method]) => [name, async (...args) => (asked.push(name), method(...args))]));
    const every = agentTools(counting);
    assert.deepEqual(Object.keys(every).sort(), [...AGENT_TOOL_NAMES].sort());
    for (const name of AGENT_TOOL_NAMES) {
        asked.length = 0;
        const result = await every[name]({});
        assert.equal(result.isError, true, name);
        assert.equal(result.content[0].text.split("\n")[0], OFF_SAY, name);
        assert.deepEqual(asked, ["workspaceId"], name);
    }
    assert.deepEqual(writes, []);
});

test("Agents turned off between the link and a call: the service's refusal is the tools' one answer, whatever the tool does with errors", async () => {
    const off = new AgentsError("agents_unavailable", "Desearch Agents isn't available right now.", 403);
    // The link is still kept (Agents was on a moment ago); the service then passes on the console's refusal.
    const client = {
        workspaceId: async () => "ws-1",
        get: async (path) => {
            if (path === "/conversations/conv-1/messages") return [{ id: "m1", direction: "inbound" }];
            if (path === "/campaigns/setup") throw off;
            if (path === "/connected-accounts") return { accounts: [] };
            return {};
        },
        page: async () => ({ items: [], total: 0 }),
        post: async () => {
            throw off;
        },
    };
    const handlers = agentTools(client);
    // agent-reply's own refusal words would have said "Reply: not sent. ... (agents_unavailable)".
    const reply = await handlers["agent-reply"]({ conversation_id: "conv-1", message: "Thanks!", person_said_yes: true });
    assert.equal(reply.isError, true);
    assert.equal(reply.content[0].text.split("\n")[0], OFF_SAY);
    // agent-channel-check reads the channel setup "if it can": that read meeting the refusal is the answer too.
    const check = await handlers["agent-channel-check"]({ list_id: "list-1" });
    assert.equal(check.isError, true);
    assert.equal(check.content[0].text.split("\n")[0], OFF_SAY);
});

test("the service's agents_unavailable drops the kept link at once, so the next call asks the console (B8 I2)", async () => {
    const asked = [];
    const answers = {
        link: [
            { status: 200, body: { linked: true, organization_id: "org-1", workspace_id: "ws-1", api_key: "engine-key" } },
            { status: 403, body: { error: "agents_unavailable" } },
        ],
        engine: [
            { status: 200, body: { data: { ok: true } } },
            // A 402 with the switch's code is Agents off too, never "top up".
            { status: 402, body: { error: { code: "agents_unavailable", message: "Raw text from the service" } } },
        ],
    };
    const fetchImpl = async (url) => {
        const isLink = url === CONFIG.linkUrl;
        asked.push(isLink ? "link" : "engine");
        const answer = (isLink ? answers.link : answers.engine).shift();
        return { status: answer.status, text: async () => JSON.stringify(answer.body) };
    };
    const client = createAgentsClient("dsr_key", CONFIG, fetchImpl);
    await client.withOperation(async () => {
        assert.deepEqual(await client.get("/agents"), { ok: true });
        await assert.rejects(client.post("/conversations/c/messages", { body: "Thanks!" }), (error) => {
            assert.equal(error.code, "agents_unavailable");
            assert.equal(error.message, "Desearch Agents isn't available right now.");
            return true;
        });
        await assert.rejects(client.workspaceId(), (error) => {
            assert.equal(error.code, "agents_unavailable");
            return true;
        });
    });
    assert.deepEqual(asked, ["link", "engine", "engine", "link"]);
});

test("D4: while the service's /domains routes answer not_available, nothing offers to buy a domain or mailboxes", async () => {
    const notAvailable = new AgentsError("not_available", "Buying domains is not available yet. (not_available)", 409);
    const domainsCalls = [];
    const client = (off) => ({
        workspaceId: async () => "ws-1",
        get: async (path) => {
            if (path.startsWith("/domains")) {
                domainsCalls.push(path);
                if (off) throw notAvailable;
                return [];
            }
            if (path === "/onboarding/readiness") {
                return { prices: { message_usd: { email: 0 }, mailbox_month_usd: 3.5, ai_written_message_usd: 0.01, suggested_reply_usd: 0.01 } };
            }
            if (path === "/connected-accounts") return { accounts: [] };
            return {};
        },
        post: async () => ({ url: "https://agents.example.test/v1/connect/v1.abcdefghijklmnopqrstuvwxyz0123456789", expires_at: "2026-12-05T20:00:00Z" }),
        page: async () => ({ items: [], total: 0 }),
    });
    const off = agentTools(client(true));
    const status = await off["agent-status"]({});
    const value = JSON.parse(status.content.at(-1).text.split("\n\n").at(-1));
    assert.equal(value.domains_off, true);
    assert.ok(value.off_for_now.some((line) => line.startsWith("Buying a domain or mailboxes in Desearch: turned off for now.")));
    assert.equal(value.what_you_pay.some((line) => line.startsWith("Domains and mailboxes")), false);
    const check = await off["agent-channel-check"]({ channel: "email", email_provider: "gmail" });
    assert.notEqual(check.isError, true, all(check));
    assert.doesNotMatch(all(check), /agent-domains-search/);
    // Asked anyway: one plain sentence, no retry.
    const search = await off["agent-domains-search"]({ query: "tablenest" });
    assert.equal(search.isError, true);
    assert.match(search.content[0].text, /^Domains: buying a domain or mailboxes in Desearch isn't available yet, and nothing was bought or changed\. Say that plainly, once; do not try again\./);
    assert.ok(domainsCalls.length >= 3);

    // On: the same answers offer and price domains, as before.
    const on = agentTools(client(false));
    const onStatus = await on["agent-status"]({});
    const onValue = JSON.parse(onStatus.content.at(-1).text.split("\n\n").at(-1));
    assert.equal("domains_off" in onValue, false);
    assert.equal((onValue.off_for_now ?? []).some((line) => line.includes("domain")), false);
    assert.equal(onValue.what_you_pay.some((line) => line.startsWith("Domains and mailboxes")), true);
    const onCheck = await on["agent-channel-check"]({ channel: "email", email_provider: "gmail" });
    assert.match(all(onCheck), /agent-domains-search/);
});

test("a new Agents tool call rechecks Console after acceptance, including link-only tools", async () => {
    const key = "synthetic-revocable-key";
    let status = 200;
    const calls = [];
    const client = createAgentsClient(key, CONFIG, async (url, init) => {
        calls.push({ url, auth: init.headers.Authorization });
        if (url === CONFIG.linkUrl) {
            return {
                status,
                text: async () => JSON.stringify(status === 200
                    ? { workspace_id: "shared-workspace", api_key: "synthetic-engine-key" }
                    : { error: status === 401 ? "unauthorized" : "sign_in_required" }),
            };
        }
        throw new Error("link-only or denied tool reached the engine");
    });
    const handlers = agentTools(client);

    const accepted = await handlers["agent-import-link"]({});
    assert.equal(accepted.isError, undefined);
    assert.ok(all(accepted).includes(CONFIG.importPageUrl));

    status = 401;
    const revoked = await handlers["agent-import-link"]({});
    assert.equal(revoked.isError, true);
    assert.match(all(revoked), /could not verify/i);
    assert.equal(all(revoked).includes(CONFIG.importPageUrl), false);

    status = 403;
    const refused = await handlers["agent-connect-link"]({ channel: "email" });
    assert.equal(refused.isError, true);
    assert.match(all(refused), /need the Desearch sign-in/);
    assert.deepEqual(calls, Array.from({ length: 3 }, () => ({ url: CONFIG.linkUrl, auth: `Bearer ${key}` })));
});
