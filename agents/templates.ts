/**
 * Agent types: a template is a starting point for one kind of outreach job
 * (who to look for, where, what to write first, how to answer). The service
 * keeps the live copy (`GET /agent-templates`); this is the built-in copy that
 * `agent-start` uses when the service cannot be read or does not know an id.
 *
 * A template is data, not a playbook: `agent-start` returns the base playbook
 * it names (sales or backlinks) and adds a section made from the template with
 * `templateSection`.
 */

export const TEMPLATE_IDS = [
    "b2b-sales",
    "local-business",
    "creators",
    "social-listening",
    "competitor-crowd",
    "partnerships",
    "backlinks",
    "buying-signals",
    "recruiting",
    "investors",
] as const;
export type TemplateId = (typeof TEMPLATE_IDS)[number];

export type TemplateSource = "linkedin" | "x" | "company" | "youtube" | "tiktok";
export type TemplateChannel = "email" | "linkedin" | "x";

export interface AgentTemplate {
    id: TemplateId;
    title: string;
    summary: string;
    use_when: string;
    playbook: "sales" | "backlinks";
    /** Lead agent sources this job finds people with; [] for backlinks. */
    sources: TemplateSource[];
    ideal_customer_hint: string;
    /** Each starts with "Must-have:", "Trigger:", "Evidence:" or "Exclude:". */
    default_criteria: string[];
    /**
     * Fill-ins only {{first_name}} {{name}} {{position}} {{location}}, and {{opener}} (each person's own
     * first line, sent with the draft); [brackets] are for the assistant to fill.
     */
    first_message: string;
    follow_ups: { after_days: number; body: string }[];
    reply_rules: string;
    channel: TemplateChannel;
    sort_order: number;
}

export const AGENT_TEMPLATES: readonly AgentTemplate[] = [
    {
        id: "b2b-sales",
        title: "B2B sales agent",
        summary: "Finds the people who decide at companies that fit what you sell, writes to them from your own LinkedIn or email, and follows up.",
        use_when: "The person sells to businesses (software, services or supplies) and wants meetings with the people who decide.",
        playbook: "sales",
        sources: ["linkedin", "company"],
        ideal_customer_hint:
            "The people who decide on buying this kind of product: their role (for example head of operations, founder, IT manager), the kind of company (industry, size, country), and a visible sign that they need it now, such as hiring for the job the product does or growing fast. Leave out competitors, resellers and companies far too small or too big.",
        default_criteria: [
            "Must-have: works in a role that decides on or uses this kind of product",
            "Must-have: the company is in the target industry, size and country",
            "Trigger: the company is hiring for, or posting about, the problem the product solves",
            "Evidence: the profile or website shows the tool or process the product replaces",
            "Exclude: competitors, resellers and agencies",
        ],
        first_message:
            "Hi {{first_name}}, I help companies like yours [the result the product gives, in a few words]. I noticed [one specific thing about their company or role] and thought this could be useful to you. Would a 15-minute call next week make sense?",
        follow_ups: [
            { after_days: 3, body: "Hi {{first_name}}, one more thing: [one new fact, number or customer example]. Happy to send a short overview instead of a call if that is easier." },
            { after_days: 5, body: "Hi {{first_name}}, I will not keep writing. If this is not a priority now, just say so and I will close the loop." },
        ],
        reply_rules:
            "Interested: offer two times for a call, or the link the goal needs. A question: answer it in two or three sentences from the brief, then the same next step. Not now: thank them and ask when to check back. Not interested or stop: thank them in one line and write nothing more.",
        channel: "linkedin",
        sort_order: 1,
    },
    {
        id: "local-business",
        title: "Local business agent",
        summary: "Finds local businesses of one kind in one area, with the owner and the owner's email, and writes to them.",
        use_when: "The person sells to shops, restaurants, clinics, salons, trades or other local businesses in a city or region.",
        playbook: "sales",
        sources: ["company"],
        ideal_customer_hint:
            "Independent businesses of one kind (for example restaurants, dental clinics, gyms) in one city or region, run by an owner or manager who decides alone. A good sign is a gap the product fixes that shows on their website or listing: bookings by phone only, no online menu, few recent reviews. Leave out chains, franchises and businesses that already use a competitor.",
        default_criteria: [
            "Must-have: an independent business of the target kind",
            "Must-have: located in the target city or region",
            "Trigger: the website or listing shows the gap the product fixes",
            "Evidence: the owner or manager is named, with a way to reach them",
            "Exclude: chains, franchises and competitors",
        ],
        first_message:
            "Hi {{first_name}}, I came across your business and noticed [the gap you saw, for example bookings by phone only]. We help local businesses [the result, in a few words]. Could I show you how it works in ten minutes?",
        follow_ups: [
            { after_days: 3, body: "Hi {{first_name}}, a quick follow-up: [one concrete result for a similar local business]. Is this something you would want to try?" },
            { after_days: 5, body: "Hi {{first_name}}, last note from me. If now is not the time, no problem at all." },
        ],
        reply_rules:
            "Owners are busy: keep replies to two sentences. Interested: offer a short call or a visit at a time that suits them. A price question: give the price from the brief, or offer to send it. Not now: thank them and ask when a quieter time would be. Not interested or stop: a one-line thank you, nothing more.",
        channel: "email",
        sort_order: 2,
    },
    {
        id: "creators",
        title: "Creators agent",
        summary: "Finds YouTube and TikTok creators who make videos about your field, with their audience size and public email, and writes to them.",
        use_when: "The person wants creators or influencers for sponsorships, reviews, affiliate deals or collaborations.",
        playbook: "sales",
        sources: ["youtube", "tiktok"],
        ideal_customer_hint:
            "Creators who make videos about the field the product belongs to, for an audience that would buy it, in the right language and country. Say the audience size that fits (for example 10,000 to 200,000 followers) and how recently they should have posted. Leave out creators who only repost, brand accounts and creators who already promote a direct competitor.",
        default_criteria: [
            "Must-have: makes videos about the product's field for the right audience",
            "Must-have: audience size in the agreed range",
            "Trigger: posted in the last 30 days",
            "Evidence: a public business email or contact link",
            "Exclude: brand accounts and creators who promote a direct competitor",
        ],
        first_message:
            "Hi {{first_name}}, I liked your video on [the topic of a recent video] and think your audience would get real use from [the product, in a few words]. We would like to [the offer: send it free, a paid review, an affiliate deal]. Would you be open to it?",
        follow_ups: [
            { after_days: 4, body: "Hi {{first_name}}, following up on my note: happy to send the product first so you can try it with no commitment." },
            { after_days: 6, body: "Hi {{first_name}}, last message from me. If it is not a fit for your channel, no worries." },
        ],
        reply_rules:
            "Interested: confirm the offer, and ask for their rates or media kit, and an address if something is sent. Asks for a price: say what the brief allows, or that you will come back with a number; never promise a payment the person did not approve. Not a fit or stop: thank them in one line.",
        channel: "email",
        sort_order: 3,
    },
    {
        id: "social-listening",
        title: "Social listening agent",
        summary: "Finds people who post on X about the problem you solve, saves them, and writes to them while the need is fresh.",
        use_when: "The person wants buyers who are asking for a product like theirs right now, or talking about the problem it solves, without naming a competitor (when they name one, it is competitor-crowd).",
        playbook: "sales",
        sources: ["x"],
        ideal_customer_hint:
            "People who post in public about the problem the product solves: asking for a recommendation, complaining about the tool they use, or describing the job the product does. Name the words they would use. Leave out vendors promoting their own product, news accounts and bots.",
        default_criteria: [
            "Must-have: posted about the problem or asked for a recommendation in the last weeks",
            "Must-have: a real person or a small team, not a brand or news account",
            "Trigger: the post asks for a tool, an alternative or advice",
            "Evidence: the profile shows they work in the field",
            "Exclude: vendors, competitors and bots",
        ],
        first_message: "Hi {{first_name}}, I saw your post about [what they posted about]. We built [the product, in a few words] for exactly that. Want me to send a short demo?",
        follow_ups: [{ after_days: 3, body: "Hi {{first_name}}, in case it helps: [one fact about how it solves what they posted about]." }],
        reply_rules:
            "Answer the exact thing they posted about first, then the next step. Interested: send the link or offer a short call. Already solved it: thank them and stop. Not interested or stop: a one-line thank you.",
        channel: "x",
        sort_order: 4,
    },
    {
        id: "competitor-crowd",
        title: "Competitor's crowd agent",
        summary: "Finds people who follow, answer or talk about a competitor, and offers them your product as the alternative.",
        use_when: "The person names a competitor and wants its customers, the people who complain about it or want to switch from it, or the people looking at it.",
        playbook: "sales",
        sources: ["x", "linkedin"],
        ideal_customer_hint:
            "People who use or are looking at a named competitor: they answer its posts, mention it, complain about it, or work at companies that use it. Name the competitor and what the person's product does better. Leave out the competitor's own staff, partners and resellers.",
        default_criteria: [
            "Must-have: answered, mentioned or engaged with the competitor in public",
            "Must-have: fits the buyer in the brief",
            "Trigger: complained about the competitor or asked for an alternative",
            "Evidence: the profile shows they use the competitor or one like it",
            "Exclude: the competitor's employees, partners and resellers",
        ],
        first_message:
            "Hi {{first_name}}, I saw you follow [the competitor]'s work. We built [the product] for people who want [the one thing it does better]. Would a side-by-side comparison be useful?",
        follow_ups: [
            { after_days: 3, body: "Hi {{first_name}}, one difference people notice first: [a concrete difference]. Happy to show it in ten minutes." },
            { after_days: 5, body: "Hi {{first_name}}, last note from me. If you are happy with what you use, I will leave it there." },
        ],
        reply_rules:
            "Never speak badly of the competitor; compare facts. Interested: offer the comparison or a trial. Happy with the competitor: thank them and stop. Not interested or stop: a one-line thank you.",
        channel: "x",
        sort_order: 5,
    },
    {
        id: "partnerships",
        title: "Partnerships agent",
        summary: "Finds companies and people who serve the same customers as you, for referrals, integrations or joint marketing, and writes to them.",
        use_when: "The person wants partners, resellers, affiliates, integrations or joint marketing rather than direct buyers.",
        playbook: "sales",
        sources: ["company", "linkedin"],
        ideal_customer_hint:
            "Companies that sell something different to the same buyer: tools used next to the product, agencies and consultants who advise that buyer, or communities and newsletters that reach them. The person to write to is a founder, partnerships lead or head of marketing. Leave out direct competitors.",
        default_criteria: [
            "Must-have: serves the same buyer with a different product or service",
            "Must-have: a founder, partnerships or marketing lead to write to",
            "Trigger: already lists partners, integrations or a referral program",
            "Evidence: their customers or audience match the brief",
            "Exclude: direct competitors",
        ],
        first_message:
            "Hi {{first_name}}, our customers are the same people yours are: [the shared buyer]. I think [one specific idea: a referral swap, an integration, a joint guide] could help both of us. Open to a short call to see if it fits?",
        follow_ups: [
            { after_days: 4, body: "Hi {{first_name}}, to make it concrete: [what each side gives and gets]. Happy to write up a one-page proposal." },
            { after_days: 6, body: "Hi {{first_name}}, last note from me. If partnerships are not a focus right now, no problem." },
        ],
        reply_rules:
            "Interested: propose a call and one concrete first step. Asks what is in it for them: answer with what they get, in numbers when the brief has them. Not now or not interested: thank them in one line.",
        channel: "email",
        sort_order: 6,
    },
    {
        id: "backlinks",
        title: "Backlinks agent",
        summary: "Finds sites that should link to you, finds who to write to and sends the pitch.",
        use_when: "The person wants links, mentions, guest posts or better search ranking for a page.",
        playbook: "backlinks",
        sources: [],
        ideal_customer_hint:
            "Sites that already write for the page's audience: resource pages, best-of lists, roundups and articles that mention similar products but not this one. The person to write to is the editor or author of that page.",
        default_criteria: [
            "Must-have: a real publication or company site, not a directory that sells listings",
            "Must-have: writes for the page's audience",
            "Trigger: a list or article where a link to the page would help its readers",
            "Evidence: a named editor or author with an email",
            "Exclude: sites that ask for payment for links",
        ],
        first_message:
            "Hi {{first_name}}, I read your page on [the topic] and saw it lists [similar resources]. Our [page] covers [what it adds for your readers] and could be a useful addition. I can also offer [data, a quote or a free account] if that helps.",
        follow_ups: [{ after_days: 5, body: "Hi {{first_name}}, a quick follow-up on my note about your [topic] page. Happy to send anything that makes it easier to add." }],
        reply_rules:
            "A yes: send what was promised and thank them. Asks for payment: tell the person plainly and suggest declining. Not interested: thank them in one line.",
        channel: "email",
        sort_order: 7,
    },
    {
        id: "buying-signals",
        title: "Buying signals agent",
        summary: "Finds companies that just raised money, are hiring for the role you sell to, or got a new leader, finds the right person at each, and writes a first line about that news.",
        use_when: "The person wants accounts that are likely to buy now: companies that raised money, are hiring, or have a new leader, or asks which of their accounts did.",
        playbook: "sales",
        sources: ["company", "linkedin"],
        ideal_customer_hint:
            "Companies of the kind the person sells to, in their place and size, that show a sign of buying now: a funding round, hiring for the role the product serves, or a new leader in the team that buys. The person to write to is the one who decides: the new leader, the head of the team that is hiring, or a founder. Leave out competitors and companies far too small or too big.",
        default_criteria: [
            "Must-have: the kind of company, the place and the size the person sells to",
            "Evidence: a funding round, a hiring post for the role the product serves, or a new leader, with a source link from the last 30 days (preferred)",
            "Exclude: competitors, resellers and agencies",
        ],
        first_message:
            "{{opener}} We help teams like yours [the result the product gives, in a few words]. Would a 15-minute call next week make sense?",
        follow_ups: [
            { after_days: 3, body: "Hi {{first_name}}, one more thing: [one new fact, number or customer example that fits their news]. Happy to send a short overview instead of a call." },
            { after_days: 5, body: "Hi {{first_name}}, I will not keep writing. If this is not a priority now, just say so and I will close the loop." },
        ],
        reply_rules:
            "Interested: offer two times for a call, or the link the goal needs. A question: answer it in two or three sentences from the brief, then the same next step. Not now: thank them and ask when to check back, for example after the new hires start. Not interested or stop: thank them in one line and write nothing more.",
        channel: "email",
        sort_order: 8,
    },
    {
        id: "recruiting",
        title: "Recruiting agent",
        summary: "Finds candidates on LinkedIn for a role you are hiring for, checks each against what the job needs, and writes to them from your own account.",
        use_when: "The person is hiring and wants candidates to write to: engineers, sales people, designers or any other role, in a place or remote.",
        playbook: "sales",
        sources: ["linkedin"],
        ideal_customer_hint:
            "People who could do the role: their current title and seniority, the skills the job needs, years in similar roles, the place or time zone, and the kind of company they work at now. Leave out people who just started a new job, recruiters and staffing agencies, and people far more or less senior than the role.",
        default_criteria: [
            "Must-have: works now in the role or one close to it",
            "Must-have: in the place or time zone the job allows",
            "Evidence: the skills the job needs, named in their profile or their work (preferred)",
            "Evidence: years in similar roles or a seniority close to what the job needs (preferred)",
            "Exclude: recruiters and staffing agencies, people who started a new job in the last six months, and the person's own team",
        ],
        first_message:
            "Hi {{first_name}}, I came across your work as {{position}} and think you could be a strong fit for a [role] opening at [company]. [One line on what makes the role worth a look: the team, the problem, the pay range or remote work]. Would you be open to a short chat this week?",
        follow_ups: [
            { after_days: 3, body: "Hi {{first_name}}, a bit more on the [role]: [one fact, such as the salary range, the stack or the team]. Happy to send the full description first if that is easier." },
            { after_days: 5, body: "Hi {{first_name}}, last note from me. If you are happy where you are, no problem at all." },
        ],
        reply_rules:
            "Interested: thank them and offer two times for a short call, or the link to apply. A question about pay, remote work or the team: answer only from what the person told you, never guess a number. Not looking now: thank them and ask whether you may write again in a few months. Not interested or stop: thank them in one line and write nothing more.",
        channel: "linkedin",
        sort_order: 9,
    },
    {
        id: "investors",
        title: "Investors agent",
        summary: "Finds investors who back companies like yours, at your stage and in your field, and writes to them from your own account with a short note about your company.",
        use_when: "The person is raising money for their company and wants investors to write to: angels, venture funds, or partners at funds that invest in their stage, field and region.",
        playbook: "sales",
        sources: ["linkedin", "x"],
        ideal_customer_hint:
            "Investors who back companies like the person's: the stage (pre-seed, seed, Series A), the field (for example fintech, developer tools or health), the region and the cheque size. The person to write to is a partner or principal at a fund, or an angel who invests their own money and has backed similar companies. Leave out investors who only do later stages, funds that back a direct competitor, and people who only advise.",
        default_criteria: [
            "Must-have: invests in the person's field and at their stage",
            "Must-have: invests in the person's region, or anywhere",
            "Evidence: a similar company they backed, or a post about the field, from the last two years (preferred)",
            "Exclude: funds that back a direct competitor, funds that only do later stages, and service providers who call themselves investors",
        ],
        first_message:
            "Hi {{first_name}}, [company] is [what it does, in one line], and we are raising a [stage] round. [One proof point the person confirmed: revenue, users or a known customer]. Would you be open to a look at our short deck?",
        follow_ups: [
            { after_days: 3, body: "Hi {{first_name}}, one update since my note: [one new number, such as revenue, users or a signed customer]. Happy to send the deck or take a 20-minute call, whichever is easier." },
            { after_days: 5, body: "Hi {{first_name}}, last note from me on this round. If it is not a fit for you, a quick no helps, and a name of someone it might suit would be very welcome." },
        ],
        reply_rules:
            "Interested: send the deck link or offer two times for a call. A question about numbers: answer only with figures the person confirmed, never estimates. Not a fit: thank them, and ask once whether they know an investor it might suit. Stop: thank them in one line and write nothing more.",
        channel: "email",
        sort_order: 10,
    },
];

export function builtInTemplate(id: string): AgentTemplate | undefined {
    return AGENT_TEMPLATES.find((template) => template.id === id);
}

type Rec = Record<string, unknown>;
const rec = (value: unknown): Rec => (value && typeof value === "object" && !Array.isArray(value) ? (value as Rec) : {});
const text = (value: unknown, max: number): string | null =>
    typeof value === "string" && value.trim() ? value.replace(/\s+/g, " ").trim().slice(0, max) : null;
const SOURCES = new Set<string>(["linkedin", "x", "company", "youtube", "tiktok"]);
const CHANNELS = new Set<string>(["email", "linkedin", "x"]);

/**
 * The service's copy of one template, field by field, or null when it is not
 * one this server can use (a missing field, an unknown base playbook). Text is
 * kept to one line per field and capped, so a long or odd entry cannot reshape
 * the playbook it is added to.
 */
export function readTemplate(value: unknown, id: TemplateId): AgentTemplate | null {
    const entry = rec(value);
    if (entry.id !== id) return null;
    const playbook = entry.playbook === "sales" || entry.playbook === "backlinks" ? entry.playbook : null;
    const title = text(entry.title, 80);
    const summary = text(entry.summary, 400);
    const useWhen = text(entry.use_when, 400);
    const hint = text(entry.ideal_customer_hint, 1000);
    const firstMessage = text(entry.first_message, 1000);
    const replyRules = text(entry.reply_rules, 1200);
    if (!playbook || !title || !summary || !useWhen || !hint || !firstMessage || !replyRules) return null;
    const list = (value: unknown) => (Array.isArray(value) ? value : []);
    const sources = list(entry.sources).filter((source, index, all): source is TemplateSource => typeof source === "string" && SOURCES.has(source) && all.indexOf(source) === index);
    if (playbook === "sales" && sources.length === 0) return null;
    const criteria = list(entry.default_criteria)
        .map((item) => text(item, 300))
        .filter((item): item is string => item !== null)
        .slice(0, 8);
    const followUps = list(entry.follow_ups)
        .map((item) => {
            const step = rec(item);
            const days = typeof step.after_days === "number" && Number.isInteger(step.after_days) ? step.after_days : null;
            const body = text(step.body, 1000);
            return days !== null && days >= 1 && days <= 30 && body ? { after_days: days, body } : null;
        })
        .filter((item): item is { after_days: number; body: string } => item !== null)
        .slice(0, 3);
    const channel = typeof entry.channel === "string" && CHANNELS.has(entry.channel) ? (entry.channel as TemplateChannel) : "email";
    return {
        id,
        title,
        summary,
        use_when: useWhen,
        playbook,
        sources,
        ideal_customer_hint: hint,
        default_criteria: criteria,
        first_message: firstMessage,
        follow_ups: followUps,
        reply_rules: replyRules,
        channel,
        sort_order: typeof entry.sort_order === "number" && Number.isFinite(entry.sort_order) ? entry.sort_order : 0,
    };
}

const CHANNEL_WORDS: Record<TemplateChannel, string> = { email: "email", linkedin: "a LinkedIn message", x: "an X message" };

/**
 * Rules for one agent type that this server adds to its section, whichever copy of the
 * template is used (the service's or the built-in one). Each comes from a run that went
 * wrong in the 12-agent end-to-end test on dev (2026-12-01).
 */
export const TYPE_RULES: Partial<Record<TemplateId, readonly string[]>> = {
    "b2b-sales": [
        "A count a site or profile rarely shows (locations, staff, revenue) goes in as Evidence (preferred), not a Must-have unless the person insists: few pages show it, so a run stops at its cost with few found.",
        'Groups are "a group running more than one [restaurant]", never "group or [a wider kind]": "restaurant group or hospitality company" let a single restaurant in.',
    ],
    "local-business": [
        "The owner's email is Evidence (preferred), never a Must-have: few sites show it, so a must-have on it makes a run cost more and find fewer. If the person asks for it, say that, then let them choose.",
    ],
    creators: [
        'On TikTok, propose "Must-have: a public business email in the bio" by default: a creator without one cannot be written to. Say that it finds fewer creators, and that everyone it finds can be written to.',
    ],
    "social-listening": [
        'When the buyer is a local business owner (restaurants, shops, clinics), Desearch looks on Companies (source "company"): businesses of that kind whose own site shows the problem (bookings by phone only, a per-cover booking platform). Way B (a few X post searches, priced from search_prices) only when the person asks for posts. A lead agent on X only if the person asks: such owners rarely post under their own profile, and X agents have found none so far.',
    ],
    "competitor-crowd": [
        'When the buyer is a local business (restaurants, shops, clinics), Desearch looks on Companies (source "company"): businesses of that kind whose own site shows the competitor, with "Must-have: its own website books or sells through [the competitor] (its widget, button or links)", never as Evidence (that only ranks). Way D only when the person asks for the competitor\'s crowd. A lead agent on X only if the person asks: X agents have found no such owners so far. For other buyers, Desearch looks on X (the competitor\'s crowd shows there).',
    ],
    partnerships: [
        "Who a firm's clients are (case studies, a client portfolio) is Evidence (preferred), not a Must-have unless the person asks: consultants' sites rarely list them, and it turned down 30 in round 7.",
    ],
    recruiting: [
        'A skill, industry or field the ask names ("who knows restaurants", "with SaaS experience") is a Must-have, worded so a profile can show it ("Must-have: has worked in or with restaurants (a restaurant job, or selling to them)"): it is why the person asked. In round 6 it went in as Evidence and 4 of 5 candidates had never worked with restaurants.',
        "Years of experience and a seniority range (mid-level, 2 to 8 years) go in as Evidence (preferred), not a Must-have unless the person insists: a headline rarely shows years, so a must-have on it drops real fits. The same for team size or quota.",
    ],
    "buying-signals": [
        "In the first answer, offer agent-signals on the accounts (best five, its dry run price first) before finding people; an ask about openings or new locations takes kinds expansion.",
        "No saved accounts: find them with Desearch first (a Companies lead agent, or company-search or search-api news in the ask's place), never from your own knowledge.",
        "With expansion, pass a group's brand names in brands (a restaurant group's restaurants): an opening is news of the brand.",
        "Pick the accounts to write to among those with a website or a saved person. A named leader at a known company: company-enrich with its website first ($0.05), never one people-search for people at two companies.",
    ],
};

/**
 * The part of the playbook made from a template: who the agent is for, how it
 * finds people, and the starting drafts. `sources` describes each lead agent
 * source in the person's words (agents-tools.ts LEAD_SOURCES).
 */
export function templateSection(
    template: AgentTemplate,
    sources: Record<string, { label: string; finds: string; reach: string }>,
    choicesGiven = false,
    /** The source Desearch picked for this ask ("Find first", chat option B): said once, as the way to find people. */
    pickedLabel: string | null = null
): string {
    // With agent-start's "Find first" (or its choices), the sources are not said twice (round 7: 29 KB).
    const ways = pickedLabel
        ? [`  - Find first (above): a lead agent on ${pickedLabel} that looks once (agent-lead-propose run "once", template_id "${template.id}"). The other ways in section 2 only when the person asks for one.`]
        : choicesGiven
        ? [`  - The "How should I find them?" choices above. A lead agent: agent-lead-propose, template_id "${template.id}".`]
        : template.sources.length
        ? [
              ...template.sources
                  .filter((source) => sources[source])
                  .map((source) => `  - A lead agent on ${sources[source].label} (source "${source}"): finds ${sources[source].finds}; reached by ${sources[source].reach}.`),
              `  Propose it with agent-lead-propose, source as above and template_id "${template.id}". The other ways in section 2 still apply when they fit this buyer.`,
          ]
        : ["  - Find the sites and the person to write to as in the steps above (search-api, then company-enrich); no lead agent."];
    return [
        `## This agent: ${template.title}`,
        "Use this with the playbook above (its rules and steps stay the same): it gives the starting drafts for this kind of job. Adapt each to the person's brief and words, and mark what you guessed.",
        `- Who it is for: ${template.use_when}`,
        `- What it does: ${template.summary}`,
        "- How to find people:",
        ...ways,
        `- Who to look for (the start of the ideal customer): ${template.ideal_customer_hint}`,
        ...(template.default_criteria.length
            ? ["- Criteria to propose (keep 3 to 6, each checkable on a profile or website):", ...template.default_criteria.map((criterion) => `  - ${criterion}`)]
            : []),
        `- First message, the starting draft (by ${CHANNEL_WORDS[template.channel]} unless the people found are easier to reach another way): "${template.first_message}"`,
        ...template.follow_ups.map((step) => `  - Follow-up after ${step.after_days} ${step.after_days === 1 ? "day" : "days"}: "${step.body}"`),
        "  Fill each [bracket] from the brief and the person's answers before showing it; the fill-ins that stay are as in Write to people, step 3.",
        ...(/\{\{\s*opener\s*\}\}/.test(template.first_message)
            ? [
                  "  {{opener}} stays too: each person's own first line, from their signal (Write to people, step 3), sent with agent-draft-campaign openers. Find the signals with agent-signals.",
              ]
            : []),
        `- Answers: ${template.reply_rules}`,
        ...(TYPE_RULES[template.id]?.length ? ["- Rules for this agent type:", ...(TYPE_RULES[template.id] ?? []).map((rule) => `  - ${rule}`)] : []),
    ].join("\n");
}
