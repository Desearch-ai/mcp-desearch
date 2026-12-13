/**
 * What a person pays for with Desearch Agents, and why, in plain words.
 *
 * There is no subscription: every action that costs money is paid from the
 * person's Desearch balance, at the price shown before it starts, and starts
 * only after their yes. The numbers come from the agents service (readiness
 * `prices`), never from this file, so the text always says what the billing
 * code charges. Supplier names never appear here: X is a channel the person
 * sends on, so "X charges per message" is said; the others are "the mailbox
 * host", "the domain registrar", and so on.
 */

export interface Prices {
    message_usd: Record<string, number | null>;
    /** Each campaign message the AI writes for a person; null while messages written by AI are turned off. */
    ai_written_message_usd: number | null;
    /** Each answer Desearch writes as a suggested reply; null while suggested replies are turned off. */
    suggested_reply_usd: number | null;
    x_read_usd: number | null;
    /** A connected account's daily fee; null while connecting an account has no daily fee. */
    account_day_usd: number | null;
    /** A Gmail or Outlook mailbox's daily fee; null while connecting a mailbox is free (the service's default). */
    mailbox_day_usd: number | null;
    mailbox_month_usd: number | null;
    lead_prices_usd: Record<string, number>;
}

type Rec = Record<string, unknown>;

function rec(value: unknown): Rec {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Rec) : {};
}

function money(value: unknown): number | null {
    const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
    return Number.isFinite(n) && n >= 0 && n < 100_000 ? n : null;
}

const MESSAGE_CHANNELS = ["x", "email", "linkedin", "telegram", "whatsapp", "instagram"] as const;
/** The channels that may have no charge per message, in the order they are named. */
const FREE_CHANNELS = ["email", "linkedin", "telegram", "whatsapp", "instagram"] as const;
const CHANNEL_WORDS: Record<string, string> = { email: "Email", linkedin: "LinkedIn", telegram: "Telegram", whatsapp: "WhatsApp", instagram: "Instagram" };

function channelNames(channels: readonly string[]): string {
    return channels.map((channel) => CHANNEL_WORDS[channel] ?? channel).join(", ");
}

const LEAD_SOURCES = ["linkedin", "x", "youtube", "tiktok", "company"] as const;

/** The service's price list, field by field; null when it sent none. */
export function readPrices(value: unknown): Prices | null {
    const raw = rec(value);
    if (Object.keys(raw).length === 0) return null;
    const messages = rec(raw.message_usd);
    const leads = rec(raw.lead_prices_usd);
    const message_usd: Record<string, number | null> = {};
    for (const channel of MESSAGE_CHANNELS) message_usd[channel] = money(messages[channel]);
    const lead_prices_usd: Record<string, number> = {};
    for (const source of LEAD_SOURCES) {
        const price = money(leads[source]);
        if (price !== null) lead_prices_usd[source] = price;
    }
    return {
        message_usd,
        ai_written_message_usd: money(raw.ai_written_message_usd),
        suggested_reply_usd: money(raw.suggested_reply_usd),
        x_read_usd: money(raw.x_read_usd),
        account_day_usd: money(raw.account_day_usd),
        mailbox_day_usd: money(raw.mailbox_day_usd),
        mailbox_month_usd: money(raw.mailbox_month_usd),
        lead_prices_usd,
    };
}

/**
 * What the service has turned off for now. A feature is off while its price in
 * `prices` is null, so it comes back by itself once the service sends a price
 * again. Unknown prices (null) turn nothing off.
 */
export function aiWritingOff(prices: Prices | null): boolean {
    return prices !== null && prices.ai_written_message_usd === null;
}

export function suggestedRepliesOff(prices: Prices | null): boolean {
    return prices !== null && prices.suggested_reply_usd === null;
}

/** The service's own words when messages written by AI are off (launch blocker and refusal `ai_writing_off`). */
export const AI_WRITING_OFF =
    "Messages written by AI are turned off for now. Write the text of every message, with no {{opener}} for people found later, then start again.";

/** The service's own words when suggested replies are off (refusal `not_available` on a reply mode or a suggestion). */
export const SUGGESTED_REPLIES_OFF = "Suggested replies are turned off for now. Read the answers in the inbox and reply yourself.";

/**
 * Buying a domain or mailboxes in Desearch is off: the service's /domains routes answer not_available
 * (off at launch, D4 12-05). It is not in `prices`, so the state reads it from those routes.
 */
export const DOMAINS_OFF =
    "Buying a domain or mailboxes in Desearch: turned off for now. Never offer it (no agent-domains-search, agent-domain-buy or agent-domain-mailboxes-add); if the person asks, say plainly that buying a domain in Desearch isn't available yet, and offer to send from an email account they connect (agent-channel-check with channel email).";

/** What is turned off for now, one line each for the assistant; empty when nothing is (or the prices are not known). */
export function offForNow(prices: Prices | null, options: { domainsOff?: boolean } = {}): string[] {
    return [
        ...(aiWritingOff(prices)
            ? [
                  "Messages written by AI: turned off for now. Every message's text is written with the person; a campaign that also writes to the people a lead agent finds later cannot start them with {{opener}}. Never offer AI-written messages.",
              ]
            : []),
        ...(suggestedRepliesOff(prices)
            ? [
                  "Suggested replies and automatic answers: turned off for now. Never offer them (no agent-reply-suggest, no suggest or auto_reply mode); the person reads the answers in the Inbox, and you write each reply with them.",
              ]
            : []),
        ...(options.domainsOff ? [DOMAINS_OFF] : []),
    ];
}

/** "$0.02", "$1.50", "$7.00"; a third decimal only when the price has one. */
export function usdText(value: number): string {
    return Number.isInteger(Math.round(value * 1000) / 10) ? `$${value.toFixed(2)}` : `$${value.toFixed(3)}`;
}

const SOURCE_WORDS: Record<string, string> = {
    linkedin: "LinkedIn",
    x: "X",
    youtube: "YouTube",
    tiktok: "TikTok",
    company: "a company (with its leader)",
};

/** Whether a connected Gmail or Outlook mailbox has a daily fee (none by default). */
export function mailboxHasDayFee(prices: Prices | null): boolean {
    return Boolean(prices && prices.mailbox_day_usd !== null && prices.mailbox_day_usd > 0);
}

/** Whether a connected LinkedIn, X, Telegram, WhatsApp or Instagram account has a daily fee (none while it is off). */
export function accountHasDayFee(prices: Prices | null): boolean {
    return Boolean(prices && prices.account_day_usd !== null && prices.account_day_usd > 0);
}

/** What connecting a mailbox costs, in one sentence; null when the prices are not known. */
export function mailboxFeeLine(prices: Prices | null): string | null {
    if (!prices) return null;
    if (mailboxHasDayFee(prices)) {
        return `A connected mailbox costs ${usdText(prices.mailbox_day_usd as number)} a day while it stays connected, from the Desearch balance. Disconnecting stops it after that day.`;
    }
    const email = prices.message_usd.email;
    return email !== null && email > 0
        ? `Connecting a mailbox is free; each email a campaign sends costs ${usdText(email)}, and replies are free.`
        : "Connecting a mailbox is free.";
}

/**
 * What connecting costs in one sentence, for the moment before an account is
 * connected: the account day fee, or for a mailbox (channel "email") its own
 * line. Null when the price is not known.
 */
export function accountFeeLine(prices: Prices | null, channel?: string): string | null {
    if (channel === "email") return mailboxFeeLine(prices);
    if (!prices || !accountHasDayFee(prices)) return null;
    return `A connected account costs ${usdText(prices.account_day_usd as number)} a day while it stays connected, from the Desearch balance: it keeps the account signed in and its messages in sync. Disconnecting stops it after that day.`;
}

/** The day fee in dollars for this channel: a mailbox's own (null while free), else the account's. */
export function dayFeeUsd(prices: Prices | null, channel?: string): number | null {
    if (!prices) return null;
    return channel === "email" ? prices.mailbox_day_usd : prices.account_day_usd;
}

/** What reading an X inbox costs, for the moment before X is connected. */
export function xReadLine(prices: Prices | null): string | null {
    if (!prices || prices.x_read_usd === null || prices.x_read_usd <= 0) return null;
    return `X also charges ${usdText(prices.x_read_usd)} for each message or profile Desearch reads to show replies in the Inbox (each one once a day; nothing when there is nothing new). The first read covers the last week.`;
}

/**
 * The plain-words list: what costs money and why, from the service's prices.
 * Lines whose price is unknown are left out rather than guessed.
 */
export function whatYouPay(prices: Prices | null, options: { domainsOff?: boolean } = {}): string[] {
    const lines = [
        "No subscription. Each thing below is paid from your Desearch balance when it happens, at the price shown before it starts, and only after your yes. Nothing costs more than the price you saw.",
    ];
    if (!prices) return lines;
    const leads = LEAD_SOURCES.filter((source) => prices.lead_prices_usd[source] !== undefined).map(
        (source) => `${SOURCE_WORDS[source]} ${usdText(prices.lead_prices_usd[source])}`
    );
    if (leads.length > 0) {
        lines.push(
            `Finding people: a lead agent charges for each person it finds (${leads.join(", ")}), because each one is searched, checked against what you want and scored. A run never costs more than the limit you approved.`
        );
    }
    const x = prices.message_usd.x;
    const email = prices.message_usd.email;
    if (x !== null && x > 0) lines.push(`Messages on X: ${usdText(x)} a message, replies included. X charges for every message sent through it, so that cost is passed on.`);
    if (email !== null && email > 0) lines.push(`Email: ${usdText(email)} a message sent by a campaign or written to someone first; replies in the Inbox are free.`);
    // A channel with no charge per message: a daily fee covers it only where there is one (none while the fee is off).
    const free = FREE_CHANNELS.filter((channel) => prices.message_usd[channel] === 0);
    const coveredByFee = free.filter((channel) => (dayFeeUsd(prices, channel) ?? 0) > 0);
    const noFee = free.filter((channel) => !coveredByFee.includes(channel));
    if (coveredByFee.length > 0) {
        lines.push(`${channelNames(coveredByFee)}: no charge per message; the connected ${coveredByFee.length === 1 && coveredByFee[0] === "email" ? "mailbox's" : "account's"} daily fee covers it.`);
    }
    if (noFee.length > 0) {
        lines.push(`${channelNames(noFee)}: no charge per message, and connecting ${noFee.length === 1 ? (noFee[0] === "email" ? "a mailbox" : "the account") : "an account"} and sending from it cost nothing.`);
    }
    const fee = accountFeeLine(prices);
    if (fee) {
        lines.push(
            mailboxHasDayFee(prices)
                ? `${fee} Gmail and Outlook mailboxes pay it too.`
                : `${fee} This is for LinkedIn, X, Telegram, WhatsApp and Instagram accounts; connecting an email mailbox is free.`
        );
    } else if (mailboxHasDayFee(prices)) {
        lines.push(mailboxFeeLine(prices) as string);
    }
    const read = prices.x_read_usd;
    if (read !== null && read > 0) {
        lines.push(`Reading X messages: X charges ${usdText(read)} for each message or profile read to show your replies, once a day each, and nothing when there is nothing new. That cost is passed on.`);
    }
    // Null while the service has them turned off: then they are not offered, so not priced here either.
    const ai = prices.ai_written_message_usd;
    const suggestion = prices.suggested_reply_usd;
    if (ai !== null && ai > 0) lines.push(`AI writing: ${usdText(ai)} for each campaign message the AI writes for a person.`);
    if (suggestion !== null && suggestion > 0) lines.push(`Suggested replies: ${usdText(suggestion)} for each answer Desearch writes for you (when replies are set to suggest or answer by themselves).`);
    const mailbox = prices.mailbox_month_usd;
    // Not while buying domains is off: then they are not offered, so not priced here either.
    if (!options.domainsOff) {
        lines.push(
            `Domains and mailboxes: a domain is paid once, for one year, at the price the domain search shows, and does not renew; ${
                mailbox !== null ? `each mailbox costs ${usdText(mailbox)} a month` : "each mailbox has a monthly price"
            }, paid each month until it is cancelled or the domain's year ends. Both are shown before you buy.`
        );
    }
    lines.push("Searches and monitors you run yourself are paid at their normal Desearch price.");
    lines.push(
        "How the money moves: when an agent needs it, a few dollars at a time move from your Desearch balance to your agents' balance, and each action is paid from that; what is not used stays there for the next actions."
    );
    return lines;
}
