import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
    AI_WRITING_OFF,
    SUGGESTED_REPLIES_OFF,
    accountFeeLine,
    accountHasDayFee,
    aiWritingOff,
    dayFeeUsd,
    mailboxFeeLine,
    mailboxHasDayFee,
    offForNow,
    readPrices,
    suggestedRepliesOff,
    whatYouPay,
    xReadLine,
} from "../build/agents/pricing.js";
import { campaignCostLine, newPeopleLine } from "../build/agents-tools.js";

// The old product name and the suppliers behind the service, kept only as SHA-256 hashes
// (as in agents-playbooks.test.mjs): this repository is public.
const NEVER_NAMED = new Set([
    "a03e9dfbe6bc128246e2d919e6cdea81a5363af71aa5b932cf744314be18dad8",
    "76f6778b543f574a4eb83f585e1700fe875971ff9a90ff9df77cf31fcc8d9b97",
    "4048eb734288938a86e089f71c9d66243629a1445893abf09a0fea093d6d5a76",
    "e902b0eb3267cade15b99a3a80bd78d89fbb0d46475b5d7b33c92c77c19f87dc",
    "eb16a6345ddede719273c6a51d0cb0a3898baa8c62634bddadb8290b847aa758",
    "7f871cbf905f6e0cd598b11609f33f609e60a61892ac6b37e80cf1de282ee367",
    "5d72436256ada53828b51895a94bb8489e9f1ac4fe937a8024ef1594e7045ff6",
    "2f9cb7cda5222087ae8774bc7a30bd0ac7de094e8aa354059072eece2217bbf8",
    "2bed2032ed3d8300b7714ff77101e6c43637597977337c699191dd844c86a72d",
    "89d01c9ba73cb5c4fbd849c699875ddbb1fd302cadaf1cee4552e92e73676835",
    "7d3194f79e645c42e4396dda38be04766810ec6a00d00aced3ffc2a0a1f1a9ef",
]);
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
function namesSomeoneElse(text) {
    const words = text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    return [...words, ...words.slice(1).map((word, index) => `${words[index]} ${word}`)].some((term) => NEVER_NAMED.has(sha256(term)));
}

// What the agents service answered in readiness `prices` on 27 Nov 2026: a day fee, a paid email and paid AI
// writing. Kept to show each line still follows the numbers when the service charges them again.
const PRICES = {
    currency: "usd",
    message_usd: { x: 0.02, email: 0.01, linkedin: 0, telegram: 0, whatsapp: 0, instagram: 0 },
    ai_written_message_usd: 0.01,
    suggested_reply_usd: 0.01,
    x_read_usd: 0.01,
    account_day_usd: 1.63,
    mailbox_month_usd: 7,
    lead_prices_usd: { x: 0.04, linkedin: 0.05, youtube: 0.05, tiktok: 0.05, company: 0.09, unknown: 3 },
};

test("readPrices keeps the known fields and drops anything else", () => {
    const prices = readPrices(PRICES);
    assert.deepEqual(prices.message_usd, { x: 0.02, email: 0.01, linkedin: 0, telegram: 0, whatsapp: 0, instagram: 0 });
    assert.equal(prices.account_day_usd, 1.63);
    assert.deepEqual(Object.keys(prices.lead_prices_usd).sort(), ["company", "linkedin", "tiktok", "x", "youtube"]);
    assert.equal(readPrices(null), null);
    assert.equal(readPrices({ account_day_usd: "-1" }).account_day_usd, null);
});

test("what_you_pay: every paid thing in plain words, with why, from the service's numbers", () => {
    const lines = whatYouPay(readPrices(PRICES));
    const all = lines.join("\n");
    assert.match(lines[0], /^No subscription\./);
    assert.match(all, /Nothing costs more than the price you saw/);
    assert.match(all, /Messages on X: \$0\.02 a message, replies included\. X charges for every message sent through it/);
    assert.match(all, /Email: \$0\.01 a message/);
    // A daily fee covers the free channels only while there is one.
    assert.match(all, /LinkedIn, Telegram, WhatsApp, Instagram: no charge per message; the connected account's daily fee covers it\./);
    assert.match(all, /A connected account costs \$1\.63 a day while it stays connected/);
    assert.match(all, /Reading X messages: X charges \$0\.01 for each message or profile read/);
    assert.match(all, /Suggested replies: \$0\.01/);
    assert.match(all, /AI writing: \$0\.01/);
    assert.match(all, /each mailbox costs \$7\.00 a month/);
    // A domain is paid once, for one year, and does not renew (2 Dec 2026), whatever else the prices are.
    assert.match(all, /Domains and mailboxes: a domain is paid once, for one year, at the price the domain search shows, and does not renew;/);
    assert.doesNotMatch(all, /renewal price|then each year/);
    assert.match(all, /LinkedIn \$0\.05, X \$0\.04, YouTube \$0\.05, TikTok \$0\.05, a company \(with its leader\) \$0\.09/);
    // No supplier is named, and the old product name never appears.
    assert.equal(namesSomeoneElse(all), false);
    // Without prices: only the rule, no guessed numbers.
    assert.deepEqual(whatYouPay(null), [lines[0]]);
});

test("the connect-time lines say the day fee and, for X, the reads", () => {
    const prices = readPrices(PRICES);
    assert.match(accountFeeLine(prices), /^A connected account costs \$1\.63 a day/);
    assert.match(xReadLine(prices), /X also charges \$0\.01 for each message or profile/);
    assert.equal(accountFeeLine(readPrices({ account_day_usd: null })), null);
    assert.equal(xReadLine(null), null);
});

test("a mailbox is free to connect while the service sends no mailbox day fee (the default), and says its fee once it does", () => {
    const prices = readPrices(PRICES);
    assert.equal(prices.mailbox_day_usd, null);
    assert.equal(mailboxHasDayFee(prices), false);
    assert.equal(mailboxFeeLine(prices), "Connecting a mailbox is free; each email a campaign sends costs $0.01, and replies are free.");
    // The connect line for channel email is the mailbox's, never the account fee.
    assert.equal(accountFeeLine(prices, "email"), mailboxFeeLine(prices));
    assert.match(accountFeeLine(prices, "linkedin"), /^A connected account costs \$1\.63 a day/);
    assert.equal(dayFeeUsd(prices, "email"), null);
    assert.equal(dayFeeUsd(prices, "x"), 1.63);
    const all = whatYouPay(prices).join("\n");
    assert.match(all, /This is for LinkedIn, X, Telegram, WhatsApp and Instagram accounts; connecting an email mailbox is free\./);

    const charged = readPrices({ ...PRICES, mailbox_day_usd: 1.63 });
    assert.equal(mailboxHasDayFee(charged), true);
    assert.match(accountFeeLine(charged, "email"), /^A connected mailbox costs \$1\.63 a day while it stays connected/);
    assert.equal(dayFeeUsd(charged, "email"), 1.63);
    assert.match(whatYouPay(charged).join("\n"), /Gmail and Outlook mailboxes pay it too\./);
    assert.equal(mailboxFeeLine(null), null);
    assert.equal(namesSomeoneElse([all, mailboxFeeLine(charged), whatYouPay(charged).join(" ")].join(" ")), false);
});

test("campaignCostLine: price per message, AI writing on top, the most in all, only messages sent", () => {
    assert.equal(
        campaignCostLine({ cost: { per_message_usd: 0.02, ai_writing_per_message_usd: 0.01, max_total_usd: 0.09 } }),
        "Cost: $0.02 a message plus $0.01 for each message the AI writes from the Desearch balance, at most $0.09 in all, charged only for messages actually sent. Say this before asking."
    );
    assert.equal(
        campaignCostLine({ cost: { per_message_usd: 0.01, max_total_usd: 0.03 } }),
        "Cost: $0.01 a message from the Desearch balance, at most $0.03 in all, charged only for messages actually sent. Say this before asking."
    );
    // Nothing per message: no daily fee is promised (a connected account may have none).
    assert.equal(campaignCostLine({ cost: { per_message_usd: 0, max_total_usd: 0 } }), "Cost: no charge per message on this channel.");
    assert.equal(campaignCostLine({ cost: {} }), null);
    // Messages written by AI turned off (blocker ai_writing_off): none is written, so none is priced.
    assert.equal(
        campaignCostLine({ blockers: [{ code: "ai_writing_off" }], cost: { per_message_usd: 0.02, ai_writing_per_message_usd: 0.01, max_total_usd: 0.06 } }),
        "Cost: $0.02 a message from the Desearch balance, at most $0.06 in all, charged only for messages actually sent. Say this before asking."
    );
});

// What the agents service answers in readiness `prices` since 2 Dec 2026 (the product owner's decision): email
// free, no daily fee for a connected account, messages written by AI and suggested replies turned off (null).
const PRICES_1202 = {
    currency: "usd",
    message_usd: { x: 0.02, email: 0, linkedin: 0, telegram: 0, whatsapp: 0, instagram: 0 },
    ai_written_message_usd: null,
    suggested_reply_usd: null,
    x_read_usd: 0.01,
    account_day_usd: null,
    mailbox_day_usd: null,
    mailbox_month_usd: 4.6,
    lead_prices_usd: { x: 0.04, linkedin: 0.05, youtube: 0.05, tiktok: 0.05, company: 0.09 },
};

test("what_you_pay with the prices of 2 Dec 2026: email free, no day fee, no AI writing or suggested replies, no renewal", () => {
    const prices = readPrices(PRICES_1202);
    assert.equal(prices.message_usd.email, 0);
    assert.equal(prices.account_day_usd, null);
    const lines = whatYouPay(prices);
    const all = lines.join("\n");
    // Email joins the channels with no charge per message, and nothing says a daily fee covers them.
    assert.ok(lines.includes("Email, LinkedIn, Telegram, WhatsApp, Instagram: no charge per message, and connecting an account and sending from it cost nothing."), all);
    assert.doesNotMatch(all, /^Email: /m);
    assert.doesNotMatch(all, /daily fee|a day while it stays connected|covers it/);
    // Turned off for now: neither is priced or offered.
    assert.doesNotMatch(all, /AI writing|written by AI|Suggested replies/i);
    // Paid once, for one year: no renewal.
    assert.ok(
        lines.includes(
            "Domains and mailboxes: a domain is paid once, for one year, at the price the domain search shows, and does not renew; each mailbox costs $4.60 a month, paid each month until it is cancelled or the domain's year ends. Both are shown before you buy."
        ),
        all
    );
    assert.doesNotMatch(all, /renewal|then each year|yearly/i);
    // X still charges per message and per read: those lines stay.
    assert.match(all, /Messages on X: \$0\.02 a message, replies included\./);
    assert.match(all, /Reading X messages: X charges \$0\.01/);
    // Connecting costs nothing anywhere.
    assert.equal(accountHasDayFee(prices), false);
    assert.equal(accountFeeLine(prices), null);
    assert.equal(accountFeeLine(prices, "linkedin"), null);
    assert.equal(accountFeeLine(prices, "email"), "Connecting a mailbox is free.");
    assert.equal(dayFeeUsd(prices, "linkedin"), null);
    assert.equal(namesSomeoneElse(all), false);
});

test("a free channel's daily fee is said only where there is one", () => {
    // Accounts with a day fee, mailboxes without: each group in its own words.
    const accountFee = whatYouPay(readPrices({ ...PRICES_1202, account_day_usd: 1.5 }));
    assert.ok(accountFee.includes("LinkedIn, Telegram, WhatsApp, Instagram: no charge per message; the connected account's daily fee covers it."), accountFee.join("\n"));
    assert.ok(accountFee.includes("Email: no charge per message, and connecting a mailbox and sending from it cost nothing."), accountFee.join("\n"));
    assert.match(accountFee.join("\n"), /A connected account costs \$1\.50 a day while it stays connected/);
    // A mailbox fee without an account fee is still said.
    const mailboxFee = whatYouPay(readPrices({ ...PRICES_1202, mailbox_day_usd: 0.5 }));
    assert.ok(mailboxFee.includes("Email: no charge per message; the connected mailbox's daily fee covers it."), mailboxFee.join("\n"));
    assert.ok(mailboxFee.includes("LinkedIn, Telegram, WhatsApp, Instagram: no charge per message, and connecting an account and sending from it cost nothing."), mailboxFee.join("\n"));
    assert.match(mailboxFee.join("\n"), /A connected mailbox costs \$0\.50 a day while it stays connected/);
});

test("a feature is off while its price is null, and on again once the service sends one", () => {
    const off = readPrices(PRICES_1202);
    assert.equal(aiWritingOff(off), true);
    assert.equal(suggestedRepliesOff(off), true);
    const lines = offForNow(off);
    assert.equal(lines.length, 2);
    assert.match(lines[0], /^Messages written by AI: turned off for now\. .*Never offer AI-written messages\.$/);
    assert.match(lines[1], /^Suggested replies and automatic answers: turned off for now\. Never offer them/);
    // Priced again (free counts as on): nothing is off.
    const on = readPrices({ ...PRICES_1202, ai_written_message_usd: 0, suggested_reply_usd: 0.01 });
    assert.equal(aiWritingOff(on), false);
    assert.equal(suggestedRepliesOff(on), false);
    assert.deepEqual(offForNow(on), []);
    // Prices that cannot be read turn nothing off.
    assert.equal(aiWritingOff(null), false);
    assert.deepEqual(offForNow(null), []);
    // The service's own words, said as they are.
    assert.equal(AI_WRITING_OFF, "Messages written by AI are turned off for now. Write the text of every message, with no {{opener}} for people found later, then start again.");
    assert.equal(SUGGESTED_REPLIES_OFF, "Suggested replies are turned off for now. Read the answers in the inbox and reply yourself.");
    assert.equal(namesSomeoneElse(lines.join(" ")), false);
});

test("newPeopleLine: no AI-written first line is promised while messages written by AI are off", () => {
    const part = { per_day: 3, max_per_day_usd: 0, first_line: { written_by: "desearch_ai", price_usd: 0 } };
    assert.match(newPeopleLine(part), /Desearch's AI writes each one's/);
    const off = newPeopleLine(part, true);
    assert.doesNotMatch(off, /AI|first line/);
    assert.match(off, /^It also writes to the new people your lead agent finds from now on, up to 3 a day/);
});
