import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { connectSteps, describeAccount, readReach, recommend } from "../build/agent-channels.js";
import { AgentsError } from "../build/agents-client.js";
import { registerAgentTools } from "../build/agents-tools.js";
import { createDesearchMcpServer } from "./helpers/standard-server.mjs";
import { data } from "./result-data.mjs";

// Before any campaign the Sales agent asks which channel to write from,
// checks that the person's own account on it can send, gives the connect link
// with three short steps when it cannot, confirms it by name once it can, and
// only then drafts.

const TOPUP = "https://console.desearch.ai/billing";
const CONNECT_PAGE = "https://console.example.test/accounts/connect";
const WHATSAPP_PAGE = "https://console.example.test/agents/accounts/whatsapp";
const INSTAGRAM_PAGE = "https://console.example.test/agents/accounts/instagram";
const SHORT = "https://mcp.example.test/l/" + "d".repeat(22);
const TOKEN = "c".repeat(64);
// Text the agents service may have picked up from elsewhere. It must never reach a tool result.
const UPSTREAM = "SupplierCo said: quota exceeded at supplier.example";

// The product name that Desearch Agents replaces, kept only as SHA-256 hashes (see agents-playbooks.test.mjs).
const NEVER_NAMED = new Set([
    "a03e9dfbe6bc128246e2d919e6cdea81a5363af71aa5b932cf744314be18dad8",
    "76f6778b543f574a4eb83f585e1700fe875971ff9a90ff9df77cf31fcc8d9b97",
]);
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
function namesOldProduct(text) {
    const words = text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    return [...words, ...words.slice(1).map((word, index) => `${words[index]} ${word}`)].some((term) => NEVER_NAMED.has(sha256(term)));
}

/** A stand-in for the agents service: routes answer from `answers` (a function is called with the call), every call is recorded. */
function fakeAgents(answers = {}) {
    const calls = [];
    const answer = (entry) => {
        const found = answers[`${entry.method} ${entry.path}`];
        if (found instanceof Error) throw found;
        return typeof found === "function" ? found(entry) : (found ?? {});
    };
    const record = (method) => async (path, second, idempotencyKey) => {
        const entry = method === "GET" || method === "DELETE" ? { method, path, query: second } : { method, path, body: second, idempotencyKey };
        calls.push(entry);
        return answer(entry);
    };
    return {
        calls,
        client: {
            workspaceId: async () => "ws-1",
            get: record("GET"),
            post: record("POST"),
            delete: record("DELETE"),
            page: async (path, query) => (calls.push({ method: "PAGE", path, query }), { items: [], total: 0 }),
        },
    };
}

/** The agent tools on a fake service, as handlers by name. */
function tools(agents, options = {}) {
    const handlers = {};
    const descriptions = {};
    const annotations = {};
    registerAgentTools(
        (name, _title, description, _schema, handler, annotation) => {
            handlers[name] = handler;
            descriptions[name] = description;
            annotations[name] = annotation;
        },
        agents,
        {
            topupUrl: TOPUP,
            connectPageUrl: CONNECT_PAGE,
            whatsappPageUrl: WHATSAPP_PAGE,
            instagramPageUrl: INSTAGRAM_PAGE,
            shortLink: async () => SHORT,
            ...options,
        }
    );
    return { handlers, descriptions, annotations };
}

const text = (result) => result.content.map((part) => part.text).join("\n");
/** What the tool says, without the data that follows it. */
// The words before the answer's data (its JSON, after the last blank line).
const say = (result) => {
    const all = text(result);
    const at = all.lastIndexOf("\n\n{");
    return at < 0 ? all : all.slice(0, at);
};

const ALL_ON = { channels: { x: true, linkedin: true, email: true, telegram: true, whatsapp: true, instagram: true } };
const SETUP = {
    groups: [{ id: "list-7", name: UPSTREAM, people: 40 }],
    channels: { x: true, linkedin: true, email: true, telegram: true, whatsapp: false, instagram: false },
    prices: { per_message_usd: { x: 0.02, linkedin: 0, email: 0.01, telegram: 0, whatsapp: 0, instagram: 0 } },
    limits: {},
};
const LINKEDIN = { id: "acc-1", channel: "linkedin", handle: "maya-keller", display_name: "Maya Keller", status: "connected", can_send: true, last_error: UPSTREAM };
const LINK = { channel: "linkedin", url: `https://agents.example.test/v1/connect/${TOKEN}`, expires_at: "2026-11-25T20:00:00Z", instructions: UPSTREAM };

test("without a channel: only the channels this account can send on, how many on the list each reaches, the best one first", async () => {
    const { client, calls } = fakeAgents({
        "GET /campaigns/setup": SETUP,
        "GET /connected-accounts": {
            accounts: [LINKEDIN, { id: "mail-0", channel: "email", handle: "maya@billo.de", display_name: null, status: "reconnect_required", can_send: false }],
        },
        "GET /contacts/facets": {
            total: 40,
            has_email: { yes: 38, no: 2 },
            has_linkedin: { yes: 25, no: 15 },
            has_x: { yes: 0, no: 40 },
            sources: [{ value: "linkedin", count: 25 }, { value: "email", count: 15 }],
        },
    });
    const { handlers } = tools(client);
    const result = await handlers["agent-channel-check"]({ list_id: "list-7" });
    assert.equal(result.isError, undefined, text(result));
    assert.deepEqual(
        calls.map((entry) => [entry.path, entry.query]),
        [
            ["/campaigns/setup", { workspace_id: "ws-1" }],
            ["/connected-accounts", { workspace_id: "ws-1" }],
            ["/contacts/facets", { workspace_id: "ws-1", group_id: "list-7" }],
            // Phone numbers are not a facet: the list's people are read to count them.
            ["/contacts", { workspace_id: "ws-1", group_id: "list-7", limit: 200, offset: 0 }],
            // Who on the list a campaign already wrote to (written_to): a new campaign skips them.
            ["/contact-groups", { workspace_id: "ws-1" }],
        ]
    );
    const out = data(result);
    assert.equal(
        out.choices_markdown,
        [
            "1. **Email** (recommended): 38 of 40 on the list have an email address · maya@billo.de needs to be connected again",
            "2. **LinkedIn**: 25 of 40 on the list have a LinkedIn profile · connected as Maya Keller (maya-keller)",
        ].join("\n")
    );
    assert.equal(out.recommended, "email");
    assert.equal(out.recommended_because, "38 of 40 on the list have an email address");
    assert.deepEqual(out.list, { list_id: "list-7", people: 40 });
    assert.deepEqual(out.channels.map((choice) => [choice.channel, choice.people_reached, choice.can_send, choice.price_per_message_usd]), [
        ["email", 38, false, 0.01],
        ["linkedin", 25, true, 0],
    ]);
    // X and Telegram reach nobody on this list; WhatsApp and Instagram are off for this account.
    assert.deepEqual(out.not_offered, [
        { channel: "x", label: "X", why: "reaches nobody on this list" },
        { channel: "telegram", label: "Telegram", why: "reaches nobody on this list" },
        { channel: "whatsapp", label: "WhatsApp", why: "not available for messages on this account yet" },
        { channel: "instagram", label: "Instagram", why: "not available for messages on this account yet" },
    ]);
    assert.match(say(result), /^Say: "Which should I write from\?"\nShow these choices under it exactly as they are: only these, the recommended one first \(38 of 40 on the list have an email address\)\. Wait for the pick, even with one choice, before the account question; then call agent-channel-check with the channel they pick\./);
    assert.ok(say(result).endsWith(out.choices_markdown));
    assert.equal(text(result).includes(UPSTREAM), false);
    // Choosing a channel sends nothing and makes no link.
    assert.equal(calls.some((entry) => entry.method === "POST"), false);
});

test("without a list, the connected channel is recommended; with the setup unreadable, only the channels the service always takes", async () => {
    const { client, calls } = fakeAgents({
        "GET /campaigns/setup": new AgentsError("http_404", "Not found (http_404)", 404),
        "GET /connected-accounts": { accounts: [LINKEDIN] },
    });
    const { handlers } = tools(client);
    const out = data(await handlers["agent-channel-check"]({}));
    assert.deepEqual(out.channels.map((choice) => choice.channel), ["linkedin", "email", "x", "telegram"]);
    assert.equal(out.recommended, "linkedin");
    assert.equal(out.recommended_because, "your LinkedIn account is already connected");
    assert.equal(
        out.choices_markdown.split("\n")[1],
        "2. **Email**: people with an email address · not connected yet (connecting takes a minute)"
    );
    assert.deepEqual(out.not_offered.map((entry) => entry.channel), ["whatsapp", "instagram"]);
    assert.equal(calls.some((entry) => entry.path === "/contacts/facets"), false);
    // A list whose reach cannot be read still gets the choices, without counts.
    const unread = fakeAgents({ "GET /campaigns/setup": ALL_ON, "GET /connected-accounts": { accounts: [] }, "GET /contacts/facets": new AgentsError("http_404", "x", 404) });
    const listed = data(await tools(unread.client).handlers["agent-channel-check"]({ list_id: "list-7" }));
    assert.deepEqual(listed.channels.map((choice) => choice.channel), ["linkedin", "email", "x", "telegram", "whatsapp", "instagram"]);
    assert.equal(listed.recommended, null);
    assert.equal("list" in listed, false);
});

test("WhatsApp is offered for a list only when someone on it has a phone number on file", async () => {
    const facets = { total: 3, has_email: { yes: 0 }, has_linkedin: { yes: 0 }, has_x: { yes: 0 }, sources: [{ value: "instagram", count: 3 }] };
    const check = async (items, total = items.length) => {
        const agents = fakeAgents({ "GET /campaigns/setup": ALL_ON, "GET /connected-accounts": { accounts: [] }, "GET /contacts/facets": facets });
        agents.client.page = async () => ({ items, total });
        return data(await tools(agents.client).handlers["agent-channel-check"]({ list_id: "list-ig" }));
    };
    // Three Instagram people, no phone: only Instagram, WhatsApp reaches nobody.
    const none = await check([{ id: "c1", handle: "a" }, { id: "c2", handle: "b", phone: "" }, { id: "c3", handle: "c", phone: "12" }]);
    assert.deepEqual(none.channels.map((choice) => choice.channel), ["instagram"]);
    assert.deepEqual(none.not_offered.find((entry) => entry.channel === "whatsapp"), { channel: "whatsapp", label: "WhatsApp", why: "reaches nobody on this list" });
    // One of them has a number: WhatsApp is offered with the count.
    const one = await check([{ id: "c1", handle: "a", phone: "+1 512 555 0100" }, { id: "c2", handle: "b" }, { id: "c3", handle: "c" }]);
    const whatsapp = one.channels.find((choice) => choice.channel === "whatsapp");
    assert.equal(whatsapp.people_reached, 1);
    assert.match(one.choices_markdown, /\*\*WhatsApp\*\*: 1 of 3 on the list has a phone number on file/);
    // A list longer than what was read, with no number in the first page: not counted, still offered.
    const long = await check([{ id: "c1" }], 500);
    assert.equal(long.channels.find((choice) => choice.channel === "whatsapp").people_reached, null);
});

test("a list nobody on it can be reached on: no choices, and what to offer instead", async () => {
    const { client } = fakeAgents({
        "GET /campaigns/setup": SETUP,
        "GET /connected-accounts": { accounts: [] },
        "GET /contacts/facets": { total: 12, has_email: { yes: 0 }, has_linkedin: { yes: 0 }, has_x: { yes: 0 }, sources: [{ value: "youtube", count: 12 }] },
    });
    const result = await tools(client).handlers["agent-channel-check"]({ list_id: "list-7" });
    assert.equal(data(result).choices_markdown, null);
    assert.match(say(result), /^None of the channels this account can send on reaches anyone on this list \(LinkedIn: reaches nobody on this list; /);
    assert.match(say(result), /offer to find people who can be reached/);
});

test("LinkedIn not connected: the link and three steps, then 'done' with nothing yet says what is missing, then it confirms by name", async () => {
    let accounts = [];
    const { client, calls } = fakeAgents({
        "GET /campaigns/setup": SETUP,
        "GET /connected-accounts": () => ({ accounts }),
        "POST /connected-accounts/connect-link": LINK,
    });
    const { handlers } = tools(client);
    const check = handlers["agent-channel-check"];

    // 1. Nothing connected: the link, on the console's page, as a short link, with the three steps.
    const first = await check({ channel: "linkedin" });
    assert.equal(first.isError, undefined, text(first));
    assert.deepEqual(calls.find((entry) => entry.path === "/connected-accounts").query, { workspace_id: "ws-1", channel: "linkedin" });
    assert.deepEqual(calls.find((entry) => entry.method === "POST").body, {
        channel: "linkedin",
        workspace_id: "ws-1",
        success_redirect_url: `${CONNECT_PAGE}/done?connect=ok`,
        failure_redirect_url: `${CONNECT_PAGE}/done?connect=failed`,
    });
    const steps = [
        `Open [Connect LinkedIn](${SHORT}) (sign in to Desearch first if it asks). It is a Desearch page that shows the account it connects to.`,
        "Sign in to LinkedIn right there on that Desearch page, with your LinkedIn email and password; you never leave Desearch for it. If LinkedIn asks you to confirm it is you, approve the sign-in in the LinkedIn app on your phone, or type the code it sends you on the same page.",
        'When the page says "LinkedIn is connected", come back here and tell me.',
    ];
    assert.deepEqual(data(first), {
        channel: "linkedin",
        label: "LinkedIn",
        connected: false,
        accounts: [],
        missing: [],
        url: SHORT,
        expires_at: "2026-11-25T20:00:00Z",
        steps,
    });
    const said = say(first);
    assert.match(said, /^No LinkedIn account is connected yet\. Tell the person in one or two lines that messages go out from their own LinkedIn, so people see a real person; that nothing is sent without their yes; and that connecting takes a minute\. Then give them these three steps, exactly as they are:/);
    assert.ok(said.includes(steps.map((step, index) => `${index + 1}. ${step}`).join("\n")), said);
    assert.match(said, /call agent-channel-check with channel linkedin and person_said_done true: it confirms the account by name\. Draft nothing before that\./);
    assert.match(said, /Never ask for or accept a password, login code or other secret in the chat/);
    assert.equal(text(first).includes(UPSTREAM), false);

    // 2. "Done", but the sign-in did not finish: what is missing, and a new link with the same steps.
    accounts = [{ id: "acc-1", channel: "linkedin", handle: "maya-keller", display_name: "Maya Keller", status: "reconnect_required", can_send: false }];
    const again = await check({ channel: "linkedin", person_said_done: true });
    assert.equal(data(again).connected, false);
    assert.deepEqual(data(again).missing, ["Maya Keller (maya-keller) needs to be connected again"]);
    assert.match(say(again), /^Still not connected: no LinkedIn account can send yet \(Maya Keller \(maya-keller\) needs to be connected again\)\. If they finished only seconds ago, call this once more first\. Otherwise tell the person that in one line, ask what the page showed if it showed a problem, and give them the new link with the same three steps/);
    assert.equal(calls.filter((entry) => entry.method === "POST").length, 2);

    // 3. Connected: confirmed by name, with the account to draft from, and no new link.
    accounts = [LINKEDIN];
    const done = await check({ channel: "linkedin", person_said_done: true });
    assert.deepEqual(data(done), {
        channel: "linkedin",
        label: "LinkedIn",
        connected: true,
        must_ask_account: false,
        confirm: "LinkedIn connected as Maya Keller (maya-keller)",
        account_id: "acc-1",
        accounts: [{ account_id: "acc-1", name: "Maya Keller (maya-keller)", status: "connected", can_send: true, problem: null }],
    });
    assert.equal(
        say(done),
        "LinkedIn connected as Maya Keller (maya-keller). Tell the person that in one line (the people written to see that sender name: say so if it is not the company in the brief), then write the messages and draft them with agent-draft-campaign: channel linkedin, account_id acc-1."
    );
    assert.equal(calls.filter((entry) => entry.method === "POST").length, 2);
    assert.equal(text(done).includes(UPSTREAM), false);
});

test("two accounts that can send: none is taken by default, the person is asked which one (must_ask_account)", async () => {
    // E2E 12-01 (partnerships#2): Codex drafted from the first mailbox, whose sender name was another company's.
    const second = { id: "acc-2", channel: "linkedin", handle: "billo-sales", display_name: "Billo Sales", status: "connected", can_send: true };
    const { client } = fakeAgents({ "GET /campaigns/setup": SETUP, "GET /connected-accounts": { accounts: [LINKEDIN, second] } });
    const result = await tools(client).handlers["agent-channel-check"]({ channel: "linkedin" });
    assert.match(say(result), /^2 LinkedIn accounts can send\. Ask the person "Which should I send from\?" with these choices as they are, and say each one's sender name as shown/);
    assert.match(say(result), /\n1\. Maya Keller \(maya-keller\)\n2\. Billo Sales \(billo-sales\)$/);
    assert.equal(data(result).must_ask_account, true);
    assert.equal(data(result).account_id, null);
    assert.deepEqual(data(result).senders, [
        { account_id: "acc-1", name: "Maya Keller (maya-keller)" },
        { account_id: "acc-2", name: "Billo Sales (billo-sales)" },
    ]);
});

test("each channel's three steps say what the person sees there", async () => {
    const answers = { "GET /campaigns/setup": ALL_ON, "GET /connected-accounts": { accounts: [] }, "POST /connected-accounts/connect-link": LINK };
    const stepsFor = async (args, options) => {
        const { client, calls } = fakeAgents(answers);
        const result = await tools(client, options).handlers["agent-channel-check"](args);
        assert.equal(result.isError, undefined, text(result));
        assert.equal(data(result).steps.length, 3);
        return { out: data(result), said: say(result), calls };
    };

    // Email: Google or Microsoft, or straight to the one the person named. A mailbox from another
    // provider: the console form (SMTP/IMAP), where the password is typed; a Desearch domain second.
    const OWN_MAILBOX = "https://console.example.test/agents/settings#own-mailbox";
    const email = await stepsFor({ channel: "email" }, { ownMailboxPageUrl: OWN_MAILBOX });
    assert.match(email.out.steps[0], /^Open \[Connect your email\]\(https:\/\/mcp\.example\.test\/l\/d+\)\. Desearch shows the account it connects to: press \*\*Connect email\*\*/);
    assert.equal(email.out.steps[1], "Pick Google (Gmail, Google Workspace) or Microsoft (Outlook, Microsoft 365), sign in to the mailbox you want to send from, and allow access when it asks.");
    assert.equal(
        email.out.note,
        `These steps connect a Google or Microsoft mailbox. A mailbox from another provider (not Google or Microsoft) connects on [Your own mailbox](${OWN_MAILBOX}) in Desearch: the person enters its sending (SMTP) and receiving (IMAP) server settings and its password there, never in this chat; connecting it is free. Or offer a separate sending domain with mailboxes in Desearch (agent-domains-search).`
    );
    assert.equal(email.out.own_mailbox_url, OWN_MAILBOX);
    assert.ok(email.said.includes(email.out.note));
    // Without the page's address, it still names where the form is, and never asks for the password.
    const bare = await stepsFor({ channel: "email" });
    assert.match(bare.out.note, /under Agents, Settings, Your own mailbox: .*its password there, never in this chat/);
    assert.equal("own_mailbox_url" in bare.out, false);
    const gmail = await stepsFor({ channel: "email", email_provider: "gmail" });
    assert.equal(gmail.calls.find((entry) => entry.method === "POST").body.email_provider, "gmail");
    assert.match(gmail.out.steps[1], /^Sign in with Google to the mailbox you want to send from/);
    assert.match((await stepsFor({ channel: "email", email_provider: "outlook" })).out.steps[1], /^Sign in with Microsoft/);

    // X: sign in and allow access.
    const x = await stepsFor({ channel: "x" });
    assert.match(x.out.steps[0], /press \*\*Connect X\*\*/);
    assert.equal(x.out.steps[1], "Sign in to X on the page that opens, and allow access to your account.");
    assert.equal("note" in x.out, false);

    // Telegram: a QR code on the Desearch page, scanned from Telegram's own Devices screen.
    const telegram = await stepsFor({ channel: "telegram" });
    assert.match(telegram.out.steps[0], /press \*\*Show the code\*\*/);
    assert.equal(
        telegram.out.steps[1],
        "That Desearch page shows a QR code: on your phone, open Telegram, go to Settings, then Devices, then Link Desktop Device, and scan it. If your Telegram account has a two-step password, the page asks for it there."
    );
    assert.equal(telegram.out.steps[2], 'When the page says "Telegram is connected", come back here and tell me.');

    // WhatsApp: the console's QR page; nothing is asked of the service for a link.
    const whatsapp = await stepsFor({ channel: "whatsapp" });
    assert.deepEqual(whatsapp.out.steps, [
        `Open [Connect WhatsApp](${WHATSAPP_PAGE}) (sign in to Desearch first if it asks) and press **Show the code**.`,
        "On your phone, open WhatsApp, go to Settings (on Android, the three-dot menu), then Linked devices, then Link a device, and scan the code on the page.",
        'When the page says "WhatsApp is connected", come back here and tell me.',
    ]);
    assert.equal(whatsapp.out.expires_at, null);
    assert.equal(whatsapp.calls.some((entry) => entry.method === "POST"), false);
    assert.equal(whatsapp.said.includes("expires soon"), false);

    // Instagram: the console's sign-in page; the password and the code are typed there, never in the chat.
    const instagram = await stepsFor({ channel: "instagram" });
    assert.deepEqual(instagram.out.steps, [
        `Open [Connect Instagram](${INSTAGRAM_PAGE}) (sign in to Desearch first if it asks).`,
        "Sign in with your Instagram username and password on that page. If Instagram sends you a code, type it there; if the Instagram app asks, confirm it was you.",
        'When the page says "Instagram is connected", come back here and tell me.',
    ]);
    assert.equal(instagram.calls.some((entry) => entry.method === "POST"), false);
    assert.match(instagram.said, /Never ask for or accept a password, login code or other secret in the chat/);

    // Without the console's connect page there is no link (B8 I6): the service's own page is never handed out,
    // and the service is not asked for one.
    for (const [channel, label] of [["linkedin", "LinkedIn"], ["x", "X"], ["email", "Email"], ["telegram", "Telegram"]]) {
        const { client, calls } = fakeAgents(answers);
        const plain = await tools(client, { connectPageUrl: null, shortLink: null }).handlers["agent-channel-check"]({ channel });
        assert.equal(plain.isError, true, channel);
        assert.equal(text(plain), `Channel: ${label} cannot be connected from the chat right now. Ask the person to connect it in the Desearch console.`);
        assert.equal(text(plain).includes(LINK.url), false);
        assert.equal(calls.some((entry) => entry.method === "POST"), false, channel);
    }
});

test("a channel this account cannot send on is refused with the ones it can, before any link is made", async () => {
    const { client, calls } = fakeAgents({ "GET /campaigns/setup": SETUP, "GET /connected-accounts": { accounts: [] } });
    const result = await tools(client).handlers["agent-channel-check"]({ channel: "whatsapp" });
    assert.equal(result.isError, true);
    assert.equal(
        text(result),
        "Channel: WhatsApp is not available for messages on this account yet. Offer another channel (LinkedIn, Email, X, Telegram): call agent-channel-check without channel for the choices."
    );
    assert.equal(calls.some((entry) => entry.method === "POST"), false);
    // No console page for WhatsApp: it cannot be connected from the chat.
    const off = fakeAgents({ "GET /campaigns/setup": ALL_ON, "GET /connected-accounts": { accounts: [] } });
    const none = await tools(off.client, { whatsappPageUrl: null }).handlers["agent-channel-check"]({ channel: "whatsapp" });
    assert.equal(none.isError, true);
    assert.equal(text(none), "Channel: WhatsApp cannot be connected here. Ask the person to connect it in the Desearch console.");
});

test("an account that cannot send says why in plain words, and the service's own errors never show", async () => {
    // (An account paused for now gets no link: see "a connected account paused for now".)
    const turnedOff = { id: "x-1", channel: "x", handle: "maya_k", display_name: "Maya", status: "inactive", can_send: false };
    const { client } = fakeAgents({ "GET /campaigns/setup": SETUP, "GET /connected-accounts": { accounts: [turnedOff] }, "POST /connected-accounts/connect-link": LINK });
    const result = await tools(client).handlers["agent-channel-check"]({ channel: "x" });
    assert.deepEqual(data(result).missing, ["Maya (@maya_k) is turned off and needs to be connected again"]);
    assert.match(say(result), /^No X account can send yet: Maya \(@maya_k\) is turned off and needs to be connected again\. Tell the person that in one line, then give them these three steps to connect it again/);

    const down = fakeAgents({ "GET /connected-accounts": new AgentsError("unavailable", "Desearch Agents is not available right now. Try again in a moment.", 503) });
    const failed = await tools(down.client).handlers["agent-channel-check"]({ channel: "linkedin" });
    assert.equal(failed.isError, true);
    assert.equal(text(failed), "Channel: Desearch Agents is not available right now. Try again in a moment.");

    const badLink = fakeAgents({ "GET /campaigns/setup": SETUP, "GET /connected-accounts": { accounts: [] }, "POST /connected-accounts/connect-link": { url: "javascript:alert(1)" } });
    const refused = await tools(badLink.client).handlers["agent-channel-check"]({ channel: "linkedin" });
    assert.equal(refused.isError, true);
    assert.equal(text(refused), "Channel: Desearch Agents is not available right now. Try again in a moment.");
});

test("account names: the display name and handle, never a LinkedIn member id, nothing that breaks a line", () => {
    assert.equal(describeAccount({ channel: "email", handle: "maya@billo.de", display_name: "Maya Keller", can_send: true }).name, "Maya Keller (maya@billo.de)");
    assert.equal(describeAccount({ channel: "linkedin", handle: "ACoAABcdEfGhIjKlMnOp", display_name: "Maya Keller", can_send: true }).name, "Maya Keller");
    assert.equal(describeAccount({ channel: "telegram", handle: "maya_k", can_send: true }).name, "@maya_k");
    assert.equal(describeAccount({ channel: "x", handle: "Maya", display_name: "maya", can_send: true }).name, "maya");
    assert.equal(describeAccount({ channel: "linkedin", display_name: "Maya | *Keller*\n[x](y)", can_send: true }).name, "Maya Keller x (y)");
    assert.equal(describeAccount({ channel: "linkedin", can_send: false, status: "weird" }).problem, "cannot send right now and needs to be connected again");
    assert.equal(describeAccount({}).name, "your account");
});

test("reach and the recommendation: the most people reached, a connected channel first on a tie", () => {
    const reach = readReach({ total: 10, has_email: { yes: 4 }, has_linkedin: { yes: 4 }, has_x: { yes: 1 }, sources: [{ value: "Telegram", count: 2 }] });
    assert.deepEqual(reach, { total: 10, by_channel: { email: 4, linkedin: 4, x: 1, telegram: 2, instagram: 0 } });
    assert.deepEqual(recommend(["linkedin", "email", "x"], reach, new Set()), { channel: "linkedin", because: "4 of 10 on the list have a LinkedIn profile" });
    assert.deepEqual(recommend(["linkedin", "email", "x"], reach, new Set(["email"])), { channel: "email", because: "4 of 10 on the list have an email address, and your account is connected" });
    assert.equal(recommend(["linkedin"], { total: 3, by_channel: { linkedin: 0 } }, new Set(["linkedin"])), null);
    assert.equal(recommend(["email"], null, new Set()), null);
    assert.equal(readReach({}), null);
    assert.equal(readReach({ total: 1, has_email: { yes: 1 } }).by_channel.email, 1);
    assert.match(connectSteps("linkedin", "https://x.test/l/a", "console")[0], /^Open \[Connect LinkedIn\]\(https:\/\/x\.test\/l\/a\)/);
});

test("agent-draft-campaign drafts only from an account that can send, and says what to do otherwise", async () => {
    const base = { channel: "linkedin", name: "n", list_id: "list-7", message: "Hi {{first_name}}", timezone: "UTC", no_follow_ups: true };
    const none = fakeAgents({ "GET /connected-accounts": { accounts: [{ id: "acc-0", channel: "linkedin", can_send: false, status: "reconnect_required" }] } });
    const { handlers } = tools(none.client);
    const refused = await handlers["agent-draft-campaign"]({ person_saw_messages: true, ...base });
    assert.equal(refused.isError, true);
    assert.equal(
        text(refused),
        "Draft campaign: nothing was drafted. No connected LinkedIn account can send yet. Call agent-channel-check with channel linkedin: it gives the person the connect link and the steps, then confirms the account. Draft again once it says connected."
    );
    // An account named by id must be one that can send now.
    const stale = await handlers["agent-draft-campaign"]({ person_saw_messages: true, no_follow_ups: true, ...base, account_id: "acc-0" });
    assert.equal(stale.isError, true);
    assert.match(text(stale), /^Draft campaign: nothing was drafted\. That LinkedIn account cannot send: it is not connected, or it needs to be connected again\. Call agent-channel-check with channel linkedin/);
    assert.equal(none.calls.some((entry) => entry.method === "POST" || entry.method === "DELETE"), false);

    const ready = fakeAgents({
        "GET /connected-accounts": { accounts: [LINKEDIN, { id: "acc-2", channel: "linkedin", can_send: true }] },
        "POST /campaigns/linkedin": { id: "camp-1", status: "draft" },
        "POST /campaigns/camp-1/preview": { launch: { ready: true, blockers: [], recipients: 3, steps: [], approval_token: "tok" } },
    });
    const drafted = await tools(ready.client).handlers["agent-draft-campaign"]({ person_saw_messages: true, no_follow_ups: true, ...base, account_id: "acc-2", person_picked_account: true });
    assert.equal(drafted.isError, undefined, text(drafted));
    assert.equal(ready.calls.find((entry) => entry.path === "/campaigns/linkedin").body.linkedin_account_id, "acc-2");
    // The tool says it, before the first call.
    const { descriptions } = tools(fakeAgents().client);
    assert.match(descriptions["agent-draft-campaign"], /Call it only after agent-channel-check said an account on the channel is connected: without a connected account that can send, it drafts nothing and says to call agent-channel-check/);
});

test("a connected account paused for now: no connect link, and nothing drafted, said as paused", async () => {
    const PAUSED = { id: "x-1", channel: "x", handle: "me_x", display_name: "Maya", status: "paused", can_send: false };
    const agents = fakeAgents({ "GET /campaigns/setup": ALL_ON, "GET /connected-accounts": { accounts: [PAUSED] } });
    const { handlers } = tools(agents.client);
    const checked = await handlers["agent-channel-check"]({ channel: "x" });
    assert.equal(checked.isError, undefined, text(checked));
    assert.match(say(checked), /^X: Maya \(@me_x\) is connected but paused for now \(a limit of X\) and sends again by itself later\. .*Do not give a connect link/);
    assert.deepEqual([data(checked).connected, data(checked).paused], [true, true]);
    // No link is made for it.
    assert.equal(agents.calls.some((entry) => entry.method === "POST"), false);
    const drafted = await handlers["agent-draft-campaign"]({ person_saw_messages: true, no_follow_ups: true, channel: "x", name: "n", list_id: "list-7", message: "Hi {{first_name}}", timezone: "UTC" });
    assert.equal(drafted.isError, true);
    assert.match(text(drafted), /^Draft campaign: nothing was drafted\. The X account is connected but paused for now \(a limit of X\) and sends again by itself later\. Do not give a connect link\./);
});

test("the Sales playbook asks the channel, checks the account, confirms it, and only then drafts", async () => {
    const { AGENTS } = await import("../build/agents/index.js");
    const sales = AGENTS.find((agent) => agent.id === "sales").playbook;
    const write = sales.slice(sales.indexOf("## Write to people"), sales.indexOf("## How it is going"));
    // Show first (12-02): a channel named with the pick ("3, on LinkedIn") is the pick; otherwise it is asked.
    assert.match(write, /1\. The channel: a channel the person named with their pick \("3, on LinkedIn"\) is their pick: go to step 2 with it\. Otherwise call agent-channel-check with the list_id and ask "Which should I write from\?" with its choices as given \(only the channels it offers; its recommended one first, with why\)\./);
    assert.match(write, /2\. The account: call agent-channel-check with the channel picked\. Connected: say "LinkedIn connected as <name>" \(its confirm line\); with must_ask_account, ask which account first\. Not connected: give its link and three steps as given, then wait for "done"; call it again with person_said_done true and confirm the account by name, or say what is still missing and give the new link\. Never draft before it says connected\./);
    // Asked, checked, then drafted: in that order.
    const asked = write.indexOf("call agent-channel-check with the list_id");
    const checked = write.indexOf("call agent-channel-check with the channel picked");
    const drafted = write.indexOf("agent-draft-campaign");
    assert.ok(asked > 0 && asked < checked && checked < drafted, `${asked} ${checked} ${drafted}`);
    assert.equal(sales.includes("agent-connect-link"), false);
    assert.ok(sales.length < 17000, `${sales.length}`);
    // Every agent type starts from the same playbook, and Backlinks checks its mailbox the same way.
    for (const agent of AGENTS) assert.match(agent.playbook, /agent-channel-check/, agent.id);
    const backlinks = AGENTS.find((agent) => agent.id === "backlinks").playbook;
    assert.match(backlinks, /Call agent-channel-check with channel email\. If it says connected, say so by name\./);
    assert.match(backlinks, /Draft nothing before it says connected\./);
});

test("agent-channel-check is listed, changes nothing, and never names the product it replaces", async () => {
    const answers = { "GET /campaigns/setup": ALL_ON, "GET /connected-accounts": { accounts: [] }, "POST /connected-accounts/connect-link": LINK };
    const { client: agents } = fakeAgents(answers);
    const server = createDesearchMcpServer("dsr_test_key", {}, undefined, undefined, undefined, agents);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "agent-channel", version: "0.0.1" });
    try {
        await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
        const tool = (await client.listTools()).tools.find((entry) => entry.name === "agent-channel-check");
        assert.ok(tool);
        assert.equal(tool.annotations.readOnlyHint, true);
        assert.equal(tool.annotations.destructiveHint, false);
        assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(), ["channel", "email_provider", "list_id", "person_said_done"]);
        assert.deepEqual(tool.inputSchema.properties.channel.enum, ["linkedin", "email", "x", "telegram", "whatsapp", "instagram"]);
        const texts = [tool.description];
        for (const args of [{}, ...["linkedin", "email", "x", "telegram", "whatsapp", "instagram"].map((channel) => ({ channel }))]) {
            texts.push(text(await client.callTool({ name: "agent-channel-check", arguments: args })));
        }
        for (const said of texts) assert.equal(namesOldProduct(said), false, said.slice(0, 80));
    } finally {
        await client.close();
        await server.close();
    }
});

test("a draft says when the account's own sending settings replaced the requested ones", async () => {
    const { scheduleChangedNote } = await import("../build/agents-tools.js");
    const asked = { timezone: "America/Chicago", from: "09:00", to: "17:00", daily_limit: 2 };
    const note = scheduleChangedNote(asked, { timezone: "America/New_York", from: "09:00", to: "21:00", per_day: 20 });
    assert.match(note, /time zone America\/New_York, not America\/Chicago/);
    assert.match(note, /09:00-21:00, not 09:00-17:00/);
    assert.match(note, /20 a day, not 2/);
    assert.equal(scheduleChangedNote(asked, { timezone: "America/Chicago", from: "09:00", to: "17:00", per_day: 2 }), null);
    // Nothing known about the pace: nothing to say.
    assert.equal(scheduleChangedNote(asked, {}), null);
});

test("an unconnected WhatsApp, counted from phone numbers, never comes before a connected channel that reaches someone", async () => {
    const { recommend } = await import("../build/agent-channels.js");
    const reach = { total: 5, by_channel: { email: 3, linkedin: 0, x: 0, telegram: 0, instagram: 0, whatsapp: 5 } };
    assert.equal(recommend(["email", "whatsapp"], reach, new Set(["email"])).channel, "email");
    // Connected WhatsApp: its reach counts as any other.
    assert.equal(recommend(["email", "whatsapp"], reach, new Set(["email", "whatsapp"])).channel, "whatsapp");
    // Nothing connected reaches anyone: the widest reach still wins.
    assert.equal(recommend(["email", "whatsapp"], reach, new Set()).channel, "whatsapp");
});
