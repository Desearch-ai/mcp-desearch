/**
 * The web-only profile of this server, served at /mcp/web for connector directories
 * (the Claude directory first). Same code, same sign-in and the same Desearch API key
 * as /mcp, but only web search, page reading and the balance:
 *
 * - every other tool (X, social, People Search, Company Search, Monitors, Agents,
 *   ai-search) is not registered, so it is neither listed nor callable by name;
 * - the page reading tools refuse X and social network pages;
 * - search results drop links to X and social network pages, and search-api
 *   excludes their domains in the API call itself.
 *
 * The full server at /mcp is unchanged.
 */

/** full = /mcp, web = /mcp/web (this file), chatgpt = /mcp/chatgpt (chatgpt-profile.ts). */
export type ServerProfile = "full" | "web" | "chatgpt";

export const WEB_PROFILE_PATH = "/mcp/web";

/** The only tools the web profile registers. */
export const WEB_PROFILE_TOOLS: ReadonlySet<string> = new Set([
    "search-api",
    "search",
    "fetch",
    "extract",
    "balance",
]);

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

export const WEB_PROFILE_INSTRUCTIONS =
    "Search the public web and read web pages with Desearch. search-api is the main web search, on the Desearch index: ranked pages with the passage that best matches the query, and with summary: true a short answer with numbered citations. Use search for titles and links, then fetch with a result URL to read the page; extract reads a page as text, markdown or HTML. This connector does not search or read X or social network pages. balance returns what the billing account can still spend in USD. Calls need a Desearch account (sign in) or API key.";

export const WEB_PROFILE_BALANCE_DESCRIPTION =
    "What the Desearch billing account behind this sign-in or API key can still spend, in US dollars: { balance_usd, currency }. Free, and not counted as usage. The amount covers the billing account as a whole and already subtracts unsettled spend. An account without funds can return 'HTTP 402: Insufficient balance'.";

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
