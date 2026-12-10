import assert from "node:assert/strict";
import test from "node:test";
import {
    AgentsError,
    agentsConfig,
    createAgentsClient,
} from "../build/agents-client.js";

const CONFIG = {
    linkUrl: "https://console.example.test/functions/v1/agents-link",
    apiBase: "https://agents.example.test/v1",
    topupUrl: "https://console.example.test/billing",
    connectPageUrl: null,
    importPageUrl: "https://console.example.test/agents/import",
    contactsPageUrl: "https://console.example.test/contacts",
    inboxPageUrl: "https://console.example.test/inbox",
    campaignsPageUrl: "https://console.example.test/agents/campaigns",
    whatsappPageUrl: "https://console.example.test/agents/accounts/whatsapp",
    instagramPageUrl: "https://console.example.test/agents/accounts/instagram",
    billingPageUrl: "https://console.example.test/billing",
    ownMailboxPageUrl: "https://console.example.test/agents/settings#own-mailbox",
};
const DESEARCH_KEY = "dsr_person_key_do_not_leak";

/** A stand-in for the two services. `engine` answers calls to the agents service in order. */
function fakeServices({ link = [], engine = [] } = {}) {
    const calls = [];
    let issued = 0;
    const fetchImpl = async (url, init) => {
        calls.push({ url, ...init, body: init.body ? JSON.parse(init.body) : undefined });
        const isLink = url === CONFIG.linkUrl;
        const next = (isLink ? link : engine).shift();
        if (next instanceof Error) {
            throw next;
        }
        const answer =
            next ??
            (isLink
                ? { status: 200, body: { linked: true, organization_id: "org-1", workspace_id: "ws-1", api_key: `engine-key-${++issued}` } }
                : { status: 200, body: { data: { ok: true }, meta: {} } });
        return { status: answer.status, text: async () => (typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body)) };
    };
    return { calls, fetchImpl };
}

test("agent tools are off unless both service URLs are set, and both must be https", () => {
    assert.equal(agentsConfig({}), null);
    assert.equal(agentsConfig({ DESEARCH_AGENTS_LINK_URL: CONFIG.linkUrl }), null);
    assert.equal(agentsConfig({ DESEARCH_AGENTS_API_BASE: CONFIG.apiBase }), null);
    assert.equal(
        agentsConfig({ DESEARCH_AGENTS_LINK_URL: "http://console.example.test/x", DESEARCH_AGENTS_API_BASE: CONFIG.apiBase }),
        null
    );
    assert.deepEqual(
        agentsConfig({
            DESEARCH_AGENTS_LINK_URL: CONFIG.linkUrl + "/",
            DESEARCH_AGENTS_API_BASE: CONFIG.apiBase + "/",
            DESEARCH_CONSOLE_URL: "https://console.example.test",
        }),
        CONFIG
    );
    assert.equal(
        agentsConfig({ DESEARCH_AGENTS_LINK_URL: CONFIG.linkUrl, DESEARCH_AGENTS_API_BASE: CONFIG.apiBase }).topupUrl,
        "https://console.desearch.ai/billing"
    );
    const withPage = { DESEARCH_AGENTS_LINK_URL: CONFIG.linkUrl, DESEARCH_AGENTS_API_BASE: CONFIG.apiBase };
    assert.equal(
        agentsConfig({ ...withPage, DESEARCH_AGENTS_CONNECT_PAGE_URL: "https://console.example.test/accounts/connect/" }).connectPageUrl,
        "https://console.example.test/accounts/connect"
    );
    assert.equal(agentsConfig({ ...withPage, DESEARCH_AGENTS_CONNECT_PAGE_URL: "http://console.example.test/x" }).connectPageUrl, null);
    // The form for a mailbox from any provider (SMTP/IMAP) is on the same console as the other pages.
    assert.equal(agentsConfig(withPage).ownMailboxPageUrl, "https://console.desearch.ai/agents/settings#own-mailbox");
});

test("one operation checks Console once and uses its service key for follow-up calls", async () => {
    const { calls, fetchImpl } = fakeServices();
    const client = createAgentsClient(DESEARCH_KEY, CONFIG, fetchImpl);

    await client.withOperation(async () => {
        assert.equal(await client.workspaceId(), "ws-1");
        assert.deepEqual(await client.get("/onboarding/readiness", { workspace_id: "ws-1", skip: undefined }), { ok: true });
        await client.post("/contacts/bulk", { workspace_id: "ws-1" }, "save-list-1");
    });

    assert.equal(calls.length, 3);
    assert.equal(calls[0].url, CONFIG.linkUrl);
    assert.equal(calls[0].headers.Authorization, `Bearer ${DESEARCH_KEY}`);
    assert.deepEqual(calls[0].body, {});
    assert.equal(calls[1].url, `${CONFIG.apiBase}/onboarding/readiness?workspace_id=ws-1`);
    assert.equal(calls[1].method, "GET");
    assert.equal(calls[1].headers.Authorization, "Bearer engine-key-1");
    assert.equal(calls[2].method, "POST");
    assert.equal(calls[2].headers["Idempotency-Key"], "save-list-1");
    assert.deepEqual(calls[2].body, { workspace_id: "ws-1" });
    // The person's Desearch key goes only to the link function, and nothing follows a redirect.
    for (const call of calls) {
        assert.equal(call.redirect, "error");
    }
    assert.equal(calls.slice(1).some((call) => JSON.stringify(call).includes(DESEARCH_KEY)), false);

    await Promise.all([client.withOperation(() => client.get("/agents")), client.withOperation(() => client.get("/contacts"))]);
    assert.equal(calls.filter((call) => call.url === CONFIG.linkUrl).length, 3);
    assert.equal(calls.find((call) => call.url.endsWith("/agents")).headers.Authorization, "Bearer engine-key-2");
    assert.equal(calls.find((call) => call.url.endsWith("/contacts")).headers.Authorization, "Bearer engine-key-3");
});

test("every POST carries an idempotency key even when none is given", async () => {
    const { calls, fetchImpl } = fakeServices();
    const client = createAgentsClient(DESEARCH_KEY, CONFIG, fetchImpl);
    await client.post("/a", {});
    await client.post("/a", {});
    const keys = calls.filter((call) => call.method === "POST" && call.url !== CONFIG.linkUrl).map((call) => call.headers["Idempotency-Key"]);
    assert.equal(keys.length, 2);
    assert.match(keys[0], /^[0-9a-f-]{36}$/);
    assert.notEqual(keys[0], keys[1]);
});

test("a service key that stopped working is replaced once and the call repeated", async () => {
    const { calls, fetchImpl } = fakeServices({
        engine: [{ status: 401, body: { error: { code: "unauthorized", message: "Invalid key" } } }],
    });
    const client = createAgentsClient(DESEARCH_KEY, CONFIG, fetchImpl);
    assert.deepEqual(await client.get("/connected-accounts"), { ok: true });
    const links = calls.filter((call) => call.url === CONFIG.linkUrl);
    assert.deepEqual(links.map((call) => call.body), [{}, { refresh: true }]);
    assert.deepEqual(
        calls.filter((call) => call.url !== CONFIG.linkUrl).map((call) => call.headers.Authorization),
        ["Bearer engine-key-1", "Bearer engine-key-2"]
    );

    // Still refused after the new key: the person hears about it, with no third try.
    const stuck = fakeServices({
        engine: [
            { status: 401, body: { error: { code: "unauthorized", message: "Invalid key" } } },
            { status: 401, body: { error: { code: "unauthorized", message: "Invalid key" } } },
        ],
    });
    await assert.rejects(createAgentsClient(DESEARCH_KEY, CONFIG, stuck.fetchImpl).get("/x"), (error) => {
        assert.ok(error instanceof AgentsError);
        assert.equal(error.status, 401);
        return true;
    });
    assert.equal(stuck.calls.filter((call) => call.url !== CONFIG.linkUrl).length, 2);
});

test("an empty balance gives the top-up link; a server error gives no upstream text", async () => {
    const { fetchImpl } = fakeServices({
        engine: [
            { status: 402, body: { error: { code: "insufficient_balance", message: "upstream words", details: { blockers: [] } } } },
            { status: 500, body: { error: { code: "internal", message: "SupplierCo timeout at supplier.example" } } },
            { status: 502, body: "<html>bad gateway from supplier.example</html>" },
            { status: 422, body: { error: { code: "validation_failed", message: "workspace_id is required", details: { field: "workspace_id" } } } },
        ],
    });
    const client = createAgentsClient(DESEARCH_KEY, CONFIG, fetchImpl);

    await assert.rejects(client.post("/campaigns/c1/run", {}), (error) => {
        assert.equal(error.code, "insufficient_balance");
        assert.match(error.message, /balance is too low/);
        assert.match(error.message, /https:\/\/console\.example\.test\/billing/);
        assert.equal(error.message.includes("upstream words"), false);
        return true;
    });
    for (let i = 0; i < 2; i += 1) {
        await assert.rejects(client.get("/x"), (error) => {
            assert.equal(error.message, "Desearch Agents is not available right now. Try again in a moment.");
            assert.equal(/supplier/i.test(error.message), false);
            return true;
        });
    }
    await assert.rejects(client.get("/x"), (error) => {
        assert.equal(error.code, "validation_failed");
        assert.equal(error.message, "workspace_id is required (validation_failed)");
        assert.deepEqual(error.details, { field: "workspace_id" });
        return true;
    });
});

test("link refusals are told in plain words and nothing is cached", async () => {
    for (const [answer, code, words] of [
        [{ status: 401, body: { error: "unauthorized" } }, "unauthorized", /Connect Desearch again/],
        [{ status: 403, body: { error: "sign_in_required" } }, "sign_in_required", /choose "Continue with Desearch"/],
        [{ status: 409, body: { error: "conflict" } }, "conflict", /another Desearch account/],
        [{ status: 409, body: { error: "no_company" } }, "no_company", /Open the Desearch console once/],
        [{ status: 503, body: { error: "not_configured" } }, "unavailable", /not available right now/],
        [{ status: 200, body: { linked: true } }, "unavailable", /not available right now/],
        [new TypeError("network down"), "unavailable", /not available right now/],
    ]) {
        const { calls, fetchImpl } = fakeServices({ link: [answer] });
        const client = createAgentsClient(DESEARCH_KEY, CONFIG, fetchImpl);
        await assert.rejects(client.get("/x"), (error) => {
            assert.ok(error instanceof AgentsError);
            assert.equal(error.code, code);
            assert.match(error.message, words);
            return true;
        });
        // The next call asks again, and no call reached the agents service.
        assert.deepEqual(await client.get("/x"), { ok: true });
        assert.equal(calls.filter((call) => call.url === CONFIG.linkUrl).length, 2);
    }
});

test("a delete goes out as DELETE, with a key of its own and no body", async () => {
    const { calls, fetchImpl } = fakeServices();
    const client = createAgentsClient(DESEARCH_KEY, CONFIG, fetchImpl);
    await client.delete("/campaigns/camp-4", { workspace_id: "ws-1" });
    const sent = calls.find((call) => call.url !== CONFIG.linkUrl);
    assert.equal(sent.method, "DELETE");
    assert.equal(sent.url, `${CONFIG.apiBase}/campaigns/camp-4?workspace_id=ws-1`);
    assert.match(sent.headers["Idempotency-Key"], /^[0-9a-f-]{36}$/);
    assert.equal(sent.headers["Content-Type"], undefined);
    assert.equal(sent.body, undefined);
    assert.equal(sent.headers.Authorization, "Bearer engine-key-1");
});

test("a put goes out as PUT, with a JSON body and a key", async () => {
    const { calls, fetchImpl } = fakeServices();
    const client = createAgentsClient(DESEARCH_KEY, CONFIG, fetchImpl);
    await client.put("/digest", { workspace_id: "ws-1", enabled: true }, "digest-1");
    const sent = calls.find((call) => call.url !== CONFIG.linkUrl);
    assert.equal(sent.method, "PUT");
    assert.equal(sent.url, `${CONFIG.apiBase}/digest`);
    assert.deepEqual(sent.body, { workspace_id: "ws-1", enabled: true });
    assert.equal(sent.headers["Content-Type"], "application/json");
    assert.equal(sent.headers["Idempotency-Key"], "digest-1");
});

test("R4-32: a page at an offset is asked for with the service's own cursor, which is all it reads", async () => {
    const { offsetCursor } = await import("../build/agents-client.js");
    assert.equal(offsetCursor(250), Buffer.from('{"offset":250}').toString("base64"));
    const { calls, fetchImpl } = fakeServices({ engine: [{ status: 200, body: { data: [{ id: "c-251" }], meta: { total: 277 } } }, { status: 200, body: { data: [], meta: {} } }] });
    const client = createAgentsClient(DESEARCH_KEY, CONFIG, fetchImpl);
    const page = await client.page("/contacts", { workspace_id: "ws-1", grouped: "true", limit: 50, offset: 250 });
    assert.deepEqual(page, { items: [{ id: "c-251" }], total: 277 });
    const asked = new URL(calls.find((call) => call.url.startsWith(CONFIG.apiBase)).url);
    assert.equal(asked.searchParams.get("cursor"), offsetCursor(250));
    // The first page needs no cursor.
    await client.page("/contacts", { workspace_id: "ws-1", limit: 50, offset: 0 });
    assert.equal(new URL(calls.filter((call) => call.url.startsWith(CONFIG.apiBase)).at(-1).url).searchParams.get("cursor"), null);
});

test("revocation refuses a new operation while an accepted operation keeps its own exchange", async () => {
    const { calls, fetchImpl } = fakeServices({
        link: [
            { status: 200, body: { workspace_id: "ws-a", api_key: "engine-accepted-operation" } },
            { status: 401, body: { error: "unauthorized" } },
        ],
    });
    const client = createAgentsClient(DESEARCH_KEY, CONFIG, fetchImpl);
    let accept;
    const accepted = new Promise((resolve) => { accept = resolve; });
    let proceed;
    const hold = new Promise((resolve) => { proceed = resolve; });
    const running = client.withOperation(async () => {
        await client.workspaceId();
        accept();
        await hold;
        return client.get("/contacts");
    });
    try {
        await accepted;
        await assert.rejects(client.withOperation(() => client.get("/agents")), { status: 401 });
    } finally {
        proceed();
    }
    assert.deepEqual(await running, { ok: true });
    assert.deepEqual(calls.map(({ url, headers }) => [url, headers.Authorization]), [
        [CONFIG.linkUrl, `Bearer ${DESEARCH_KEY}`],
        [CONFIG.linkUrl, `Bearer ${DESEARCH_KEY}`],
        [`${CONFIG.apiBase}/contacts`, "Bearer engine-accepted-operation"],
    ]);
});
