import { BACKLINKS_PLAYBOOK } from "./backlinks.js";
import { OUTREACH_PLAYBOOK } from "./outreach.js";
import { SALES_PLAYBOOK } from "./sales.js";
import { AGENT_TEMPLATES, type TemplateId } from "./templates.js";

/**
 * The agents this server offers. An agent is a playbook, not code: the same
 * tools, in an order and with rules that fit one job. `agent-start` lists
 * these and returns the playbook of the one the person picks.
 *
 * Sales is the general one. Outreach writes to people the person already
 * has and finds nobody new. The others are agent types: each is a template
 * (templates.ts) on top of a base playbook, and `agent-start` adds the
 * template's own section to that playbook.
 */
export const AGENT_IDS = [
    "sales",
    "outreach",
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
export type AgentId = (typeof AGENT_IDS)[number];

export interface AgentEntry {
    id: AgentId;
    title: string;
    /** One sentence the assistant can say to the person. */
    summary: string;
    /** What a person might say that means this agent. */
    when: string;
    /** The base playbook. For an agent type, `agent-start` adds the template's section to it. */
    playbook: string;
    /** Set for an agent type: the template it is made from. */
    templateId?: TemplateId;
}

const BASE_PLAYBOOKS = { sales: SALES_PLAYBOOK, backlinks: BACKLINKS_PLAYBOOK } as const;

export function basePlaybook(name: "sales" | "backlinks"): string {
    return BASE_PLAYBOOKS[name];
}

export const AGENTS: readonly AgentEntry[] = [
    {
        id: "sales",
        title: "Sales agent",
        summary: "A lead agent finds people who match your ideal customer and keeps them in a list; then it writes to them from your account and tracks the answers.",
        when: "The person wants customers, clients, leads, prospects, demos, sign-ups, or to reach out to a kind of person or company, and no agent type below fits better.",
        playbook: SALES_PLAYBOOK,
    },
    {
        id: "outreach",
        title: "Outreach agent",
        summary: "Writes to people you already have, found by Desearch or brought from your own list: a first line about each person, from your own account after your yes, and every answer handled.",
        when: "The person already has people to write to (a list a lead agent, a search or a monitor saved, or their own file or sheet) and wants messages sent to them and the answers handled, not new people found.",
        playbook: OUTREACH_PLAYBOOK,
    },
    ...[...AGENT_TEMPLATES]
        .sort((a, b) => a.sort_order - b.sort_order)
        .map((template) => ({
            id: template.id,
            title: template.title,
            summary: template.summary,
            when: template.use_when,
            playbook: basePlaybook(template.playbook),
            templateId: template.id,
        })),
];

export function findAgent(id: string): AgentEntry | undefined {
    return AGENTS.find((agent) => agent.id === id);
}
