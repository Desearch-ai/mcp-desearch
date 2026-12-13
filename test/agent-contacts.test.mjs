import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AgentsError } from "../build/agents-client.js";
import { createDesearchMcpServer } from "./helpers/standard-server.mjs";
import { data } from "./result-data.mjs";

// Contacts and lists: see, change and delete the people the person saved.

const UPSTREAM = "SupplierCo said: quota exceeded at supplier.example";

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
                return Array.isArray(value) ? { items: value, total: value.length } : value.items ? value : { items: [], total: 0 };
            },
        },
    };
}

async function withServer(agentsClient, fn) {
    const server = createDesearchMcpServer("dsr_test_key", {}, undefined, undefined, undefined, agentsClient);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "agent-contacts", version: "0.0.1" });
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
    handle: "ana@example-bistro.com",
    name: "Ana Lopez",
    position: "Owner",
    company: "Example Bistro",
    email: "ana@example-bistro.com",
    linkedin_url: "https://www.linkedin.com/in/ana-lopez",
    profile_url: null,
    status: "Warm",
    tags: ["Book meeting", { name: "Austin" }],
    notes: "Prefers mornings.\nCall after 9.",
    metadata: { note: UPSTREAM },
};
const MAYA = { id: "c-2", contact_group_id: "list-8", platform: "telegram", handle: "maya_k", name: "Maya", status: "New", tags: [], notes: null };
const GROUPS = [
    { id: "list-7", name: "Austin restaurants", contact_count: 1 },
    { id: "list-8", name: "Telegram | founders", contact_count: 1 },
];

test("agent-contacts lists the people in every list, never a mailbox's other senders", async () => {
    const { client: agents, calls } = fakeAgents({ "PAGE /contacts": { items: [ANA, MAYA], total: 2 }, "GET /contact-groups": GROUPS });
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-contacts");
        assert.deepEqual(calls.find((entry) => entry.path === "/contacts").query, { workspace_id: "ws-1", grouped: "true", limit: 25, offset: 0 });
        assert.equal(
            data(result).table_markdown,
            [
                "| # | Name | Score | Role | Reach | List | Status | Tags | Notes |",
                "|---|---|---|---|---|---|---|---|---|",
                "| 1 | Ana Lopez | — | Owner · Example Bistro | ana@example-bistro.com, [LinkedIn](https://www.linkedin.com/in/ana-lopez) | Austin restaurants | Warm | Book meeting, Austin | Prefers mornings. Call after 9. |",
                "| 2 | Maya | — | — | Telegram @maya_k | Telegram / founders | New | — | — |",
            ].join("\n")
        );
        const [ana] = data(result).people;
        assert.equal(ana.contact_id, "c-1");
        assert.equal(ana.list, "Austin restaurants");
        assert.deepEqual(ana.tags, ["Book meeting", "Austin"]);
        assert.equal(ana.notes, "Prefers mornings.\nCall after 9.");
        assert.match(text(result), /\[See all 2 contacts in Desearch\]\(https:\/\/console\.desearch\.ai\/contacts\)/);
        assert.equal(text(result).includes(UPSTREAM), false);
    });
});

test("agent-contacts shows one list when asked, and says when nobody is there", async () => {
    const { client: agents, calls } = fakeAgents({ "PAGE /contacts": { items: [ANA], total: 1 }, "GET /contact-groups": GROUPS });
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-contacts", { list_id: "list-7", limit: 5, offset: 5 });
        assert.deepEqual(calls.find((entry) => entry.path === "/contacts").query, { workspace_id: "ws-1", group_id: "list-7", limit: 5, offset: 5 });
        assert.equal(data(result).page, "https://console.desearch.ai/contacts/list-7");
        assert.match(data(result).table_markdown, /\n\| 6 \| Ana Lopez/);
    });
    const empty = fakeAgents({ "PAGE /contacts": [], "GET /contact-groups": new AgentsError("unavailable", "x", 503) });
    await withServer(empty.client, async (client) => {
        const result = await call(client, "agent-contacts");
        assert.equal(data(result).shown, 0);
        assert.match(text(result), /No one is saved yet/);
    });
});

test("agent-contact-update changes notes, tags, status and list, each change applied anew", async () => {
    const { client: agents, calls } = fakeAgents({ "PATCH /contacts/c-1": () => ({ ...ANA, ...calls.at(-1).body }) });
    await withServer(agents, async (client) => {
        const nothing = await call(client, "agent-contact-update", { person_said_yes: true, contact_id: "c-1" });
        assert.equal(nothing.isError, true);
        assert.equal(calls.length, 0);

        const changed = await call(client, "agent-contact-update", { person_said_yes: true,
            contact_id: "c-1",
            notes: "Wants a demo in January.",
            tags: [" Demo ", "Austin"],
            status: "Warm",
            move_to_list_id: "list-8",
        });
        assert.equal(changed.isError, undefined);
        assert.deepEqual(calls[0].body, {
            workspace_id: "ws-1",
            notes: "Wants a demo in January.",
            tags: ["Demo", "Austin"],
            status: "Warm",
            contact_group_id: "list-8",
            // A move is on their timeline as the assistant's.
            author_kind: "assistant",
        });
        assert.equal(data(changed).list_id, "list-8");
        assert.equal(data(changed).notes, "Wants a demo in January.");

        // An empty text clears the notes.
        await call(client, "agent-contact-update", { person_said_yes: true, contact_id: "c-1", notes: " " });
        assert.deepEqual(calls[1].body, { workspace_id: "ws-1", notes: null });
        assert.notEqual(calls[0].idempotencyKey, calls[1].idempotencyKey);
        assert.equal(text(changed).includes(UPSTREAM), false);
    });
});

test("agent-contacts-delete needs a yes, and says who it kept and why", async () => {
    const { client: agents, calls } = fakeAgents({
        "POST /contacts/delete": {
            deleted: 1,
            skipped: [
                { id: "c-2", reason: "in_campaign", message: UPSTREAM },
                { id: "c-3", reason: "has_conversation" },
                { id: "c-4", reason: "Weird Reason!" },
            ],
        },
    });
    await withServer(agents, async (client) => {
        for (const args of [{}, { person_said_yes: false }]) {
            const refused = await call(client, "agent-contacts-delete", { contact_ids: ["c-1"], ...args });
            assert.equal(refused.isError, true);
        }
        assert.equal(calls.length, 0);

        const result = await call(client, "agent-contacts-delete", { contact_ids: ["c-1", "c-2", "c-3", "c-4", "c-1"], person_said_yes: true });
        assert.deepEqual(calls[0].body, { workspace_id: "ws-1", contact_ids: ["c-1", "c-2", "c-3", "c-4"] });
        assert.match(calls[0].idempotencyKey, /^contacts-delete-[0-9a-f]{40}$/);
        assert.deepEqual(data(result), {
            deleted: 1,
            kept: [
                { contact_id: "c-2", reason: "in_campaign", why: "is in a campaign that was started, so they stay, with their messages and answers" },
                { contact_id: "c-3", reason: "has_conversation", why: "has a conversation with you, so they stay, with its messages" },
                { contact_id: "c-4", reason: null, why: "could not be deleted" },
            ],
        });
        assert.match(text(result), /^Deleted 1 person\. Kept 3:/);
        assert.equal(text(result).includes(UPSTREAM), false);

        // The same people again: the same request, so a retry deletes nothing twice.
        await call(client, "agent-contacts-delete", { contact_ids: ["c-4", "c-3", "c-2", "c-1"], person_said_yes: true });
        assert.equal(calls[1].idempotencyKey, calls[0].idempotencyKey);
    });
});

test("agent-group-update renames a list", async () => {
    const { client: agents, calls } = fakeAgents({ "PATCH /contact-groups/list-7": { id: "list-7", name: "Austin owners", description: null } });
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-group-update", { list_id: "list-7", name: "Austin owners" });
        assert.deepEqual(calls[0].body, { workspace_id: "ws-1", name: "Austin owners" });
        assert.deepEqual(data(result), {
            list_id: "list-7",
            name: "Austin owners",
            description: null,
            list_page: "https://console.desearch.ai/contacts/list-7",
        });
    });
});

test("agent-group-delete needs a yes, and explains a list that is in use", async () => {
    const { client: agents, calls } = fakeAgents({ "DELETE /contact-groups/list-7": { id: "list-7", deleted: true } });
    await withServer(agents, async (client) => {
        const refused = await call(client, "agent-group-delete", { list_id: "list-7", person_said_yes: false });
        assert.equal(refused.isError, true);
        assert.match(text(refused), /nothing deleted/);
        assert.equal(calls.length, 0);

        const deleted = await call(client, "agent-group-delete", { list_id: "list-7", person_said_yes: true });
        assert.deepEqual(data(deleted), { list_id: "list-7", deleted: true });
        assert.deepEqual(calls[0], { method: "DELETE", path: "/contact-groups/list-7", query: { workspace_id: "ws-1" } });
    });
    const inUse = fakeAgents({ "DELETE /contact-groups/list-7": new AgentsError("group_in_use", `${UPSTREAM} (group_in_use)`, 409) });
    await withServer(inUse.client, async (client) => {
        const result = await call(client, "agent-group-delete", { list_id: "list-7", person_said_yes: true });
        assert.equal(result.isError, true);
        assert.match(text(result), /nothing was deleted\. This list is in use: a campaign that was started sends to it/);
        assert.match(text(result), /agent-contacts-delete/);
        assert.equal(text(result).includes(UPSTREAM), false);
    });
    const gone = fakeAgents({ "DELETE /contact-groups/list-7": new AgentsError("not_found", "Contact group not found (not_found)", 404) });
    await withServer(gone.client, async (client) => {
        assert.match(text(await call(client, "agent-group-delete", { list_id: "list-7", person_said_yes: true })), /was not found/);
    });
});

test("deleting is marked as such; listing reads only", async () => {
    await withServer(fakeAgents().client, async (client) => {
        const byName = Object.fromEntries((await client.listTools()).tools.map((tool) => [tool.name, tool]));
        for (const name of ["agent-contacts-delete", "agent-group-delete"]) {
            assert.equal(byName[name].annotations.destructiveHint, true, name);
            assert.equal(byName[name].annotations.readOnlyHint, false, name);
        }
        assert.equal(byName["agent-contacts"].annotations.readOnlyHint, true);
        for (const name of ["agent-contact-update", "agent-group-update"]) {
            assert.equal(byName[name].annotations.readOnlyHint, false, name);
            assert.equal(byName[name].annotations.destructiveHint, false, name);
        }
    });
});

test("agent-contacts adds Source and Found when known, and agent-save-list keeps the page that shows why", async () => {
    const withSource = { ...ANA, created_at: "2026-11-22T10:00:00Z", source_urls: [{ url: "https://news.example.com/acme-hiring", title: "Acme is hiring" }] };
    const { client: agents, calls } = fakeAgents({
        "PAGE /contacts": { items: [withSource, MAYA], total: 2 },
        "GET /contact-groups": GROUPS,
        "POST /contacts/bulk": { list: { id: "list-7", name: "Signals", created: true }, total: 1, created: 1 },
    });
    await withServer(agents, async (client) => {
        const result = await call(client, "agent-contacts");
        const rows = data(result).table_markdown.split("\n");
        assert.equal(rows[0], "| # | Name | Score | Role | Reach | List | Status | Tags | Notes | Source | Found |");
        assert.ok(rows[2].endsWith("| [news.example.com](https://news.example.com/acme-hiring) | 2026-11-22 |"), rows[2]);
        assert.ok(rows[3].endsWith("| — | — |"), rows[3]);
        assert.equal(data(result).people[0].source_url, "https://news.example.com/acme-hiring");

        const saved = await call(client, "agent-save-list", {
            list_name: "Signals",
            contacts: [{ email: "maya@acme-robotics.com", name: "Maya Keller", why: "Acme Robotics raised a $12M Series A", source_url: "https://techcrunch.com/2026/11/acme-robotics-raises" }],
        });
        assert.equal(saved.isError, undefined);
        assert.deepEqual(calls.find((entry) => entry.path === "/contacts/bulk").body.contacts[0], {
            email: "maya@acme-robotics.com",
            name: "Maya Keller",
            source_url: "https://techcrunch.com/2026/11/acme-robotics-raises",
            platform: "email",
            metadata: { why: "Acme Robotics raised a $12M Series A" },
        });
        const notHttps = await call(client, "agent-save-list", { list_name: "Signals", contacts: [{ email: "a@b.co", source_url: "javascript:alert(1)" }] });
        assert.equal(notHttps.isError, true);
    });
});

test("agent-save-list saves a search's AI score with the contact, and agent-contacts shows it", async () => {
    const { client: agents, calls } = fakeAgents({
        "POST /contacts/bulk": { list: { id: "list-9", name: "Indie hackers", created: true }, total: 2, created: 2 },
        "PAGE /contacts": { items: [{ ...ANA, score: 91, score_source: "people_search", why: "Posts her MRR every month." }, { ...MAYA, score: null, score_source: "people_search" }], total: 2 },
        "GET /contact-groups": GROUPS,
    });
    await withServer(agents, async (client) => {
        const saved = await call(client, "agent-save-list", {
            list_name: "Indie hackers",
            contacts: [
                { platform: "x", handle: "marta", why: "Posts her MRR every month.", score: 91.6, score_source: "people_search" },
                { platform: "x", handle: "tom", score: 70 },
                { platform: "x", handle: "aiko", why: "No score here" },
            ],
        });
        assert.equal(saved.isError, undefined);
        const sent = calls.find((entry) => entry.path === "/contacts/bulk").body.contacts;
        assert.deepEqual(sent[0], { platform: "x", handle: "marta", metadata: { why: "Posts her MRR every month." }, score: 92, why: "Posts her MRR every month.", score_source: "people_search" });
        assert.deepEqual(sent[1], { platform: "x", handle: "tom", score: 70 });
        // A why without a score stays what it was: the reason saved with them.
        assert.deepEqual(sent[2], { platform: "x", handle: "aiko", metadata: { why: "No score here" } });

        const outOfRange = await call(client, "agent-save-list", { list_name: "x", contacts: [{ platform: "x", handle: "a", score: 140 }] });
        assert.equal(outOfRange.isError, true);
        const badSource = await call(client, "agent-save-list", { list_name: "x", contacts: [{ platform: "x", handle: "a", score: 40, score_source: "lead_agent" }] });
        assert.equal(badSource.isError, true);

        const listed = data(await call(client, "agent-contacts")).people;
        assert.equal(listed[0].score, 91);
        assert.equal(listed[0].score_source, "people_search");
        assert.equal(listed[1].score, null);
        assert.equal(listed[1].score_source, null);
    });
});

test("agent-save-list takes a LinkedIn or X person's handle from their address, so a person a search found is not saved twice", async () => {
    const { client: agents, calls } = fakeAgents({
        "POST /contacts/bulk": { list: { id: "list-11", name: "Austin", created: true }, total: 4, created: 0, updated: 4 },
    });
    await withServer(agents, async (client) => {
        const saved = await call(client, "agent-save-list", {
            list_name: "Austin",
            contacts: [
                { name: "Tinku Saini", platform: "linkedin", linkedin_url: "https://www.linkedin.com/in/tinku-saini" },
                { name: "Sam", linkedin_url: "https://uk.linkedin.com/in/Sam-Hellman-Mass-3867578/?trk=x" },
                { name: "Ana", twitter_url: "https://x.com/ana_builds/status/1" },
                { name: "Kept", platform: "x", handle: "kept", twitter_url: "https://twitter.com/other" },
            ],
        });
        assert.equal(saved.isError, undefined);
        const sent = calls.find((entry) => entry.path === "/contacts/bulk").body.contacts;
        assert.deepEqual(sent.map((row) => [row.platform, row.handle]), [
            ["linkedin", "tinku-saini"],
            ["linkedin", "Sam-Hellman-Mass-3867578"],
            ["x", "ana_builds"],
            ["x", "kept"],
        ]);
        assert.equal(sent[0].profile_url, "https://www.linkedin.com/in/tinku-saini");
    });
});

test("agent-save-list saves a phone number, and someone known only by a phone becomes a WhatsApp contact", async () => {
    const { client: agents, calls } = fakeAgents({
        "POST /contacts/bulk": { list: { id: "list-12", name: "WhatsApp list", created: true }, total: 3, created: 3 },
    });
    await withServer(agents, async (client) => {
        const saved = await call(client, "agent-save-list", {
            list_name: "WhatsApp list",
            contacts: [
                { name: "Nino", phone: " +995 555 123 456 " },
                { name: "Ana", email: "ana@example-bistro.com", phone: "+1 (512) 555-0100" },
                { name: "Blank", platform: "x", handle: "blank", phone: "  " },
            ],
        });
        assert.equal(saved.isError, undefined);
        const sent = calls.find((entry) => entry.path === "/contacts/bulk").body.contacts;
        // The service checks and normalizes the number; this server only trims it.
        assert.deepEqual(sent[0], { name: "Nino", phone: "+995 555 123 456", platform: "whatsapp" });
        assert.deepEqual(sent[1], { name: "Ana", email: "ana@example-bistro.com", phone: "+1 (512) 555-0100", platform: "email" });
        assert.deepEqual(sent[2], { name: "Blank", platform: "x", handle: "blank" });
    });
    await withServer(agents, async (client) => {
        const { tools } = await client.listTools();
        const save = tools.find((tool) => tool.name === "agent-save-list");
        assert.match(save.inputSchema.properties.contacts.items.properties.phone.description, /country code, like \+995 555 123 456; needed for a WhatsApp campaign/);
        assert.match(save.description, /handle with platform, email, phone, profile_url/);
    });
});

test("agent-contacts shows a saved phone, and agent-contact-update sets or clears it", async () => {
    const withPhone = { ...MAYA, phone: "+995555123456" };
    const { client: agents, calls } = fakeAgents({
        "PAGE /contacts": { items: [withPhone], total: 1 },
        "GET /contact-groups": GROUPS,
        "PATCH /contacts/c-2": () => ({ ...MAYA, ...calls.at(-1).body }),
    });
    await withServer(agents, async (client) => {
        const listed = await call(client, "agent-contacts");
        assert.equal(data(listed).people[0].phone, "+995555123456");
        assert.match(data(listed).table_markdown, /\| Telegram @maya_k, Phone \+995555123456 \|/);

        const set = await call(client, "agent-contact-update", { person_said_yes: true, contact_id: "c-2", phone: " +995 555 123 456 " });
        assert.deepEqual(calls.at(-1).body, { workspace_id: "ws-1", phone: "+995 555 123 456" });
        assert.equal(data(set).phone, "+995 555 123 456");
        await call(client, "agent-contact-update", { person_said_yes: true, contact_id: "c-2", phone: "" });
        assert.deepEqual(calls.at(-1).body, { workspace_id: "ws-1", phone: null });
    });
});

test("agent-save-list never stores a website as a profile: a social address names its platform, a website-only contact is left out", async () => {
    const { client: agents, calls } = fakeAgents({
        "POST /contacts/bulk": { list: { id: "list-7", name: "Seed investors", created: true }, total: 4, created: 4 },
    });
    await withServer(agents, async (client) => {
        const saved = await call(client, "agent-save-list", {
            list_name: "Seed investors",
            contacts: [
                // A fund's site and its general inbox: reached by email, the site kept as its website.
                { name: "Bread & Butter Ventures", email: "hello@bb.example", profile_url: "https://www.bb.example/" },
                // A fund with only its site: nobody to write to, so it is left out (it was stored as x.com/https://...).
                { name: "645 Ventures", profile_url: "https://645.example/" },
                // A site and a phone: the site is its website, the phone reaches them on WhatsApp.
                { name: "Tatsu", phone: "+1 214 555 0100", profile_url: "https://tatsu.example/" },
                // A partner's LinkedIn address on its own names the platform and the handle.
                { name: "Kenny Herman", profile_url: "https://www.linkedin.com/in/kennyherman/" },
                // An Instagram address on its own is an Instagram contact.
                { name: "Lola", profile_url: "https://instagram.com/lolaeats" },
            ],
        });
        assert.equal(saved.isError, undefined);
        const sent = calls.find((entry) => entry.path === "/contacts/bulk").body.contacts;
        assert.equal(sent.length, 4);
        const tatsu = sent.find((contact) => contact.name === "Tatsu");
        assert.deepEqual(tatsu, { name: "Tatsu", website: "https://tatsu.example/", phone: "+1 214 555 0100", platform: "whatsapp" });
        // An email gives it a platform, so its own site can stay as its link.
        assert.deepEqual(sent[0], { name: "Bread & Butter Ventures", email: "hello@bb.example", profile_url: "https://www.bb.example/", platform: "email" });
        const kenny = sent.find((contact) => contact.name === "Kenny Herman");
        assert.equal(kenny.platform, "linkedin");
        assert.equal(kenny.handle, "kennyherman");
        assert.equal(sent.find((contact) => contact.name === "Lola").platform, "instagram");
        assert.equal(sent.some((contact) => JSON.stringify(contact).includes("645")), false);
        assert.deepEqual(data(saved).not_saved, [{ name: "645 Ventures", reason: "website_only" }]);
        assert.match(data(saved).not_saved_note, /company-enrich/);

        // Only websites: nothing goes to the service.
        const before = calls.length;
        const none = await call(client, "agent-save-list", { list_name: "Seed investors", contacts: [{ name: "Fika", profile_url: "https://fika.example/" }] });
        assert.equal(calls.length, before);
        assert.match(none.content[0].text, /Nothing was saved/);
        assert.equal(data(none).not_saved.length, 1);
    });
});
