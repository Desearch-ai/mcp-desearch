/**
 * What the Desearch searches an agent runs cost, so the assistant can say the
 * price before the first paid search instead of after it.
 *
 * These are Desearch's own list prices: the Console `pricing` table, the rows
 * the API bills with (checked on dev and against the public pricing page on
 * 2026-12-01, X rates updated 2026-12-09). X search and replies are $0.19
 * per 1,000 posts, X post lookups are $0.15 per 1,000 posts, and retweeters
 * are $0.15 per 1,000 unique users returned. `POST /search`
 * (search-api, agent-signals) $0.30 per 1,000 results, at least 10 and at
 * most 20 billed a call; `/web` $0.001 a search; a page read (fetch, extract,
 * web-crawl) $0.0005, or $0.0015 when it needs JavaScript; Threads and Reddit
 * $0.00207 a request; Company Enrich $0.05 a company read; Company Search
 * $0.045 a company delivered.
 *
 * Every billed tool result also ends with what that call really cost ("Cost
 * of this call", server.ts), so a price that changes shows there at once.
 */

export interface SearchPrice {
    /** The tools that cost this, as the assistant calls them. */
    tools: string[];
    /** The list price, as the person reads it. */
    price: string;
    /** The most one call usually costs, in dollars, for "up to $X for N searches". */
    per_call_usd: number;
    /** The same in words. */
    per_call: string;
}

/** Dollars without float noise (0.0029999999999999996 is 0.003). */
export const usd6 = (value: number): number => Math.round(value * 1e6) / 1e6;

const X_SEARCH_POST_USD = 0.00019;
const X_LOOKUP_UNIT_USD = 0.00015;
export const X_SEARCH_POST_RATE = "$0.19 per 1,000 posts";
export const X_RETURNED_POST_RATE = "$0.15 per 1,000 posts returned";
export const X_RETURNED_USER_RATE = "$0.15 per 1,000 unique users returned";
/** search-api: $0.30 per 1,000 results, 10 to 20 billed a call. */
export const SEARCH_RESULT_USD = 0.0003;
export const SEARCH_MIN_BILLED = 10;
export const SEARCH_MAX_BILLED = 20;
/** One agent-signals check: one search-api search of 10 results. */
export const SIGNAL_SEARCH_USD = usd6(SEARCH_RESULT_USD * 10);
export const COMPANY_ENRICH_USD = 0.05;
/** One `/web` search: $0.001. agent-signals checks each account's funding filings with one. */
export const FILING_CHECK_USD = 0.001;
/**
 * People Search, per person delivered (the public pricing page, 2026-11-26: LinkedIn $15, X $25, YouTube $10,
 * TikTok $15 per 1,000). A search holds `count` times this at its start and returns what it does not use: in
 * round 6 a LinkedIn search of 5 held $0.075, and Claude guessed $0.25 because the state had no price.
 */
export const PEOPLE_SEARCH_USD = { linkedin: 0.015, tiktok: 0.015, x: 0.025, youtube: 0.01 } as const;

/** "$0.003", "$0.05", "$0.015", "$1.20": at least cents, and every decimal a price under a cent has. */
export function priceUsd(value: number): string {
    const text = (Math.round(value * 1e5) / 1e5).toFixed(5).replace(/0+$/, "");
    const [whole, part = ""] = text.split(".");
    return `$${whole}.${part.padEnd(2, "0")}`;
}

/** What `count` searches at `perCall` cost at most: "up to $0.03 for 10 searches". */
export function upTo(count: number, perCall: number, one = "search", many = "searches"): string {
    return `up to ${priceUsd(count * perCall)} for ${count} ${count === 1 ? one : many}`;
}

export const SEARCH_PRICES: readonly SearchPrice[] = [
    {
        tools: ["x-search", "x-posts-by-user", "x-user-replies", "x-post-replies"],
        price: X_SEARCH_POST_RATE,
        per_call_usd: usd6(X_SEARCH_POST_USD * 20),
        per_call: `${priceUsd(X_SEARCH_POST_USD * 20)}/20 posts`,
    },
    {
        tools: ["x-user-posts", "x-post-retweeters"],
        price: "$0.15 per 1,000 timeline posts or unique retweeters",
        per_call_usd: usd6(X_LOOKUP_UNIT_USD * 60),
        per_call: `${priceUsd(X_LOOKUP_UNIT_USD * 60)}/60 posts, ${priceUsd(X_LOOKUP_UNIT_USD * 20)}/20 users`,
    },
    {
        tools: ["search-api"],
        price: "$0.30 per 1,000 results, 10 to 20 billed a call",
        per_call_usd: usd6(SEARCH_RESULT_USD * SEARCH_MAX_BILLED),
        per_call: `${priceUsd(SEARCH_RESULT_USD * SEARCH_MIN_BILLED)} a search of 10 results, at most ${priceUsd(SEARCH_RESULT_USD * SEARCH_MAX_BILLED)}`,
    },
    {
        tools: ["agent-signals"],
        price: "one search-api search of 10 results per account and kind, and with funding one web search per account for its filings ($0.001)",
        per_call_usd: SIGNAL_SEARCH_USD,
        per_call: `${priceUsd(SIGNAL_SEARCH_USD)} a check (one account, one kind); its dry_run gives max_usd`,
    },
    { tools: ["web-search"], price: "$0.001 a search", per_call_usd: 0.001, per_call: "$0.001 a search" },
    {
        tools: ["fetch", "extract", "web-crawl"],
        price: "$0.0005 a page ($0.0015 when it needs JavaScript)",
        per_call_usd: 0.0015,
        per_call: "$0.0005 a page, at most $0.0015",
    },
    { tools: ["threads", "reddit"], price: "$0.00207 a request", per_call_usd: 0.00207, per_call: "$0.00207 a search" },
    {
        tools: ["company-enrich"],
        price: "$0.05 a company read (a site that cannot be read is free)",
        per_call_usd: COMPANY_ENRICH_USD,
        per_call: "$0.05 per domain",
    },
    {
        tools: ["people-search"],
        price: "per person it finds: $0.015 on LinkedIn and TikTok, $0.025 on X, $0.01 on YouTube; it holds count times that at the start and returns the rest",
        per_call_usd: usd6(PEOPLE_SEARCH_USD.linkedin * 5),
        per_call: `${priceUsd(PEOPLE_SEARCH_USD.linkedin * 5)} held for count 5 on LinkedIn (${priceUsd(PEOPLE_SEARCH_USD.x * 5)} on X, ${priceUsd(PEOPLE_SEARCH_USD.youtube * 5)} on YouTube); you pay only for the people it finds`,
    },
    {
        tools: ["company-search"],
        price: "$0.045 a company delivered",
        per_call_usd: 0.045,
        per_call: "$0.045 per company it delivers (reserved_cost_usd says the most)",
    },
];

/** One line for the playbook and the state: what each search costs, and the rule for saying it. */
export const SEARCH_PRICE_RULE =
    'Searches are paid from the Desearch balance at these prices. Before the first paid search of a step, say "up to $X for N searches" (search_prices) and ask once; each result ends with what it really cost.';
