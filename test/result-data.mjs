/**
 * What a tool answered, as data. Agent answers come as text only (round 5: Codex printed a few fields of a
 * structured result and never the line; Claude Code read only the structured part and never the notes), so their
 * JSON is the last part, after the text; agent-start's playbook is the part before it, after its first paragraph.
 */
export function data(result) {
    if (result.structuredContent) return result.structuredContent;
    // A paid call's "Cost of this call" line comes after the answer, as its own part.
    const parts = result.content.map((part) => part.text).filter((text) => !text.startsWith("Cost of this call:"));
    const last = parts.at(-1);
    if (last.startsWith("## State\n")) {
        const before = parts.at(-2);
        return { ...JSON.parse(last.slice("## State\n".length)), playbook: before.slice(before.indexOf("\n\n") + 2) };
    }
    return JSON.parse(last.startsWith("{") ? last : last.slice(last.lastIndexOf("\n\n{") + 2));
}

/** Every part of an answer's text, in order. */
export const allParts = (result) => result.content.map((part) => part.text).join("\n");
