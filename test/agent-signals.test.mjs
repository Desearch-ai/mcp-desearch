import assert from "node:assert/strict";
import test from "node:test";
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher } from "undici";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
    SIGNAL_KINDS,
    DEFAULT_SIGNAL_KINDS,
    contactAccount,
    distinctAccounts,
    findSignals,
    namesAccount,
    readAccount,
    pageDate,
    readHits,
    signalKinds,
    signalQuery,
    sinceDate,
} from "../build/agent-signals.js";
import { registerAgentTools, signalsReport } from "../build/agents-tools.js";
import { createDesearchMcpServer } from "./helpers/standard-server.mjs";
import { data } from "./result-data.mjs";

// Buying signals: which accounts raised money, are hiring, or got a new leader,
// from one Desearch web search per account and kind.

const TOPUP = "https://console.desearch.ai/billing";
const day = (ago) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);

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
            get: async (path, query) => (calls.push({ method: "GET", path, query }), answer("GET", path)),
            post: async (path, body) => (calls.push({ method: "POST", path, body }), answer("POST", path)),
            patch: async (path, body) => (calls.push({ method: "PATCH", path, body }), answer("PATCH", path)),
            delete: async (path, query) => (calls.push({ method: "DELETE", path, query }), answer("DELETE", path)),
            page: async (path, query) => {
                calls.push({ method: "PAGE", path, query });
                const value = answer("PAGE", path);
                return Array.isArray(value) ? { items: value, total: value.length } : { items: [], total: 0 };
            },
        },
    };
}

/** agent-signals on its own, with a search that answers from `respond(body)`. */
function signalsTool(respond, { agents = fakeAgents().client, webSearch } = {}) {
    const searched = [];
    const handlers = {};
    const descriptions = {};
    const search =
        webSearch === null
            ? null
            : async (body) => {
                  searched.push(body);
                  const value = await respond(body);
                  if (value instanceof Error) throw value;
                  return value;
              };
    registerAgentTools(
        (name, _title, description, _schema, handler) => {
            handlers[name] = handler;
            descriptions[name] = description;
        },
        agents,
        { topupUrl: TOPUP, webSearch: search }
    );
    return {
        searched,
        description: descriptions["agent-signals"],
        run: (args) => handlers["agent-signals"]({ days: 30, dry_run: false, ...args }),
    };
}

const text = (result) => result.content[0].text;

/** A request header, from a Headers object or a plain one. */
function headerOf(headers, name) {
    if (typeof headers?.get === "function") return headers.get(name) ?? undefined;
    return Object.entries(headers ?? {}).find(([key]) => key.toLowerCase() === name)?.[1];
}

/** The web as the fake search sees it: results by account and kind. */
function newsFor(body) {
    const query = body.query;
    const kind = query.includes("raises funding round") ? "funding" : query.includes("hiring account executive") ? "hiring" : "leadership";
    const results = {
        "Acme Robotics": {
            funding: [
                { title: "Acme Robotics raises $12M Series A", url: "https://techcrunch.com/2026/11/acme-robotics-raises", published_date: day(5) },
                // Undated: kept, after every dated one (and here cut by the three-per-account cap).
                { title: "Funding news roundup: Acme Robotics and more", url: "https://news.example.com/roundup" },
                // Another company whose name starts the same way.
                { title: "Acmesoft raises a seed round", url: "https://news.example.com/acmesoft", published_date: day(3) },
                // Older than the window.
                { title: "Acme Robotics raised money in 2019", url: "https://news.example.com/2019", published_date: day(400) },
                // Names the account, but is no kind of signal.
                { title: "Acme Robotics opens an office in Austin", url: "https://news.example.com/office", published_date: day(2) },
            ],
            hiring: [
                { title: "Acme Robotics is hiring 4 SDRs", url: "https://acme-robotics.com/careers", highlights: ["Join our sales team."], published_date: day(1) },
                // The same page as the funding search found: one signal, still funding.
                { title: "Acme Robotics raises $12M Series A", url: "https://techcrunch.com/2026/11/acme-robotics-raises/#jobs", published_date: day(5) },
            ],
            leadership: [{ title: "Acme Robotics appoints Jane Doe as CTO", url: "https://www.businesswire.com/acme-cto", published_at: `${day(10)}T08:00:00Z` }],
        },
        globex: {
            // Found by the funding search, but it reads as a new leader.
            funding: [{ title: "Globex names new CEO | Press", url: "https://www.globex.com/news/new-ceo" }],
            hiring: [],
            leadership: [{ title: "Globex names new CEO | Press", url: "https://www.globex.com/news/new-ceo" }],
        },
    };
    const account = Object.keys(results).find((name) => query.startsWith(`${name} `));
    return { results: account ? results[account][kind] : [], cost_usd: 0.004, usage_count: 1 };
}

test("an account is a company name or a website; a saved contact gives its company and website", () => {
    assert.deepEqual(readAccount("  Acme   Robotics "), { account: "Acme Robotics", name: "Acme Robotics", domain: null });
    assert.deepEqual(readAccount("https://www.Globex.com/about"), { account: "globex.com", name: "globex", domain: "globex.com" });
    assert.deepEqual(readAccount("initech.co.uk"), { account: "initech.co.uk", name: "initech", domain: "initech.co.uk" });
    assert.deepEqual(readAccount("app.hooli.io"), { account: "app.hooli.io", name: "hooli", domain: "app.hooli.io" });
    assert.equal(readAccount("   "), null);
    assert.equal(readAccount("!!!"), null);

    assert.deepEqual(contactAccount({ name: "Ana", company: "Acme Robotics", website: "https://acme-robotics.com/" }), {
        account: "Acme Robotics",
        name: "Acme Robotics",
        domain: "acme-robotics.com",
    });
    assert.deepEqual(contactAccount({ name: "Bo", website: "https://globex.com" }), { account: "globex.com", name: "globex", domain: "globex.com" });
    assert.equal(contactAccount({ name: "Cy", email: "cy@example.com" }), null);

    // The same company twice (by website, or by name) is checked once.
    const accounts = distinctAccounts([
        contactAccount({ company: "Acme Robotics", website: "https://acme-robotics.com" }),
        contactAccount({ company: "Acme Robotics Inc." }),
        contactAccount({ company: "Acme (old name)", website: "https://www.acme-robotics.com/team" }),
        contactAccount({ company: "Globex" }),
        null,
    ]);
    assert.deepEqual(accounts.map((account) => account.account), ["Acme Robotics", "Globex"]);
});

test("the kind of a result comes from its words", () => {
    const kindsOf = (title) => signalKinds({ title, snippet: "", url: "https://news.example.com/x" });
    for (const title of ["Acme raises $5M", "Acme raised $40 million", "Acme secures seed funding", "Acme closes Series A", "Acme announces new funding round", "a round led by Fund"]) {
        assert.deepEqual(kindsOf(title), ["funding"], title);
    }
    // Money words with nothing happening are a profile, not news.
    for (const title of ["its Series B", "an investment in Acme", "Acme raised money"]) assert.deepEqual(kindsOf(title), [], title);
    for (const title of ["Acme is hiring", "We're hiring at Acme", "a job at Acme", "Acme jobs", "Careers at Acme", "an open role", "Acme wants 3 SDRs", "an Account Executive at Acme", "sales roles at Acme"]) {
        assert.deepEqual(kindsOf(title), ["hiring"], title);
    }
    for (const title of ["Acme appoints Jo", "Jo appointed at Acme", "Acme names Jo CEO", "Jo joins as COO", "Acme's new CEO", "a new CTO", "new VP Sales", "new head of growth", "Jo promoted"]) {
        assert.deepEqual(kindsOf(title), ["leadership"], title);
    }
    // "names", "welcomes" or "has joined" with no leader's role is not a new leader.
    for (const title of ["Acme names Jo", "Acme welcomes Jo", "Jo has joined Acme"]) assert.deepEqual(kindsOf(title), [], title);
    // Whole words only, and nothing at all for other news.
    for (const title of ["groundbreaking seedling jobsite", "Acme to raise prices", "Acme opens its books"]) assert.deepEqual(kindsOf(title), [], title);
    // A place opening is a new location (expansion), and an opening story is not a new leader.
    for (const title of ["Acme opens an office", "Acme opens second restaurant in Dallas", "Grand opening of Acme's new location", "Acme expands with a third location"]) {
        assert.deepEqual(kindsOf(title), ["expansion"], title);
    }
    assert.deepEqual(kindsOf("Bludorn opens new restaurant with director of operations Jo"), ["expansion"]);
    assert.deepEqual(kindsOf("Acme opens new office and appoints Jo as COO"), ["leadership", "expansion"]);
    // The address counts too: a slug that says it.
    assert.deepEqual(signalKinds({ title: "Acme", snippet: "", url: "https://news.example.com/acme-raises-series-a" }), ["funding"]);
    assert.deepEqual(signalKinds({ title: "Acme raises a round while hiring SDRs", snippet: "", url: "https://x.example/" }), ["funding", "hiring"]);
});

test("a result counts only when it names the account: its name as whole words, or its website", () => {
    const hit = (title, url = "https://news.example.com/story", snippet = "") => ({ title, url, snippet, date: null });
    const acme = readAccount("Acme Robotics, Inc.");
    assert.equal(namesAccount(acme, hit("ACME ROBOTICS raises")), true);
    assert.equal(namesAccount(acme, hit("Robots", "https://news.example.com/acme-robotics-raises")), true);
    assert.equal(namesAccount(acme, hit("A story", undefined, "…said Acme Robotics' founder.")), true);
    assert.equal(namesAccount(acme, hit("Acmerobotics raises")), false);
    assert.equal(namesAccount(acme, hit("Acme raises")), false);

    const globex = readAccount("globex.com");
    assert.equal(namesAccount(globex, hit("Jobs", "https://careers.globex.com/sales")), true);
    assert.equal(namesAccount(globex, hit("See globex.com/jobs")), true);
    assert.equal(namesAccount(globex, hit("Globex Corporation hires")), true);
    assert.equal(namesAccount(globex, hit("Globexia hires")), false);
});

test("an account typed as a name with its website is split into both", () => {
    assert.deepEqual(readAccount("Ramp (ramp.com)"), { account: "Ramp (ramp.com)", name: "Ramp", domain: "ramp.com" });
    assert.deepEqual(readAccount("Rippling — rippling.com"), { account: "Rippling (rippling.com)", name: "Rippling", domain: "rippling.com" });
    assert.deepEqual(readAccount("Vanta, https://www.vanta.com/"), { account: "Vanta (vanta.com)", name: "Vanta", domain: "vanta.com" });
    assert.equal(signalQuery(readAccount("Ramp (ramp.com)"), "funding", "2026-10-26").query, "Ramp raises funding round investors");
});

test("share price, quote and funding-history pages are not fresh funding or leadership news", () => {
    for (const hit of [
        { title: "Ramp (RAMP.PVT) Valuation, History & News - Yahoo Finance", url: "https://finance.yahoo.com/quote/RAMP.PVT/", snippet: "Ramp raised $1.85B at a $60B valuation. Investors include ..." },
        { title: "Vanta stock price", url: "https://forgeglobal.com/vanta_stock/", snippet: "Vanta funding round investors valuation" },
        { title: "Vanta Revenue 2026: $300M ARR, $503M Raised", url: "https://getlatka.com/companies/vanta", snippet: "Vanta raised a Series C round" },
    ]) {
        assert.deepEqual(signalKinds(hit), [], hit.url);
    }
    // A round with nothing happening to it is not news either.
    assert.deepEqual(signalKinds({ title: "Acme Robotics investors and valuation", url: "https://news.example.com/acme", snippet: "Who backs Acme Robotics" }), []);
    // A real announcement still is.
    assert.deepEqual(signalKinds({ title: "Acme Robotics raises $12M Series A", url: "https://techcrunch.com/2026/11/acme", snippet: "led by Example Ventures" }), ["funding"]);
});

test("a leadership announcement in the usual words reads as a new leader", () => {
    const hit = { title: "Vanta Announces Appointment of Chief Information Security Officer", url: "https://apnews.com/press-release/x", snippet: "Fredrick Lee has joined as Chief Information Security Officer" };
    assert.deepEqual(signalKinds(hit), ["leadership"]);
    // An award or a list, or a page with no leader's role, is not a new leader.
    assert.deepEqual(signalKinds({ title: "Rippling named to Newcomer's AI 100 list", url: "https://www.rippling.com/blog/ai-100", snippet: "Rippling was named to the list." }), []);
    assert.deepEqual(signalKinds({ title: "Adam Swiecicki - Recent Blog Posts", url: "https://www.rippling.com/blog/author/adam", snippet: "Adam has joined as a writer." }), []);
    assert.deepEqual(signalKinds({ title: "Acme names Jane Doe CFO", url: "https://news.example.com/acme-cfo", snippet: "" }), ["leadership"]);
});

test("the search results are read field by field, with the date the search gave or none", () => {
    const hits = readHits({
        results: [
            { title: "A", url: "https://a.example/1", published_date: "2026-11-20", highlights: ["one", "two"] },
            { title: "B", url: "https://b.example/2", published_at: "2026-11-19T08:00:00Z", snippet: "s" },
            { title: "C", url: "https://c.example/3", published_date: "yesterday" },
            { title: "D", url: "https://d.example/4" },
            { title: "E", url: "javascript:alert(1)" },
            "not a result",
        ],
    });
    assert.deepEqual(hits, [
        { title: "A", url: "https://a.example/1", snippet: "one two", date: "2026-11-20", page_date: null },
        { title: "B", url: "https://b.example/2", snippet: "s", date: "2026-11-19", page_date: null },
        { title: "C", url: "https://c.example/3", snippet: "", date: null, page_date: null },
        { title: "D", url: "https://d.example/4", snippet: "", date: null, page_date: null },
    ]);
    assert.deepEqual(readHits(null), []);
    assert.deepEqual(signalQuery(readAccount("Acme Robotics"), "funding", "2026-10-26"), {
        query: "Acme Robotics raises funding round investors",
        start_date: "2026-10-26",
        count: 10,
    });
    assert.deepEqual(signalQuery(readAccount("globex.com"), "hiring", "2026-10-26").query, "globex hiring account executive sales jobs");
    assert.equal(sinceDate(30, Date.parse("2026-11-25T12:00:00Z")), "2026-10-26");
});

test("a signal's date is the news's own date from the page, not the day the search saw it", async () => {
    const now = Date.parse("2026-11-27T12:00:00Z");
    const seenNov24 = { title: "Ramp raises $500M", snippet: "", date: "2026-11-24" };
    // The day in a news address wins.
    assert.equal(pageDate({ ...seenNov24, url: "https://techcrunch.com/2026/10/15/ramp-raises-500m/" }, now), "2026-10-15");
    assert.equal(pageDate({ ...seenNov24, url: "https://news.example.com/2026-10-15-ramp-raises" }, now), "2026-10-15");
    // Else the first date written in the title, then in the passage, in the usual forms.
    assert.equal(pageDate({ ...seenNov24, url: "https://a.example/x", snippet: "Oct 15, 2026 — Ramp raised $500M led by Founders Fund." }, now), "2026-10-15");
    assert.equal(pageDate({ ...seenNov24, url: "https://a.example/x", snippet: "Published 15 October 2026. Updated November 24, 2026." }, now), "2026-10-15");
    assert.equal(pageDate({ ...seenNov24, url: "https://a.example/x", snippet: "On Sept. 3rd, 2026 the round closed." }, now), "2026-09-03");
    assert.equal(pageDate({ ...seenNov24, title: "Ramp (2026-10-15): Series E", url: "https://a.example/x" }, now), "2026-10-15");
    // Not a date of the news: after the day the search saw it, a month-only address, no year, no real day.
    assert.equal(pageDate({ ...seenNov24, url: "https://a.example/x", snippet: "Event on December 12, 2026." }, now), null);
    assert.equal(pageDate({ ...seenNov24, url: "https://techcrunch.com/2026/11/ramp-raises" }, now), null);
    assert.equal(pageDate({ ...seenNov24, url: "https://a.example/x", snippet: "Raised on Oct 15." }, now), null);
    assert.equal(pageDate({ ...seenNov24, url: "https://a.example/2026/02/30/x", snippet: "" }, now), null);
    // With no date from the search, tomorrow is the latest a page date can be.
    assert.equal(pageDate({ title: null, snippet: "Dec 30, 2026", date: null, url: "https://a.example/x" }, now), null);
    assert.equal(pageDate({ title: null, snippet: "Nov 26, 2026", date: null, url: "https://a.example/x" }, now), "2026-11-26");

    // In a run: an Oct 15 round that the search saw on Nov 24 shows Oct 15, and is left out of a window that starts later.
    const account = readAccount("Ramp (ramp.com)");
    const search = async () => ({
        results: [
            { title: "Ramp raises $500M Series E", url: "https://techcrunch.com/2026/10/15/ramp-raises/", published_date: "2026-11-24" },
            { title: "Ramp appoints a new CFO", url: "https://ramp.com/blog/cfo", highlights: ["November 20, 2026 — Ramp named Jane Roe chief financial officer."], published_date: "2026-11-24" },
        ],
    });
    const wide = await findSignals(search, [account], ["funding", "leadership"], "2026-09-01");
    assert.deepEqual(wide.accounts[0].signals.map((signal) => [signal.kind, signal.date, signal.date_from]), [
        ["leadership", "2026-11-20", "page"],
        ["funding", "2026-10-15", "page"],
    ]);
    const lastMonth = await findSignals(search, [account], ["funding", "leadership"], "2026-10-28");
    assert.deepEqual(lastMonth.accounts[0].signals.map((signal) => signal.kind), ["leadership"]);
    assert.match(signalsReport(wide, ["funding", "leadership"]).table, /\| 2026-10-15 \|$/m);
});

test("findSignals keeps the newest three per account that name it and read like a kind, dated ones first", async () => {
    const searched = [];
    const accounts = ["Acme Robotics", "globex.com", "Initech"].map(readAccount);
    const found = await findSignals(async (body) => (searched.push(body), newsFor(body)), accounts, DEFAULT_SIGNAL_KINDS, day(30));
    assert.equal(searched.length, 9);
    assert.equal(found.searches, 9);
    assert.equal(found.failed, 0);
    assert.equal(found.cost_usd, 0.036);
    const [acme, globex, initech] = found.accounts;
    assert.deepEqual(acme.signals, [
        { kind: "hiring", title: "Acme Robotics is hiring 4 SDRs", url: "https://acme-robotics.com/careers", source: "acme-robotics.com", date: day(1), date_from: "seen" },
        { kind: "funding", title: "Acme Robotics raises $12M Series A", url: "https://techcrunch.com/2026/11/acme-robotics-raises", source: "techcrunch.com", date: day(5), date_from: "seen" },
        { kind: "leadership", title: "Acme Robotics appoints Jane Doe as CTO", url: "https://www.businesswire.com/acme-cto", source: "businesswire.com", date: day(10), date_from: "seen" },
    ]);
    assert.deepEqual(globex.signals, [{ kind: "leadership", title: "Globex names new CEO | Press", url: "https://www.globex.com/news/new-ceo", source: "globex.com", date: null, date_from: null }]);
    assert.deepEqual(initech.signals, []);
    assert.deepEqual(found.counts, { funding: 1, hiring: 1, leadership: 2 });

    // Only the kinds asked for: a result that reads only as another kind is left out.
    const hiringOnly = await findSignals(async (body) => newsFor(body), accounts.slice(1, 2), ["hiring"], day(30));
    assert.equal(hiringOnly.searches, 1);
    assert.deepEqual(hiringOnly.accounts[0].signals, []);
});

test("findSignals counts failed searches, a refused balance, and no cost when none is reported", async () => {
    const accounts = [readAccount("Acme Robotics")];
    const broke = await findSignals(async () => {
        throw new Error("HTTP 402: Insufficient balance");
    }, accounts, DEFAULT_SIGNAL_KINDS, day(30));
    assert.deepEqual([broke.failed, broke.low_balance, broke.cost_usd], [3, true, null]);

    let n = 0;
    const flaky = await findSignals(async (body) => {
        n += 1;
        if (n === 2) throw new Error("HTTP 503: down");
        return { results: newsFor(body).results };
    }, accounts, DEFAULT_SIGNAL_KINDS, day(30));
    assert.deepEqual([flaky.failed, flaky.low_balance, flaky.cost_usd], [1, false, null]);
});

test("agent-signals answers with the counts line, the table and the next steps; the data has every link and date", async () => {
    const tool = signalsTool(newsFor);
    const result = await tool.run({ accounts: ["Acme Robotics", "globex.com", "Initech"] });
    assert.equal(result.isError, undefined, text(result));
    const out = data(result);
    assert.equal(out.counts_line, "Of 3 accounts: **1** raised money · **1** hiring · **2** new leader");
    assert.equal(
        out.table_markdown,
        [
            "| Account | Signal | Source | Date |",
            "|---|---|---|---|",
            // These pages show no date of their own: only the day the search saw them.
            `| Acme Robotics | Hiring: Acme Robotics is hiring 4 SDRs | [acme-robotics.com](https://acme-robotics.com/careers) | seen ${day(1)} |`,
            `| Acme Robotics | Raised money: Acme Robotics raises $12M Series A | [techcrunch.com](https://techcrunch.com/2026/11/acme-robotics-raises) | seen ${day(5)} |`,
            `| Acme Robotics | New leader: Acme Robotics appoints Jane Doe as CTO | [businesswire.com](https://www.businesswire.com/acme-cto) | seen ${day(10)} |`,
            // A "|" in a title cannot break the table; no date from the search is no date.
            "| globex.com | New leader: Globex names new CEO / Press | [globex.com](https://www.globex.com/news/new-ceo) | — |",
        ].join("\n")
    );
    for (const row of out.table_markdown.split("\n")) assert.equal(row.split("|").length, 6, row);
    assert.deepEqual(out.counts, { funding: 1, hiring: 1, leadership: 2 });
    assert.deepEqual(out.no_signal, ["Initech"]);
    assert.equal(out.searches, 9);
    assert.equal(out.cost_usd, 0.036);
    assert.equal(out.since, day(30));
    assert.deepEqual(out.accounts[1], {
        account: "globex.com",
        domain: "globex.com",
        signals: [{ kind: "leadership", says: "New leader", title: "Globex names new CEO | Press", url: "https://www.globex.com/news/new-ceo", source: "globex.com", date: null, date_from: null }],
    });

    const said = text(result);
    assert.ok(said.startsWith("Show the person the line and the table as they are (their rows, columns and words: never a table of your own)"));
    assert.ok(said.indexOf(out.counts_line) < said.indexOf(out.table_markdown));
    assert.match(said, /9 Desearch searches, \$0\.036 in all\./);
    assert.match(said, /No funding, hiring or new-leader news for: Initech\./);
    assert.match(said, /1\. Draft outreach to these 2 accounts: find the right person at each \(company-enrich with its website, or people-search by company and role\), save them with agent-save-list with the signal as "why" and its link as source_url, then draft with one opener per person/);
    assert.match(said, /2\. Find the contacts at one account first\./);
    // One search per account and kind, from the last 30 days.
    assert.equal(tool.searched.length, 9);
    assert.ok(tool.searched.every((body) => body.start_date === day(30) && body.count === 10));
});

test("agent-signals says what it costs before it runs: the description, a free dry run, and the cost after", async () => {
    const tool = signalsTool(newsFor);
    // E2E 12-01 (buying#3): a price the person can hear before saying yes, never "a few cents".
    assert.match(tool.description, /Cost: one Desearch web search per account and kind, \$0\.003 each \(a search-api search of 10 results\): accounts × kinds searches \(at most 80, \$0\.24\)/);
    assert.match(tool.description, /Before calling, tell the person how many searches it makes and the most they cost/);

    const dry = await tool.run({ accounts: ["Acme Robotics", "Globex"], kinds: ["funding", "hiring"], dry_run: true });
    assert.equal(dry.isError, undefined);
    assert.match(text(dry), /^Nothing was searched \(dry run\)\. Checking 2 accounts for funding or hiring news from the last 30 days makes 4 Desearch web searches at \$0\.003 each: up to \$0\.012 in all\./);
    assert.deepEqual(data(dry), { dry_run: true, accounts: ["Acme Robotics", "Globex"], kinds: ["funding", "hiring"], days: 30, since: day(30), searches: 4, price_usd: 0.003, max_usd: 0.012 });
    assert.equal(tool.searched.length, 0);

    // A search that reports no cost: the person hears the most it could cost, at the list price.
    const quiet = signalsTool((body) => ({ results: newsFor(body).results }));
    const run = await quiet.run({ accounts: ["Acme Robotics"], kinds: ["leadership"], days: 14 });
    assert.match(text(run), /1 Desearch search, up to \$0\.003 in all\./);
    assert.equal(data(run).cost_usd, null);
    assert.equal(data(run).counts_line, "Of 1 account: **1** new leader");
    assert.equal(quiet.searched[0].start_date, day(14));
});

test("agent-signals checks the companies on a saved list, each once and at most twenty", async () => {
    const people = [
        { id: "c-1", name: "Ana", company: "Acme Robotics", website: "https://acme-robotics.com" },
        { id: "c-2", name: "Ben", company: "Acme Robotics" },
        { id: "c-3", name: "Cy", website: "https://www.globex.com/" },
        { id: "c-4", name: "Di", email: "di@example.com" },
        ...Array.from({ length: 25 }, (_, index) => ({ id: `x-${index}`, name: `P${index}`, company: `Company ${index}` })),
    ];
    const agents = fakeAgents({ "PAGE /contacts": people });
    const tool = signalsTool(newsFor, { agents: agents.client });
    const dry = await tool.run({ list_id: "list-7", dry_run: true, kinds: ["funding"] });
    assert.deepEqual(agents.calls[0], { method: "PAGE", path: "/contacts", query: { workspace_id: "ws-1", group_id: "list-7", limit: 100 } });
    assert.equal(data(dry).accounts.length, 20);
    assert.deepEqual(data(dry).accounts.slice(0, 3), ["Acme Robotics", "globex.com", "Company 0"]);
    assert.equal(data(dry).companies_on_list, 27);
    assert.match(text(dry), /The list has 27 companies; these are the first 20\./);
    assert.match(text(dry), /makes 20 Desearch web searches/);

    const run = await tool.run({ list_id: "list-7", kinds: ["funding"] });
    assert.equal(tool.searched.length, 20);
    assert.match(data(run).table_markdown, /\| Acme Robotics \| Raised money: Acme Robotics raises \$12M Series A \|/);

    const empty = signalsTool(newsFor, { agents: fakeAgents({ "PAGE /contacts": [{ id: "c-9", name: "Ana", email: "ana@example.com" }] }).client });
    const none = await empty.run({ list_id: "list-8" });
    assert.equal(none.isError, true);
    assert.match(text(none), /nobody on this list has a company name or website/);
    assert.equal(empty.searched.length, 0);
});

test("agent-signals refuses what it cannot do, in plain words", async () => {
    const tool = signalsTool(newsFor);
    for (const args of [{}, { accounts: ["Acme"], list_id: "list-7" }]) {
        const refused = await tool.run(args);
        assert.equal(refused.isError, true);
        assert.match(text(refused), /send accounts \(company names or websites\) or list_id, one of the two/);
    }
    assert.match(text(await tool.run({ accounts: ["!!!", "   "] })), /none of these is a company name or a website/);
    assert.equal(tool.searched.length, 0);

    const off = signalsTool(newsFor, { webSearch: null });
    assert.match(text(await off.run({ accounts: ["Acme"] })), /^Signals: not available here/);

    const broke = signalsTool(() => new Error("HTTP 402: Insufficient balance"));
    const low = await broke.run({ accounts: ["Acme Robotics"] });
    assert.equal(low.isError, true);
    assert.equal(text(low), `Signals: nothing was found, because the Desearch balance is too low for these searches. Give the person the top-up link: ${TOPUP}`);

    const down = signalsTool(() => new Error("HTTP 503: SupplierCo is down"));
    const failed = await down.run({ accounts: ["Acme Robotics"] });
    assert.equal(text(failed), "Signals: Desearch search is not available right now. Try again in a moment.");

    // Nothing found: said so, with what to try next.
    const nothing = signalsTool(() => ({ results: [] }));
    const empty = await nothing.run({ accounts: ["Initech"] });
    assert.equal(empty.isError, undefined);
    assert.equal(data(empty).table_markdown, null);
    assert.match(text(empty), /No funding, hiring or new-leader news names these accounts in the last 30 days\./);
    assert.match(text(empty), /1\. Look further back \(days 90\)\.\n2\. Check other accounts\.\n3\. Write to them anyway, from why they fit\./);
});

test("signalsReport counts only the kinds asked for", () => {
    const report = signalsReport({ accounts: [{ account: "A | B", signals: [{ kind: "funding", title: "A raises", url: "https://n.example/a", source: "n.example", date: "2026-11-20" }] }], counts: { funding: 1, hiring: 0, leadership: 0 } }, ["funding", "hiring"]);
    assert.equal(report.counts_line, "Of 1 account: **1** raised money · **0** hiring");
    assert.equal(report.table.split("\n")[2], "| A / B | Raised money: A raises | [n.example](https://n.example/a) | 2026-11-20 |");
});

test("agent-signals runs the search-api search on the person's own key, and its cost is the tool call's", async () => {
    const previous = getGlobalDispatcher();
    const mock = new MockAgent();
    mock.disableNetConnect();
    setGlobalDispatcher(mock);
    const seen = [];
    mock.get("https://api.desearch.ai")
        .intercept({ method: () => true, path: () => true })
        .reply(
            200,
            (opts) => {
                seen.push({ method: opts.method, path: opts.path, key: headerOf(opts.headers, "authorization"), body: JSON.parse(typeof opts.body === "string" ? opts.body : Buffer.from(opts.body).toString("utf8")) });
                return newsFor(seen.at(-1).body);
            },
            { headers: { "content-type": "application/json", "x-desearch-cost-usd": "0.004", "x-desearch-usage-count": "1" } }
        )
        .persist();
    const server = createDesearchMcpServer("dsr_test_key", {}, undefined, undefined, undefined, fakeAgents().client);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "agent-signals", version: "0.0.1" });
    try {
        await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
        const tools = (await client.listTools()).tools;
        const tool = tools.find((entry) => entry.name === "agent-signals");
        assert.equal(tool.annotations.readOnlyHint, true);
        const result = await client.callTool({ name: "agent-signals", arguments: { accounts: ["Acme Robotics"] } });
        assert.equal(result.isError, undefined, result.content[0].text);
        assert.deepEqual(
            seen.map((call) => [call.method, call.path, call.key]),
            [["POST", "/search", "dsr_test_key"], ["POST", "/search", "dsr_test_key"], ["POST", "/search", "dsr_test_key"]]
        );
        assert.deepEqual(seen.map((call) => call.body.query).sort(), [
            "Acme Robotics announces appointment new chief officer",
            "Acme Robotics hiring account executive sales jobs",
            "Acme Robotics raises funding round investors",
        ]);
        assert.deepEqual(result._meta, { cost_usd: 0.012, usage_count: 3 });
        assert.equal(data(result).counts_line, "Of 1 account: **1** raised money · **1** hiring · **1** new leader");
    } finally {
        await client.close();
        await server.close();
        setGlobalDispatcher(previous);
        await mock.close();
    }
});
