/**
 * Which tools each address offers (Giga 2026-12-18: no social APIs in our MCP; Desearch
 * Agents stays for our own customers).
 *
 * - "customer" (/mcp and stdio, the default): Web Search (search-api, search), Extract
 *   (extract, fetch), People Search and Company Search with the tools that follow and stop
 *   their jobs, and the Desearch Agents tools (agent-*) where the agents service is configured.
 * - "store" (/mcp/search): the same four products without Agents, 19 tools, for stores
 *   (Agents tools send messages and buy domains).
 * - "web" (/mcp/web): Web Search and Extract only, for a store that refuses the contact tools.
 * - "x" (/mcp/x): everything "customer" has (Agents too) plus the X read tools (X_READ_TOOLS),
 *   for clients that use the X read tools on the hosted server. Not named
 *   in store texts; it does not follow the legacy server setting.
 * - "social" (/mcp/social): reads only, 15 tools: the X read tools except x-links-search (SOCIAL_PROFILE_TOOLS)
 *   and tiktok, instagram, facebook, youtube, reddit, threads. No web search, no page reading, no
 *   People/Company Search, no Monitors, no Agents tools or prompts, nothing that takes a free prompt
 *   for a model. Does not follow the legacy server setting.
 * - "legacy": every tool as before (X, social, ai-search, the old web and link tools,
 *   web-crawl, Monitors, balance, Agents). Only for /mcp, only when the server setting
 *   DESEARCH_MCP_LEGACY_TOOLS is 1 or true; off by default.
 *
 * Outside "legacy" a tool that is out is not registered, so it is neither listed nor callable
 * by name; the page reading tools refuse X and social network pages, search results drop
 * links to them, and search-api excludes their domains in the API call itself.
 */

export type ServerProfile = "customer" | "store" | "web" | "x" | "social" | "legacy";

export const STORE_PROFILE_PATH = "/mcp/search";

export const X_PROFILE_PATH = "/mcp/x";

export const SOCIAL_PROFILE_PATH = "/mcp/social";

/** The server setting that brings every old tool back on /mcp. Off unless 1 or true. */
export function legacyToolsEnabled(): boolean {
    return /^(1|true)$/i.test((process.env.DESEARCH_MCP_LEGACY_TOOLS ?? "").trim());
}

/** The profile of /mcp (and of stdio): customer, or legacy when the server setting is on. */
export function defaultProfile(): ServerProfile {
    return legacyToolsEnabled() ? "legacy" : "customer";
}

/** Whether a profile has the Desearch Agents tools and prompts. */
export function profileHasAgents(profile: ServerProfile): boolean {
    return profile === "customer" || profile === "x" || profile === "legacy";
}

export const WEB_PROFILE_PATH = "/mcp/web";

/** The only tools the web profile registers: Web Search and Extract. */
export const WEB_PROFILE_TOOLS: ReadonlySet<string> = new Set([
    "search-api",
    "search",
    "fetch",
    "extract",
]);

/** The four products: the store profile's whole list, and the customer profile's list besides Agents. */
export const STANDARD_PROFILE_TOOLS: ReadonlySet<string> = new Set([
    ...WEB_PROFILE_TOOLS,
    "people-search",
    "people-search-status",
    "people-search-pause",
    "people-search-resume",
    "people-search-cancel",
    "people-search-tasks",
    "people-profiles",
    "people-search-export",
    "company-search",
    "company-enrich",
    "company-search-status",
    "company-search-pause",
    "company-search-resume",
    "company-search-cancel",
    "company-search-tasks",
]);

/** The X read tools; the x profile adds them to the customer list. */
export const X_READ_TOOLS: ReadonlySet<string> = new Set([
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
]);

/**
 * The only tools the social profile registers: nine of the X read tools (x-links-search takes a
 * free prompt and is deprecated, so it stays out) and the six social network tools.
 */
export const SOCIAL_PROFILE_TOOLS: ReadonlySet<string> = new Set([
    "x-search",
    "x-posts-by-urls",
    "x-post-by-id",
    "x-posts-by-user",
    "x-post-retweeters",
    "x-user-posts",
    "x-user-replies",
    "x-post-replies",
    "x-trends",
    "tiktok",
    "instagram",
    "facebook",
    "youtube",
    "reddit",
    "threads",
]);

/** Whether a profile registers a tool. Agents tools are decided by profileHasAgents. */
export function profileHasTool(profile: ServerProfile, name: string, agentTool = false): boolean {
    if (profile === "legacy") {
        return true;
    }
    if (agentTool) {
        return profileHasAgents(profile);
    }
    if (profile === "social") {
        return SOCIAL_PROFILE_TOOLS.has(name);
    }
    if (profile === "x" && X_READ_TOOLS.has(name)) {
        return true;
    }
    return (profile === "web" ? WEB_PROFILE_TOOLS : STANDARD_PROFILE_TOOLS).has(name);
}

/**
 * X and social network domains (and their short-link domains). A host matches the
 * domain itself and every subdomain (m.facebook.com, old.reddit.com, vm.tiktok.com).
 */
export const SOCIAL_DOMAINS: readonly string[] = [
    "x.com",
    "twitter.com",
    "t.co",
    "linkedin.com",
    "lnkd.in",
    "facebook.com",
    "fb.com",
    "fb.me",
    "fb.watch",
    "instagram.com",
    "instagr.am",
    "tiktok.com",
    "threads.net",
    "threads.com",
    "reddit.com",
    "redd.it",
    "youtube.com",
    "youtu.be",
    "youtube-nocookie.com",
    "pinterest.com",
    "pin.it",
    "snapchat.com",
];

const WEB_INSTRUCTIONS =
    "Search the public web and read web pages with Desearch. search-api is the main web search, on the Desearch index: ranked pages with the passage that best matches the query, and with summary: true a short answer with numbered citations. Use search for titles and links, then fetch with a result URL to read the page; extract reads a page as text, markdown or HTML. Web search and page reading do not search or read X or social network pages.";

export const WEB_PROFILE_INSTRUCTIONS = `${WEB_INSTRUCTIONS} Calls need a Desearch account (sign in) or API key.`;

export const STANDARD_PROFILE_INSTRUCTIONS =
    `${WEB_INSTRUCTIONS} People Search finds people who match a plain-language description from public profiles and posts on X, YouTube, LinkedIn and TikTok, with only the contacts they list publicly: people-search starts a paid job billed to the user's Desearch balance, people-search-status reads progress and the people found, people-search-pause, people-search-resume and people-search-cancel pause, resume or cancel it, people-search-tasks lists the jobs, and people-profiles and people-search-export read the people found. Company Search finds companies on the web from a description, and Company Enrich reads the domains you send; both collect public emails, phones, social profiles and leaders, each with the page it came from: company-search and company-enrich start paid jobs billed to the user's Desearch balance, company-search-status reads progress and the companies, company-search-pause, company-search-resume and company-search-cancel pause, resume or cancel a task, and company-search-tasks lists them. Set company-search's max_cost_usd only when the user agreed to that budget. Calls need a Desearch account (sign in) or API key.`;

export const X_PROFILE_INSTRUCTIONS =
    "The X tools read public X (Twitter) data: x-search searches posts with filters, x-links-search finds post links for a prompt, x-posts-by-urls and x-post-by-id read posts, x-posts-by-user and x-user-posts read a user's posts, x-user-replies a user's replies, x-post-replies and x-post-retweeters the replies and reposts of a post, and x-trends the trending topics for a location. Each X read is billed to the user's Desearch balance.";

export const SOCIAL_PROFILE_INSTRUCTIONS =
    "Read public X (Twitter) and social network data with Desearch. X: x-search searches posts with filters, x-posts-by-urls and x-post-by-id read posts, x-posts-by-user and x-user-posts read a user's posts, x-user-replies a user's replies, x-post-replies and x-post-retweeters the replies and reposts of a post, and x-trends the trending topics for a location. tiktok, instagram, facebook, youtube, reddit and threads read public posts, profiles, comments, hashtags, YouTube transcripts and channels, and subreddits: set action and that action's arguments; list actions return next_cursor for the next page where the platform has one. These tools only read; each read is billed to the user's Desearch balance. Calls need a Desearch account (sign in) or API key.";

export const SOCIAL_PAGE_REFUSAL =
    "This connector does not read X or social network pages. Pass the URL of a page on the open web.";

function hostOf(value: string): string | null {
    const trimmed = value.trim();
    if (!trimmed) {
        return null;
    }
    const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed.replace(/^\/+/, "")}`;
    try {
        return new URL(withScheme).hostname.toLowerCase().replace(/\.+$/, "");
    } catch {
        return null;
    }
}

export function isSocialHost(host: string): boolean {
    const name = host.toLowerCase().replace(/\.+$/, "");
    return SOCIAL_DOMAINS.some((domain) => name === domain || name.endsWith(`.${domain}`));
}

/** True when the URL points at an X or social network page. */
export function isSocialUrl(value: string): boolean {
    const host = hostOf(value);
    return host !== null && isSocialHost(host);
}

const LINK_FIELDS = ["url", "link", "href"] as const;

function pointsAtSocialPage(item: unknown): boolean {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
        return false;
    }
    const record = item as Record<string, unknown>;
    return LINK_FIELDS.some((field) => typeof record[field] === "string" && isSocialUrl(record[field] as string));
}

/** Drop, at any depth, the list entries whose url, link or href is an X or social network page. */
export function dropSocialLinks<T>(value: T): T {
    if (Array.isArray(value)) {
        return value.filter((item) => !pointsAtSocialPage(item)).map((item) => dropSocialLinks(item)) as T;
    }
    if (typeof value === "object" && value !== null) {
        const out: Record<string, unknown> = {};
        for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
            out[key] = dropSocialLinks(entry);
        }
        return out as T;
    }
    return value;
}

/** search-api's exclude_domains with the social domains first, within the API's limit of 1,200. */
export function withSocialExcluded(excluded: string[] | undefined): string[] {
    const own = (excluded ?? []).filter((domain) => !SOCIAL_DOMAINS.includes(domain.trim().toLowerCase()));
    return [...SOCIAL_DOMAINS, ...own].slice(0, 1200);
}
