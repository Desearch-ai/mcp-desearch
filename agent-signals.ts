/**
 * Buying signals for the agent tools (agent-signals in agents-tools.ts): news
 * that a company is likely to buy now. For each account and each kind it runs
 * one Desearch web search (the same `POST /search` as the search-api tool, on
 * the person's own key), keeps the results that name the account and read like
 * that kind of news, and returns the newest few per account.
 *
 * Nothing here is guessed. A signal's date is the one the page itself shows (in
 * its address, title or passage), because the date a search gives is often the
 * day it saw the page, which can be weeks after the news. When the page shows
 * none, the search's date is kept and marked as the day the page was seen.
 */

export const SIGNAL_KINDS = ["funding", "hiring", "leadership", "expansion"] as const;
export type SignalKind = (typeof SIGNAL_KINDS)[number];
/** What a call checks when the person names no kind: expansion (a new location) only when asked. */
export const DEFAULT_SIGNAL_KINDS: readonly SignalKind[] = ["funding", "hiring", "leadership"];

interface KindRule {
    /** For the counts line: "**2** raised money". */
    says: string;
    /** Before a signal in the table: "Raised money: …". */
    label: string;
    /** Words added to the account's name in its search. */
    query: string;
    /** A result reads like this kind when its title, passage or address has one of these. */
    words: RegExp[];
}

/** An opening said before it happens: "coming to Cedar Park", "to open at Fields West", "headed to Frisco". */
const ANNOUNCED_OPENING: RegExp[] = [
    /\bcoming (?:to|soon)\b/,
    /\b(?:to|will|set to|plans? to|slated to|now) open\b/,
    /\bhead(?:s|ed|ing) to\b/,
    /\bbring(?:s|ing)? [a-z0-9 ]{1,40} to\b/,
    /\bsign(?:s|ed)? (?:a |an |its )?(?:new )?leases?\b/,
    /\bbreak(?:s|ing)? ground\b/,
];

export const SIGNAL_RULES: Record<SignalKind, KindRule> = {
    funding: {
        says: "raised money",
        label: "Raised money",
        query: "raises funding round investors",
        words: [/\brais(?:e|es|ed|ing)\b/, /\bfunding\b/, /\bseed\b/, /\bseries [a-f]\b/, /\binvestments?\b/, /\binvestors?\b/, /\bround\b/, /\bvaluation\b/, /\bfinancing\b/, /\bform d\b/, /\bofferings?\b/],
    },
    hiring: {
        says: "hiring",
        label: "Hiring",
        query: "hiring account executive sales jobs",
        words: [/\bhiring\b/, /\bjobs?\b/, /\bcareers?\b/, /\bopen roles?\b/, /\bsdrs?\b/, /\baccount executives?\b/, /\bsales roles?\b/],
    },
    leadership: {
        says: "new leader",
        label: "New leader",
        query: "announces appointment new chief officer",
        words: [
            /\bappoint(?:s|ed|ment)\b/,
            /\bnames\b/,
            /\bnamed\b/,
            /\bjoin(?:s|ed) as\b/,
            /\bhas joined\b/,
            /\bwelcomes\b/,
            /\bhires\b/,
            /\bnew (?:ceo|cto|cfo|coo|cmo|cro|ciso|vp|vice president|head of|chief)\b/,
            /\bchief(?: [a-z]+){1,3} officer\b/,
            /\bpromoted\b/,
            /\b(?:new|executive|leadership|management) team\b/,
        ],
    },
    expansion: {
        says: "opened or announced a new location",
        label: "New location",
        query: "opens new location expansion",
        words: [
            /\bopen(?:s|ed|ing)\b/,
            /\bnew locations?\b/,
            /\bexpan(?:ds|ded|ding|sion)\b/,
            /\b(?:second|third|fourth|fifth|another) (?:location|restaurant|store|office|outpost|site|clinic|studio)\b/,
            /\bgrand opening\b/,
            /\bdebut(?:s|ed|ing)?\b/,
            // An announced opening (round 6 missed "Haywire Coming to Cedar Park" and "Tokyo Rodeo to open at Fields West").
            ...ANNOUNCED_OPENING,
        ],
    },
};

/** The most accounts one call checks, and the most signals kept for each. */
export const MAX_SIGNAL_ACCOUNTS = 20;
export const SIGNALS_PER_ACCOUNT = 3;

export interface SignalAccount {
    /** As the person would read it: the name, or the website. */
    account: string;
    /** The company name to look for in a result, when there is one. */
    name: string | null;
    /** Its website's host without www., when known. */
    domain: string | null;
    /** Where it is (a city, state or country, e.g. "Austin, Texas"): the ask's place, or the contact's location. */
    place?: string | null;
    /** Names it also trades under (a restaurant group's restaurants: Adair Concepts runs Los Tios), searched for openings. */
    brands?: string[];
}

export interface Signal {
    kind: SignalKind;
    title: string;
    url: string;
    /** The site it is on, e.g. techcrunch.com. */
    source: string;
    /** YYYY-MM-DD: the page's own date when it shows one, else the day the search saw it; null when neither. */
    date: string | null;
    /** Where `date` comes from: "page" (the news's own date), "seen" (the day the search saw the page; the news can be older), or null. */
    date_from: "page" | "seen" | null;
}

export interface AccountSignals extends SignalAccount {
    signals: Signal[];
    /** The account's place when none of its news says it (round 5: a Los Angeles group passed as a Texas one); else absent. */
    place_not_shown?: string;
}

export interface SignalsFound {
    accounts: AccountSignals[];
    /** Accounts with at least one signal of each kind. */
    counts: Record<SignalKind, number>;
    searches: number;
    /** Funding filing checks (one `/web` search per account when funding is asked). */
    filing_checks: number;
    failed: number;
    /** At least one search was refused for a low balance. */
    low_balance: boolean;
    /** The searches' own reported cost, added up; null when none reported one. */
    cost_usd: number | null;
}

/** A web search on the Desearch index: the request body of `POST /search`, its parsed response. */
export type WebSearch = (body: Record<string, unknown>) => Promise<unknown>;
/** A Desearch web search (`GET /web`, results as a search engine shows them): the query, its parsed response. */
export type WebSerp = (query: string) => Promise<unknown>;

type Rec = Record<string, unknown>;
const rec = (value: unknown): Rec => (value && typeof value === "object" && !Array.isArray(value) ? (value as Rec) : {});
const str = (value: unknown, max: number): string | null =>
    typeof value === "string" && value.trim() ? value.replace(/\s+/g, " ").trim().slice(0, max) : null;

/** The host of a website or address (no www., lower case), or null when the text is not one. */
export function hostOf(value: string): string | null {
    const text = value.trim();
    if (!text || /\s/.test(text)) return null;
    const withScheme = /^https?:\/\//i.test(text) ? text : /^[a-z0-9][a-z0-9.-]*\.[a-z]{2,63}(?:[/:?#].*)?$/i.test(text) ? `https://${text}` : null;
    if (!withScheme) return null;
    try {
        const host = new URL(withScheme).hostname.toLowerCase().replace(/^www\./, "");
        return /^[a-z0-9.-]+\.[a-z]{2,63}$/.test(host) ? host : null;
    } catch {
        return null;
    }
}

/** The name part of a host: "acme" for acme.com, app.acme.com or acme.co.uk. */
function hostName(host: string): string {
    const labels = host.split(".");
    // A two-part ending such as co.uk or com.au.
    const twoPart = labels.length >= 3 && labels[labels.length - 1].length === 2 && labels[labels.length - 2].length <= 3;
    return labels[labels.length - (twoPart ? 3 : 2)] ?? host;
}

/** Words of a text for matching: lower case, accents and punctuation dropped. */
function words(value: string): string {
    return value
        .normalize("NFKD")
        .replace(/[̀-ͯ]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .trim();
}

const COMPANY_ENDINGS = /\s+(?:inc|incorporated|llc|ltd|limited|gmbh|corp|corporation|co|company|plc|sa|ag|bv|srl|oy|ab)$/;

/** A company name as it is matched: "Acme Robotics, Inc." is "acme robotics". */
function nameWords(name: string): string | null {
    let found = words(name);
    while (COMPANY_ENDINGS.test(found)) found = found.replace(COMPANY_ENDINGS, "");
    return found.length >= 2 ? found : null;
}

/**
 * One account from what the person (or their assistant) typed: a company name,
 * its website, or both, as in "Ramp (ramp.com)", "Rippling — rippling.com" or
 * "Vanta, vanta.com".
 */
export function readAccount(value: string): SignalAccount | null {
    const text = str(value, 200);
    if (!text) return null;
    const host = hostOf(text);
    if (host) return { account: host, name: hostName(host), domain: host };
    // A website inside the text: the rest (without brackets and dashes) is the name.
    const inside = text.match(/(?:https?:\/\/)?(?:www\.)?[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.[a-z]{2,63}(?:\/[^\s)]*)?/i);
    const domain = inside ? hostOf(inside[0]) : null;
    const rest = (inside ? text.replace(inside[0], " ") : text).replace(/[()[\]{}<>|,;:—–]+|\s-\s/g, " ").replace(/\s+/g, " ").trim();
    const name = nameWords(rest) ? rest : domain ? hostName(domain) : null;
    if (!name) return null;
    return { account: domain && name !== hostName(domain) ? `${name} (${domain})` : name, name, domain };
}

/** One account from a saved contact: its company and website, when it has them. */
export function contactAccount(contact: unknown): SignalAccount | null {
    const entry = rec(contact);
    const name = str(entry.company, 200);
    const website = str(entry.website, 500);
    const domain = website ? hostOf(website) : null;
    const place = str(entry.location, 200);
    if (name && nameWords(name)) return { account: name, name, domain, ...(place ? { place } : {}) };
    if (domain) return { account: domain, name: hostName(domain), domain, ...(place ? { place } : {}) };
    return null;
}

/** Accounts without repeats (same website, or same name), in the order given. */
export function distinctAccounts(accounts: (SignalAccount | null)[]): SignalAccount[] {
    const seen = new Set<string>();
    const kept: SignalAccount[] = [];
    for (const account of accounts) {
        if (!account) continue;
        const keys = [account.domain ? `d:${account.domain}` : null, account.name ? `n:${nameWords(account.name)}` : null].filter(
            (key): key is string => key !== null
        );
        if (keys.some((key) => seen.has(key))) continue;
        for (const key of keys) seen.add(key);
        kept.push(account);
    }
    return kept;
}

export interface SearchHit {
    title: string | null;
    url: string;
    snippet: string;
    /** The date the search gave: often the day it saw the page, not the day of the news. */
    date: string | null;
    /** The date the page itself shows, in its address, title or passage; null when it shows none. */
    page_date: string | null;
}

/** "2026-11-03T10:00:00Z" as 2026-11-03; null for anything that is not a date. */
function readDate(value: unknown): string | null {
    const text = str(value, 40);
    if (!text || !/^\d{4}-\d{2}-\d{2}/.test(text) || Number.isNaN(Date.parse(text))) return null;
    return text.slice(0, 10);
}

const MONTH_NUMBERS: Record<string, number> = {
    jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
    jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};
const MONTH_NAME = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
/** "Oct 15, 2026", "October 15 2026", "Oct. 15th, 2026". */
const MONTH_DAY_YEAR = new RegExp(`\\b${MONTH_NAME}\\.? (\\d{1,2})(?:st|nd|rd|th)?,? (20\\d{2})\\b`, "gi");
/** "15 October 2026", "15 Oct. 2026". */
const DAY_MONTH_YEAR = new RegExp(`\\b(\\d{1,2}) ${MONTH_NAME}\\.?,? (20\\d{2})\\b`, "gi");
/** "2026-10-15". */
const ISO_DAY = /\b(20\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b/g;
/** A news address with its day: /2026/10/15/ or /2026-10-15. */
const ADDRESS_DAY = /\/(20\d{2})[/-](0[1-9]|1[0-2])[/-](0[1-9]|[12]\d|3[01])(?=[/._-]|$)/;

/** YYYY-MM-DD for a real calendar day, else null. */
function dayOf(year: number, month: number, day: number): string | null {
    const at = new Date(Date.UTC(year, month - 1, day));
    if (at.getUTCFullYear() !== year || at.getUTCMonth() !== month - 1 || at.getUTCDate() !== day) return null;
    return at.toISOString().slice(0, 10);
}

/** Every full date written in a text, in reading order. */
function datesIn(text: string): string[] {
    const found: { at: number; day: string }[] = [];
    const add = (at: number, day: string | null) => day && found.push({ at, day });
    for (const match of text.matchAll(MONTH_DAY_YEAR)) add(match.index ?? 0, dayOf(Number(match[3]), MONTH_NUMBERS[match[1].toLowerCase()], Number(match[2])));
    for (const match of text.matchAll(DAY_MONTH_YEAR)) add(match.index ?? 0, dayOf(Number(match[3]), MONTH_NUMBERS[match[2].toLowerCase()], Number(match[1])));
    for (const match of text.matchAll(ISO_DAY)) add(match.index ?? 0, dayOf(Number(match[1]), Number(match[2]), Number(match[3])));
    return found.sort((a, b) => a.at - b.at).map((entry) => entry.day);
}

/**
 * The date a page itself shows: the day in its address (news sites put it there), else the
 * first date in its title, else the first in its passage. A date after the day the search saw
 * the page (or after tomorrow) is not the news's date and is skipped.
 */
export function pageDate(hit: Pick<SearchHit, "title" | "snippet" | "url" | "date">, now = Date.now()): string | null {
    const latest = [hit.date, new Date(now + 86_400_000).toISOString().slice(0, 10)].filter((day): day is string => Boolean(day)).sort()[0];
    const fits = (day: string | null): day is string => Boolean(day) && (day as string) <= latest;
    let path = "";
    try {
        path = new URL(hit.url).pathname;
    } catch {
        // No address date.
    }
    const inAddress = path.match(ADDRESS_DAY);
    const addressDay = inAddress ? dayOf(Number(inAddress[1]), Number(inAddress[2]), Number(inAddress[3])) : null;
    if (fits(addressDay)) return addressDay;
    for (const text of [hit.title ?? "", hit.snippet]) {
        const day = datesIn(text).find(fits);
        if (day) return day;
    }
    return null;
}

/** The results of one `POST /search`, field by field. */
export function readHits(body: unknown): SearchHit[] {
    const hits: SearchHit[] = [];
    for (const entry of Array.isArray(rec(body).results) ? (rec(body).results as unknown[]) : []) {
        const result = rec(entry);
        const url = str(result.url, 2000);
        if (!url || !/^https?:\/\//i.test(url)) continue;
        const highlights = Array.isArray(result.highlights) ? result.highlights.filter((item): item is string => typeof item === "string") : [];
        const hit = {
            title: str(result.title, 300),
            url,
            snippet: str(highlights.join(" "), 1000) ?? str(result.snippet, 1000) ?? str(result.description, 1000) ?? "",
            date: readDate(result.published_date) ?? readDate(result.published_at),
        };
        hits.push({ ...hit, page_date: pageDate(hit) });
    }
    return hits;
}

/** Where a page is, for its words: "techcrunch.com/2026/acme-raises" reads "techcrunch com 2026 acme raises". */
function addressWords(url: string): string {
    try {
        const parsed = new URL(url);
        let path = parsed.pathname;
        try {
            path = decodeURIComponent(path);
        } catch {
            // Kept as it is.
        }
        return `${parsed.hostname} ${path}`;
    } catch {
        return url;
    }
}

/** True when a result names the account: its name as whole words, or its website. */
export function namesAccount(account: SignalAccount, hit: SearchHit): boolean {
    const text = ` ${words(`${hit.title ?? ""} ${hit.snippet} ${addressWords(hit.url)}`)} `;
    const name = account.name ? nameWords(account.name) : null;
    if (name && text.includes(` ${name} `)) return true;
    if (account.domain) {
        const raw = `${hit.title ?? ""} ${hit.snippet} ${hit.url}`.toLowerCase();
        if (raw.includes(account.domain)) return true;
        const host = hostOf(hit.url);
        if (host && (host === account.domain || host.endsWith(`.${account.domain}`))) return true;
    }
    return false;
}

/** Words a company name carries that say nothing of which company it is: "Bludorn Hospitality Group" is "bludorn". */
const GENERIC_NAME_WORDS = new Set([
    "the", "group", "groups", "hospitality", "restaurant", "restaurants", "brand", "brands", "holding", "holdings", "management",
    "company", "companies", "co", "inc", "llc", "ltd", "concepts", "partners", "ventures", "collective", "enterprises", "international",
]);

/** The part of a company's name that says which company it is; the whole name when nothing distinctive is left. */
export function coreName(name: string): string | null {
    const all = nameWords(name);
    if (!all) return null;
    const core = all
        .split(" ")
        .filter((word) => !GENERIC_NAME_WORDS.has(word))
        .join(" ");
    return core.length >= 4 ? core : all;
}

/**
 * True when a result's own heading (its title or its address) names the account, by its distinctive name or
 * its website. A passage that only lists the name is not news about it: in round 3 a job board's "management
 * jobs in Denton", another company's LinkedIn page and a rapper's bio each passed because a snippet named the
 * account somewhere.
 */
export function namedInHeading(account: SignalAccount, hit: Pick<SearchHit, "title" | "url">): boolean {
    const heading = ` ${words(`${hit.title ?? ""} ${addressWords(hit.url)}`)} `;
    const name = account.name ? coreName(account.name) : null;
    if (name && heading.includes(` ${name} `)) return true;
    if (account.domain) {
        const host = hostOf(hit.url);
        if (host && (host === account.domain || host.endsWith(`.${account.domain}`))) return true;
        if ((hit.title ?? "").toLowerCase().includes(account.domain)) return true;
    }
    return false;
}

const US_STATES: Record<string, string> = {
    alabama: "AL", alaska: "AK", arizona: "AZ", arkansas: "AR", california: "CA", colorado: "CO", connecticut: "CT", delaware: "DE",
    florida: "FL", georgia: "GA", hawaii: "HI", idaho: "ID", illinois: "IL", indiana: "IN", iowa: "IA", kansas: "KS", kentucky: "KY",
    louisiana: "LA", maine: "ME", maryland: "MD", massachusetts: "MA", michigan: "MI", minnesota: "MN", mississippi: "MS", missouri: "MO",
    montana: "MT", nebraska: "NE", nevada: "NV", "new hampshire": "NH", "new jersey": "NJ", "new mexico": "NM", "new york": "NY",
    "north carolina": "NC", "north dakota": "ND", ohio: "OH", oklahoma: "OK", oregon: "OR", pennsylvania: "PA", "rhode island": "RI",
    "south carolina": "SC", "south dakota": "SD", tennessee: "TN", texas: "TX", utah: "UT", vermont: "VT", virginia: "VA", washington: "WA",
    "west virginia": "WV", wisconsin: "WI", wyoming: "WY",
};
/**
 * The biggest cities of the states asked for most, so "Houston-based" says Texas. A story rarely names the state
 * of a city everyone knows (round 5: "a chain from Houston-based Adair Concepts").
 */
const STATE_CITIES: Record<string, string[]> = {
    // Suburbs whose names are not also common words or first names ("Tyler", "Allen" and "Spring" are left out).
    texas: [
        "houston", "dallas", "austin", "san antonio", "fort worth", "el paso", "arlington", "plano", "irving", "frisco", "mckinney", "round rock",
        "corpus christi", "lubbock", "waco", "the woodlands", "sugar land", "katy", "cedar park", "pflugerville", "leander", "new braunfels",
        "san marcos", "denton", "lewisville", "southlake", "flower mound", "pearland", "league city", "conroe", "college station", "amarillo",
        "laredo", "mcallen", "brownsville", "killeen", "beaumont", "galveston", "bee cave", "lakeway", "little elm", "rockwall", "wylie", "boerne",
        "deep ellum",
    ],
    california: ["los angeles", "san francisco", "san diego", "san jose", "sacramento", "oakland", "fresno", "long beach", "irvine", "santa monica", "pasadena"],
    "new york": ["new york city", "nyc", "brooklyn", "manhattan", "queens", "buffalo", "rochester", "albany"],
    florida: ["miami", "orlando", "tampa", "jacksonville", "fort lauderdale", "st petersburg", "tallahassee"],
    illinois: ["chicago", "naperville", "evanston"],
    georgia: ["atlanta", "savannah"],
    washington: ["seattle", "tacoma", "spokane", "bellevue"],
    massachusetts: ["boston", "cambridge", "worcester"],
    colorado: ["denver", "boulder", "colorado springs"],
    arizona: ["phoenix", "scottsdale", "tucson", "tempe", "mesa"],
    "north carolina": ["charlotte", "raleigh", "durham"],
    pennsylvania: ["philadelphia", "pittsburgh"],
    tennessee: ["nashville", "memphis", "knoxville", "chattanooga"],
    ohio: ["columbus", "cleveland", "cincinnati"],
    michigan: ["detroit", "grand rapids", "ann arbor"],
};

/** Places too wide to say which company a story is about. */
const WIDE_PLACES = new Set(["us", "usa", "u s", "u s a", "united states", "united states of america", "america", "north america", "worldwide", "global", "remote"]);

/**
 * True when a result says the account's place: a part of it ("Austin, Texas" is Austin or Texas) in the title,
 * passage or address, or a state's two letters after a comma ("Houston, TX") or in the address ("houston-tx").
 */
export function namesPlace(place: string | null | undefined, hit: Pick<SearchHit, "title" | "snippet" | "url">): boolean {
    if (!place) return false;
    const raw = `${hit.title ?? ""} ${hit.snippet ?? ""}`;
    const text = ` ${words(`${raw} ${addressWords(hit.url)}`)} `;
    const address = ` ${words(addressWords(hit.url))} `;
    return place
        .split(/[,;/]|\s+-\s+/)
        .map((part) => words(part))
        .filter((part) => part.length >= 3 && !WIDE_PLACES.has(part))
        .some((part) => {
            if (text.includes(` ${part} `)) return true;
            if ((STATE_CITIES[part] ?? []).some((city) => text.includes(` ${city} `))) return true;
            const state = US_STATES[part];
            return Boolean(state && (new RegExp(`,\\s*${state}\\b`).test(raw) || address.includes(` ${state.toLowerCase()} `)));
        });
}

/**
 * True when a result is about this account. Its heading names it (namedInHeading); and when that name is only the
 * shortened one ("Berg Hospitality Group" is "berg"), the result also says the full name, the website or the
 * account's place. Round 4: "The Berg", a concession stand in St. Louis, passed as Texas's Berg Hospitality Group.
 */
export function aboutAccount(account: SignalAccount, hit: SearchHit): boolean {
    if (!namedInHeading(account, hit)) return false;
    const full = account.name ? nameWords(account.name) : null;
    const core = account.name ? coreName(account.name) : null;
    if (!full || !core || core === full) return true;
    const text = ` ${words(`${hit.title ?? ""} ${hit.snippet} ${addressWords(hit.url)}`)} `;
    // The full name, or it without its last generic word ("berg hospitality" for "berg hospitality group").
    const named = [full, full.split(" ").slice(0, -1).join(" ")].filter((name) => name.split(" ").length >= 2 && name !== core);
    if (named.some((name) => text.includes(` ${name} `))) return true;
    if (account.domain && `${hit.title ?? ""} ${hit.snippet} ${hit.url}`.toLowerCase().includes(account.domain)) return true;
    return namesPlace(account.place, hit);
}

/**
 * True when a result is about the account by a name it trades under: the brand in the heading, and the passage
 * naming the account itself, its website or its place ("Los Tios … a chain from Houston-based Adair Concepts").
 */
export function aboutBrand(account: SignalAccount, brand: string, hit: SearchHit): boolean {
    if (!namedInHeading({ account: brand, name: brand, domain: null }, hit)) return false;
    const full = account.name ? nameWords(account.name) : null;
    const text = ` ${words(`${hit.title ?? ""} ${hit.snippet} ${addressWords(hit.url)}`)} `;
    if (full && full.includes(" ") && text.includes(` ${full} `)) return true;
    if (account.domain && `${hit.title ?? ""} ${hit.snippet} ${hit.url}`.toLowerCase().includes(account.domain)) return true;
    return namesPlace(account.place, hit);
}

/**
 * An opening whose heading names the place, not the group ("Los Tios opens on Broadway"), with the group's full
 * name in its passage. Only a full name of two words or more counts, never the shortened one.
 */
export function openingByFullName(account: SignalAccount, hit: SearchHit): boolean {
    const full = account.name ? nameWords(account.name) : null;
    if (!full || !full.includes(" ")) return false;
    const heading = words(`${hit.title ?? ""} ${addressWords(hit.url)}`);
    if (!OPENING.test(heading) || JOB_AD.test(heading)) return false;
    return ` ${words(hit.snippet)} `.includes(` ${full} `);
}

/**
 * Pages about a company rather than news of it: share prices, quotes, revenue
 * and funding-history profiles. Their dates change every day while the round
 * they mention is old, so they never count as a fresh signal.
 */
const PROFILE_PAGE = /\b(?:stocks?|share price|quotes?|valuation history|funding history|funding rounds|revenue|net worth|competitors|alternatives|employees|org chart)\b/;
/** A round is news only with something happening to it: raised, closed, secured, announced. */
const FUNDING_EVENT = /\b(?:rais(?:es|ed|ing)|secures?|secured|closes?|closed|lands?|landed|announces?|announced|completes?|completed|leads?|led)\b/;
const FUNDING_OBJECT = /\b(?:round|series [a-f]|seed|funding|investment|million|billion|\d+(?: \d+)? ?(?:k|m|mn|b|bn))\b/;
/**
 * A filing with the SEC that says a private company sold shares or notes (Form D, Regulation D, an
 * exempt offering). Small private companies, restaurant groups among them, rarely get funding news,
 * but they file this: "filed a Form D ... reporting $330,000 sold to 7 investors".
 */
const FILING = /\b(?:form d|reg d|regulation d|exempt offering|rule 506(?: b| c)?)\b/;
const FILING_EVENT = /\b(?:filed|files|filing|sold|raised|raises|reported|reporting)\b/;
/** Money said in a page's own title or address: an amount, an investment, a round, investors or a filing. */
const MONEY_WORDS = /\b(?:rais(?:e|es|ed|ing)|investors?|investments|financing|valuation)\b/;
const moneyInHeading = (hit: Pick<SearchHit, "title" | "url">): boolean => {
    const heading = words(`${hit.title ?? ""} ${addressWords(hit.url)}`);
    return FUNDING_OBJECT.test(heading) || MONEY_WORDS.test(heading) || FILING.test(heading);
};
/** A new leader is news only with a leader's role in it: "appoints Jane Doe as CTO", not "named to a list". */
const LEADER_ROLE = /\b(?:ceo|cto|cfo|coo|cmo|cro|ciso|cpo|chief|president|vp|vice president|head of|director|officer|chair(?:man|woman|person)?|general manager|managing director|board)\b/;
/** Words that say an appointment on their own; "names", "welcomes" or "has joined" need a leader's role too. */
const STRONG_APPOINTMENT = /\b(?:appoint(?:s|ed|ment)|promoted)\b/;
/** Being named to a list or a ranking is an award, not a new leader. */
const NAMED_TO_LIST = /\bnamed (?:to|in|on|among|one of|a leader in|as one of)\b/;
/** A place opening: an opening word and a kind of place. Such a story is not a new leader unless it says an appointment. */
const OPENING_WORDS = /\b(?:open(?:s|ed|ing)|grand opening|expan(?:ds|ded|ding|sion)|new locations?|debut(?:s|ed|ing)?)\b/;
const OPENING = { test: (text: string): boolean => OPENING_WORDS.test(text) || ANNOUNCED_OPENING.some((word) => word.test(text)) };
const PLACE = /\b(?:locations?|restaurants?|stores?|shops?|offices?|outposts?|sites?|branch(?:es)?|clinics?|studios?|venues?|cafes?|bars?|hotels?|kitchens?|concepts?|dining|eater(?:y|ies)|outlets?|leases?)\b/;

/** A job ad or a careers page ("Opening Line Cook", "Sous Chef ... / Jobstore"): never a new location. */
const JOB_AD = /\b(?:jobs?|careers?|vacanc(?:y|ies)|now hiring|hiring for|apply now|salary|per hour|an hour|full time|part time)\b/;

/** Not a posting: a school career day, a jobs fair, a job board's list of jobs in a city. */
const NOT_A_POSTING = /\b(?:career (?:day|fair|expo|week)|job fair|jobs fair|jobs in [a-z]+|explorer|salary|salaries|with salary)\b/;
/** An appointment said in a heading: a leader named, hired, promoted or joining. */
const APPOINTMENT_HEADING = /\b(?:appoint(?:s|ed|ment)?|names|named|hires|hired|promot(?:es|ed|ion)|joins|joined|welcomes|taps|tapped|new (?:ceo|cto|cfo|coo|cmo|cro|president|vp|vice president|head|chief|director|general manager))\b/;
/** A new team at the top, said in the heading: "names new CEO and executive team", "with leadership team". */
const LEADERSHIP_TEAM = /\b(?:new |executive |leadership |management )team\b/;

/** The kinds a result reads like, in the order of SIGNAL_KINDS. */
export function signalKinds(hit: Pick<SearchHit, "title" | "snippet" | "url">): SignalKind[] {
    const text = words(`${hit.title ?? ""} ${hit.snippet} ${addressWords(hit.url)}`);
    const heading = words(`${hit.title ?? ""} ${addressWords(hit.url)}`);
    return SIGNAL_KINDS.filter((kind) => {
        if (!SIGNAL_RULES[kind].words.some((word) => word.test(text))) return false;
        // Hiring: said in its heading (a posting, a careers page); never a career day or a job board's city list.
        if (kind === "hiring") return SIGNAL_RULES.hiring.words.some((word) => word.test(heading)) && !NOT_A_POSTING.test(heading);
        if (PROFILE_PAGE.test(heading)) return false;
        // A new location: the opening said in its heading (a passage that mentions openings is not one), never a job ad.
        if (kind === "expansion") return OPENING.test(heading) && PLACE.test(text) && !JOB_AD.test(heading);
        if (kind === "leadership") {
            if (NAMED_TO_LIST.test(heading)) return false;
            // An opening story that mentions a director or a chef is not a new leader.
            if (OPENING.test(heading) && PLACE.test(heading)) return STRONG_APPOINTMENT.test(text);
            // An appointment in the heading and a leader's role: an interview with the sitting CEO is not a new leader.
            return STRONG_APPOINTMENT.test(heading) || LEADERSHIP_TEAM.test(heading) || (APPOINTMENT_HEADING.test(heading) && LEADER_ROLE.test(text));
        }
        return kind !== "funding" || (FUNDING_EVENT.test(text) && FUNDING_OBJECT.test(text)) || (FILING.test(text) && FILING_EVENT.test(text));
    });
}

/**
 * The search for an account's funding filings: one Desearch web search (`/web`), because the
 * Desearch index rarely has the pages that list a small company's Form D, and the web does.
 */
export function filingQuery(account: SignalAccount): string | null {
    const who = account.name ? account.name.replace(/"/g, "") : null;
    return who ? `"${who}" "Form D"` : null;
}

/** The results of one `/web` search, as search hits (they carry no date of their own). */
export function readWebHits(body: unknown): SearchHit[] {
    const rows = rec(body).data ?? rec(body).organic ?? rec(body).results;
    const hits: SearchHit[] = [];
    for (const entry of Array.isArray(rows) ? rows : []) {
        const result = rec(entry);
        const url = str(result.link, 2000) ?? str(result.url, 2000);
        if (!url || !/^https?:\/\//i.test(url)) continue;
        const hit = { title: str(result.title, 300), url, snippet: str(result.snippet, 1000) ?? str(result.description, 1000) ?? "", date: null };
        hits.push({ ...hit, page_date: pageDate(hit) });
    }
    return hits;
}

/** The search for one account and kind. */
export function signalQuery(account: SignalAccount, kind: SignalKind, since: string): Record<string, unknown> {
    // The name only: a website or quotes around several words make the search miss most news pages.
    const who = account.name ? account.name.replace(/"/g, "") : "";
    return {
        query: [who, SIGNAL_RULES[kind].query].filter(Boolean).join(" "),
        start_date: since,
        count: 10,
    };
}

/** The day `days` days before `now`, as YYYY-MM-DD. */
export function sinceDate(days: number, now = Date.now()): string {
    return new Date(now - days * 86_400_000).toISOString().slice(0, 10);
}

/** One address per page: no #part, no trailing "/", host in lower case. */
function pageKey(url: string): string {
    try {
        const parsed = new URL(url);
        return `${parsed.hostname.toLowerCase().replace(/^www\./, "")}${parsed.pathname.replace(/\/+$/, "")}${parsed.search}`;
    } catch {
        return url;
    }
}

/** Newest first; a signal with no date after every dated one. A page date and a seen date compare as days. */
function newestFirst(a: Signal, b: Signal): number {
    if (a.date && b.date) return b.date.localeCompare(a.date);
    return a.date ? -1 : b.date ? 1 : 0;
}

/** Runs `run` over every item, at most `limit` at a time. */
async function eachLimited<T>(items: T[], limit: number, run: (item: T) => Promise<void>): Promise<void> {
    let next = 0;
    await Promise.all(
        Array.from({ length: Math.min(limit, items.length) }, async () => {
            while (next < items.length) {
                const item = items[next++];
                await run(item);
            }
        })
    );
}

/**
 * Search every account for every kind and keep what reads like a signal:
 * results that name the account, read like one of the kinds asked for, and
 * are not older than `since` by the page's own date, else by the day the
 * search saw it (a result with neither is kept, with no date).
 */
export async function findSignals(
    search: WebSearch,
    accounts: SignalAccount[],
    kinds: readonly SignalKind[],
    since: string,
    serp: WebSerp | null = null
): Promise<SignalsFound> {
    const jobs: { index: number; account: SignalAccount; kind: SignalKind; filing: boolean; brand?: string }[] = [
        ...accounts.flatMap((account, index) => kinds.map((kind) => ({ index, account, kind, filing: false }))),
        // An opening is often news of a brand, not of the group: "Los Tios opens", not "Adair Concepts opens" (round 5).
        ...(kinds.includes("expansion")
            ? accounts.flatMap((account, index) => (account.brands ?? []).map((brand) => ({ index, account, kind: "expansion" as SignalKind, filing: false, brand })))
            : []),
        // A funding filing check per account: the web finds a small company's Form D that the index misses.
        ...(serp && kinds.includes("funding")
            ? accounts.flatMap((account, index) => (filingQuery(account) ? [{ index, account, kind: "funding" as SignalKind, filing: true }] : []))
            : []),
    ];
    const found: Map<string, Signal & { searched: SignalKind; filed: boolean; in_place: boolean }>[] = accounts.map(() => new Map());
    const filed = new Set<number>();
    let failed = 0;
    let lowBalance = false;
    let cost: number | null = null;
    await eachLimited(jobs, 4, async ({ index, account, kind, filing, brand }) => {
        let body: unknown;
        try {
            body = filing && serp ? await serp(filingQuery(account) as string) : await search(signalQuery(brand ? { ...account, name: brand } : account, kind, since));
        } catch (error) {
            failed += 1;
            if (error instanceof Error && /^HTTP 402\b/.test(error.message)) lowBalance = true;
            return;
        }
        const reported = rec(body).cost_usd;
        if (typeof reported === "number" && Number.isFinite(reported) && reported >= 0) {
            cost = Math.round(((cost ?? 0) + reported) * 1e6) / 1e6;
        }
        for (const hit of filing ? readWebHits(body) : readHits(body)) {
            // Many sites list the same filing: one per account, and only with the filing's own date.
            if (filing && (filed.has(index) || !hit.page_date)) continue;
            const date = hit.page_date ?? hit.date;
            if (date && date < since) continue;
            // About this company: named in the page's own title or address, not only somewhere in a passage; or, for an
            // opening, by a brand it trades under or by its full name in the passage.
            const about = brand
                ? aboutBrand(account, brand, hit)
                : aboutAccount(account, hit) || (kind === "expansion" && openingByFullName(account, hit));
            if (!about) continue;
            const reads = signalKinds(hit).filter((each) => kinds.includes(each));
            if (reads.length === 0) continue;
            // What the page's own title says it is wins over the search that found it (round 5: "OHG Brands Names New
            // CEO and Executive Team" was filed as "Raised money" by the funding search). A title that says a kind not
            // asked for is not this kind's news; a title that says no kind leaves it to the search and the passage.
            const titled = signalKinds({ title: hit.title, snippet: "", url: hit.url });
            const titledAsked = titled.filter((each) => reads.includes(each));
            if (titled.length && !titledAsked.length) continue;
            // Money in a passage is often what a building cost, not a round ("Hard Hat Tour of the NEW Terry Black's
            // BBQ ... Announced" was filed as "Raised money" in round 5): a story is funding only when its own title or
            // address says money ("Captures $325 Million Investment"). A filing check's page is a filing whatever its title.
            const pick = (titledAsked.length ? titledAsked : reads).filter((each) => each !== "funding" || filing || titled.includes("funding") || moneyInHeading(hit));
            if (pick.length === 0) continue;
            const as = pick.includes(kind) ? kind : pick[0];
            const key = pageKey(hit.url);
            const before = found[index].get(key);
            // The same page from two searches is one signal: the kind its own search asked for wins.
            if (before && (before.searched === before.kind || as !== kind)) continue;
            if (filing) {
                if (as !== "funding") continue;
                filed.add(index);
            }
            found[index].set(key, {
                kind: as,
                searched: kind,
                filed: as === "funding" && FILING.test(words(`${hit.title ?? ""} ${hit.snippet}`)),
                in_place: namesPlace(account.place, hit),
                title: hit.title ?? hit.snippet.slice(0, 200),
                url: hit.url,
                source: hostOf(hit.url) ?? hit.url,
                date,
                date_from: hit.page_date ? "page" : hit.date ? "seen" : null,
            });
        }
    });
    const result = accounts.map((account, index) => {
        // One story on several sites (a press release and its copies) is one signal: the first eight words of its title.
        // One filing listed by several sites is one signal too: a Form D a day (round 5 showed the same one twice).
        const stories = new Set<string>();
        const kept = [...found[index].values()]
            .sort(newestFirst)
            .filter((signal) => {
                const story = signal.filed ? `form d ${signal.date ?? ""}` : words(signal.title).split(" ").filter(Boolean).slice(0, 8).join(" ");
                if (stories.has(story)) return false;
                stories.add(story);
                return true;
            })
            .slice(0, SIGNALS_PER_ACCOUNT);
        // None of its news says the place asked for: the person checks it is there before writing (a Los Angeles group
        // passed as a Texas one in round 5). Not dropped: news of a group there rarely names the state.
        const placeNotShown = account.place && kept.length > 0 && !kept.some((signal) => signal.in_place) ? account.place : null;
        return {
            ...account,
            signals: kept.map(({ searched: _searched, filed: _filed, in_place: _inPlace, ...signal }) => signal),
            ...(placeNotShown ? { place_not_shown: placeNotShown } : {}),
        };
    });
    const counts = Object.fromEntries(
        kinds.map((kind) => [kind, result.filter((account) => account.signals.some((signal) => signal.kind === kind)).length])
    ) as Record<SignalKind, number>;
    const filingChecks = jobs.filter((job) => job.filing).length;
    return { accounts: result, counts, searches: jobs.length - filingChecks, filing_checks: filingChecks, failed, low_balance: lowBalance, cost_usd: cost };
}
