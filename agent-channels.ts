/**
 * Which channel a campaign writes on, and how the person connects their own
 * account for it. agent-channel-check (agents-tools.ts) answers with these, so
 * every assistant offers the same choices and says the same short steps.
 *
 * The steps say only what the person sees: the Desearch page a link opens (the
 * console's connect page, its WhatsApp page or its Instagram page), then the
 * channel's own sign-in. Nothing here names a service behind Desearch.
 */

export const OUTREACH_CHANNELS = ["linkedin", "email", "x", "telegram", "whatsapp", "instagram"] as const;
export type OutreachChannel = (typeof OUTREACH_CHANNELS)[number];

/** The channels the service always takes campaigns on; WhatsApp and Instagram only where it turns them on. */
export const CORE_CHANNELS: readonly OutreachChannel[] = ["linkedin", "email", "x", "telegram"];

export const CHANNEL_INFO: Record<OutreachChannel, { label: string; reaches: string; what: string }> = {
    linkedin: { label: "LinkedIn", reaches: "people with a LinkedIn profile", what: "a LinkedIn profile" },
    email: { label: "Email", reaches: "people with an email address", what: "an email address" },
    x: { label: "X", reaches: "people with an X profile, by direct message", what: "an X profile" },
    telegram: { label: "Telegram", reaches: "people saved with their Telegram username", what: "a Telegram username" },
    whatsapp: { label: "WhatsApp", reaches: "people whose phone number is on file in Desearch", what: "a phone number on file" },
    instagram: { label: "Instagram", reaches: "people saved with their Instagram username", what: "an Instagram username" },
};

/** "38 of 40 on the list have an email address". */
export function reachLine(channel: OutreachChannel, people: number, total: number): string {
    return `${people} of ${total} on the list ${people === 1 ? "has" : "have"} ${CHANNEL_INFO[channel].what}`;
}

type Rec = Record<string, unknown>;
const rec = (value: unknown): Rec => (value && typeof value === "object" && !Array.isArray(value) ? (value as Rec) : {});
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
/** One line of text, capped, with nothing that would break a markdown line or table: null when empty. */
function line(value: unknown, max: number): string | null {
    if (typeof value !== "string") return null;
    const flat = value.replace(/[|*`[\]<>]/g, " ").replace(/\s+/g, " ").trim();
    return flat ? flat.slice(0, max) : null;
}
const count = (value: unknown): number => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0);

/** A LinkedIn member id: never shown as a name. */
const LINKEDIN_MEMBER_ID = /(?:\blinkedin-)?\bACo[A-Za-z0-9_-]{12,}\b|\burn:li:[^\s,]+|\bmember:[^\s,]+/i;

/** Where an account stands, from the service's own status, in the person's words. */
const ACCOUNT_PROBLEMS: Record<string, string> = {
    reconnect_required: "needs to be connected again",
    inactive: "is turned off and needs to be connected again",
    unverified: "is not confirmed yet and needs to be connected again",
    paused: "is paused for now and sends again by itself later",
};

export interface ChannelAccount {
    account_id: string | null;
    name: string;
    status: string | null;
    can_send: boolean;
    /** Why it cannot send, in plain words; null when it can. */
    problem: string | null;
}

/** One connected account as the person would recognise it: "Maya Keller (maya-keller)", "maya@billo.de". */
export function describeAccount(value: unknown): ChannelAccount {
    const account = rec(value);
    const channel = typeof account.channel === "string" ? account.channel : "";
    const display = line(account.display_name, 120);
    let handle = line(account.handle, 200);
    if (handle && LINKEDIN_MEMBER_ID.test(handle)) handle = null;
    if (handle && ["x", "telegram", "instagram"].includes(channel) && !handle.startsWith("@")) handle = `@${handle}`;
    const name = display && handle && display.toLowerCase() !== handle.replace(/^@/, "").toLowerCase() ? `${display} (${handle})` : (display ?? handle ?? "your account");
    const status = typeof account.status === "string" && /^[a-z_]{1,40}$/.test(account.status) ? account.status : null;
    const canSend = account.can_send === true;
    return {
        account_id: typeof account.id === "string" && account.id ? account.id.slice(0, 100) : null,
        name,
        status,
        can_send: canSend,
        problem: canSend ? null : (ACCOUNT_PROBLEMS[status ?? ""] ?? "cannot send right now and needs to be connected again"),
    };
}

/** How many people on a list each channel can reach, from the service's contact facets for that list. */
export interface ListReach {
    total: number;
    by_channel: Partial<Record<OutreachChannel, number>>;
}

export function readReach(value: unknown): ListReach | null {
    const facets = rec(value);
    if (typeof facets.total !== "number") return null;
    const sources = new Map(
        arr(facets.sources)
            .map(rec)
            .map((entry) => [typeof entry.value === "string" ? entry.value.trim().toLowerCase() : "", count(entry.count)] as const)
    );
    return {
        total: count(facets.total),
        by_channel: {
            email: count(rec(facets.has_email).yes),
            linkedin: count(rec(facets.has_linkedin).yes),
            x: count(rec(facets.has_x).yes),
            telegram: sources.get("telegram") ?? 0,
            instagram: sources.get("instagram") ?? 0,
            // A phone number is not one of the facets: WhatsApp's reach is not counted.
        },
    };
}

/**
 * The channel to suggest: the one that reaches most people on the list (a
 * connected one first on a tie), or with no list, the one already connected.
 * WhatsApp's reach is counted from phone numbers, which are often landlines, so
 * an unconnected WhatsApp never comes before a connected channel that reaches someone.
 */
export function recommend(
    offered: readonly OutreachChannel[],
    reach: ListReach | null,
    connected: ReadonlySet<OutreachChannel>
): { channel: OutreachChannel; because: string } | null {
    if (reach && reach.total > 0) {
        const anyConnectedReach = offered.some((channel) => connected.has(channel) && (reach.by_channel[channel] ?? 0) > 0);
        const phonesOnly = (channel: OutreachChannel) => Number(channel === "whatsapp" && !connected.has(channel) && anyConnectedReach);
        const reached = offered
            .map((channel, index) => ({ channel, index, people: reach.by_channel[channel] }))
            .filter((entry): entry is { channel: OutreachChannel; index: number; people: number } => typeof entry.people === "number" && entry.people > 0)
            .sort((a, b) => phonesOnly(a.channel) - phonesOnly(b.channel) || b.people - a.people || Number(connected.has(b.channel)) - Number(connected.has(a.channel)) || a.index - b.index);
        const best = reached[0];
        if (best) {
            return {
                channel: best.channel,
                because: `${reachLine(best.channel, best.people, reach.total)}${connected.has(best.channel) ? ", and your account is connected" : ""}`,
            };
        }
        return null;
    }
    const ready = offered.find((channel) => connected.has(channel));
    return ready ? { channel: ready, because: `your ${CHANNEL_INFO[ready].label} account is already connected` } : null;
}

/** The page a connect link opens: the console's connect page, or the console's WhatsApp or Instagram page (never the service's own page). */
export type ConnectPage = "console" | "whatsapp" | "instagram";

/** The button the console's connect page shows ("Connect email" for email). */
const CONSOLE_BUTTON: Record<OutreachChannel, string> = {
    linkedin: "Connect LinkedIn",
    email: "Connect email",
    x: "Connect X",
    telegram: "Show the code",
    whatsapp: "Show the code",
    instagram: "Sign in to Instagram",
};

/** LinkedIn and Telegram are signed in to on the Desearch page itself, never on another site. */
const SIGNS_IN_ON_PAGE = new Set<OutreachChannel>(["linkedin", "telegram"]);

/** The channel's own sign-in, the second step. */
function signInStep(channel: OutreachChannel, emailProvider?: string | null): string {
    switch (channel) {
        case "linkedin":
            return "Sign in to LinkedIn right there on that Desearch page, with your LinkedIn email and password; you never leave Desearch for it. If LinkedIn asks you to confirm it is you, approve the sign-in in the LinkedIn app on your phone, or type the code it sends you on the same page.";
        case "email":
            if (emailProvider === "gmail") return "Sign in with Google to the mailbox you want to send from (Gmail or Google Workspace), and allow access when Google asks.";
            if (emailProvider === "outlook") return "Sign in with Microsoft to the mailbox you want to send from (Outlook or Microsoft 365), and allow access when Microsoft asks.";
            return "Pick Google (Gmail, Google Workspace) or Microsoft (Outlook, Microsoft 365), sign in to the mailbox you want to send from, and allow access when it asks.";
        case "x":
            return "Sign in to X on the page that opens, and allow access to your account.";
        case "telegram":
            return "That Desearch page shows a QR code: on your phone, open Telegram, go to Settings, then Devices, then Link Desktop Device, and scan it. If your Telegram account has a two-step password, the page asks for it there.";
        case "whatsapp":
            return "On your phone, open WhatsApp, go to Settings (on Android, the three-dot menu), then Linked devices, then Link a device, and scan the code on the page.";
        case "instagram":
            return "Sign in with your Instagram username and password on that page. If Instagram sends you a code, type it there; if the Instagram app asks, confirm it was you.";
    }
}

/**
 * The three steps to connect an account, as the person reads them, with the
 * link in the first one. `page` is what the link opens.
 */
export function connectSteps(channel: OutreachChannel, url: string, page: ConnectPage, emailProvider?: string | null): string[] {
    const { label } = CHANNEL_INFO[channel];
    const link = `[Connect ${label === "Email" ? "your email" : label}](${url})`;
    const open =
        page === "whatsapp"
            ? `Open ${link} (sign in to Desearch first if it asks) and press **${CONSOLE_BUTTON.whatsapp}**.`
            : page === "instagram"
              ? `Open ${link} (sign in to Desearch first if it asks).`
              : channel === "linkedin"
                ? `Open ${link} (sign in to Desearch first if it asks). It is a Desearch page that shows the account it connects to.`
                : `Open ${link}. Desearch shows the account it connects to: press **${CONSOLE_BUTTON[channel]}** (sign in to Desearch first if it asks).`;
    const done =
        page === "whatsapp"
            ? 'When the page says "WhatsApp is connected", come back here and tell me.'
            : page === "instagram"
              ? 'When the page says "Instagram is connected", come back here and tell me.'
              : SIGNS_IN_ON_PAGE.has(channel)
                ? `When the page says "${label} is connected", come back here and tell me.`
                : 'When the page says "Your account is connected", come back here and tell me.';
    return [open, signInStep(channel, emailProvider), done];
}

/**
 * A note for the person beside the steps, when the channel has one. For email:
 * the steps connect a Google or Microsoft mailbox; a mailbox from any other
 * provider connects on the console form `ownMailboxUrl` (its own sending and
 * receiving servers), where the person types the password, never in a chat.
 */
export function connectNote(channel: OutreachChannel, ownMailboxUrl?: string | null, domainsOff = false): string | null {
    if (channel === "email") {
        const other = ownMailboxUrl
            ? `A mailbox from another provider (not Google or Microsoft) connects on [Your own mailbox](${ownMailboxUrl}) in Desearch: the person enters its sending (SMTP) and receiving (IMAP) server settings and its password there, never in this chat; connecting it is free.`
            : "A mailbox from another provider (not Google or Microsoft) connects in Desearch under Agents, Settings, Your own mailbox: the person enters its sending (SMTP) and receiving (IMAP) server settings and its password there, never in this chat; connecting it is free.";
        // Buying a domain in Desearch is not offered while it is off (D4).
        return `These steps connect a Google or Microsoft mailbox. ${other}${domainsOff ? "" : " Or offer a separate sending domain with mailboxes in Desearch (agent-domains-search)."}`;
    }
    return null;
}
