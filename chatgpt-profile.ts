/**
 * The ChatGPT profile of this server, served at /mcp/chatgpt for the Desearch app in
 * ChatGPT and Codex (OpenAI Apps). Same code, same sign-in and the same Desearch API key
 * as /mcp, but only web search, X, People Search, Company Search and the balance:
 *
 * - every other tool (ai-search, legacy web routes, extract, social readers, Monitors,
 *   Agents) is not registered, so it is neither listed nor callable by name;
 * - the agents service is never attached, so no agent prompt or instruction is shown.
 *
 * The full server at /mcp is unchanged.
 */

export const CHATGPT_PROFILE_PATH = "/mcp/chatgpt";

/** The only tools the ChatGPT profile registers (30). */
export const CHATGPT_PROFILE_TOOLS: ReadonlySet<string> = new Set([
    // Web
    "search-api",
    "search",
    "web-search",
    "fetch",
    // X
    "x-search",
    "x-links-search",
    "x-posts-by-urls",
    "x-post-by-id",
    "x-posts-by-user",
    "x-post-retweeters",
    "x-user-posts",
    "x-user-replies",
    "x-post-replies",
    "x-trends",
    // People Search
    "people-search",
    "people-search-status",
    "people-search-pause",
    "people-search-resume",
    "people-search-cancel",
    "people-search-tasks",
    "people-profiles",
    "people-search-export",
    // Company Search
    "company-search",
    "company-enrich",
    "company-search-status",
    "company-search-pause",
    "company-search-resume",
    "company-search-cancel",
    "company-search-tasks",
    // Account
    "balance",
]);

export const CHATGPT_PROFILE_INSTRUCTIONS =
    "Search the public web and X with Desearch, and find people and companies. search-api is the main web search, on the Desearch index: ranked pages with the passage that best matches the query, and with summary: true a short answer with numbered citations. Use search for titles and links, then fetch with a result URL to read the page as text. x-search and the other x- tools read public X posts, profiles, replies, retweeters and trends. People Search finds people and creators from a plain description: people-search starts a paid job billed to the user's Desearch balance, people-search-status reads progress, people-search-pause, people-search-resume and people-search-cancel pause, resume or cancel it, and people-search-export returns the people found as CSV or JSON Lines. Company Search finds companies on the web from a description and company-enrich reads the domains you send: both start paid jobs billed to the user's Desearch balance, company-search-status reads progress and the companies, and company-search-pause, company-search-resume and company-search-cancel pause, resume or cancel a task. Set company-search's max_cost_usd only when the user agreed to that budget. balance returns what the billing account can still spend in USD. Calls need a Desearch account (sign in) or API key.";
