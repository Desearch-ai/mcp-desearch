/**
 * X results in a shape an assistant can read whole: who posted (name, handle,
 * bio, location, followers), what (the text), where (the post's link), when,
 * and its counts. The full X result carries every media size, entity and face
 * box: 11 posts came to 74,000 characters in the e2e, and 6 results went over
 * Claude Code's limit (70,000 to 245,000 characters), so the assistant had to
 * grep saved files. A compact post is about a tenth of that.
 */

type Rec = Record<string, unknown>;
const rec = (value: unknown): Rec => (value && typeof value === "object" && !Array.isArray(value) ? (value as Rec) : {});
const text = (value: unknown, max: number): string | null =>
    typeof value === "string" && value.trim() ? value.replace(/\s+/g, " ").trim().slice(0, max) : null;
const count = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

/** Over this many characters of JSON, a result is made compact unless the call asked for every field. */
export const X_FULL_MAX_CHARS = 40_000;

export const X_COMPACT_NOTE =
    "Shortened to who posted (name, handle, bio, location, followers), what, its link, when and its counts, because the full result is too long for most assistants. Call again with compact false for every field.";

export interface CompactXUser {
    name: string | null;
    username: string | null;
    url: string | null;
    bio: string | null;
    location: string | null;
    followers: number | null;
}

export function compactUser(value: unknown): CompactXUser {
    const user = rec(value);
    const username = text(user.username, 60);
    return {
        name: text(user.name, 120),
        username,
        url: text(user.url, 300) ?? (username ? `https://x.com/${username}` : null),
        bio: text(user.description, 300),
        location: text(user.location, 120),
        followers: count(user.followers_count),
    };
}

/** A post: who, what, link, when, counts, and what it answers when it is a reply. */
export function compactPost(value: unknown): Rec {
    const post = rec(value);
    const author = Object.keys(rec(post.user)).length ? compactUser(post.user) : null;
    const id = text(post.id, 40);
    return {
        author,
        text: text(post.text, 1000),
        url: text(post.url, 300) ?? (author?.username && id ? `https://x.com/${author.username}/status/${id}` : null),
        date: text(post.created_at, 60),
        replies: count(post.reply_count),
        reposts: count(post.retweet_count),
        likes: count(post.like_count),
        views: count(post.view_count),
        ...(text(post.in_reply_to_screen_name, 60) ? { in_reply_to: text(post.in_reply_to_screen_name, 60) } : {}),
        ...(post.is_quote_tweet === true ? { quotes_a_post: true } : {}),
    };
}

const isPost = (value: unknown): boolean => {
    const item = rec(value);
    return typeof item.text === "string" && (Object.keys(rec(item.user)).length > 0 || typeof item.id === "string");
};
const isUser = (value: unknown): boolean => {
    const item = rec(value);
    return typeof item.username === "string" && typeof item.text !== "string";
};

function compactList(items: unknown[]): unknown[] {
    return items.map((item) => (isPost(item) ? compactPost(item) : isUser(item) ? compactUser(item) : item));
}

/**
 * The same result with every post and user made compact: a list stays a list, and an object
 * keeps its other fields (next_cursor, cost_usd) with its lists of posts or users made compact.
 */
export function compactX(value: unknown): unknown {
    if (Array.isArray(value)) return compactList(value);
    const object = rec(value);
    if (!Object.keys(object).length) return value;
    const out: Rec = {};
    for (const [key, field] of Object.entries(object)) {
        if (Array.isArray(field)) out[key] = compactList(field);
        else if (isPost(field)) out[key] = compactPost(field);
        else if (isUser(field)) out[key] = compactUser(field);
        else out[key] = field;
    }
    return out;
}

/**
 * What an X tool returns: compact when asked (compact true), every field when asked (compact
 * false), and without either, compact only when the full result is longer than X_FULL_MAX_CHARS.
 */
export function xResultShape(value: unknown, compact: boolean | undefined): { value: unknown; note: string | null } {
    if (compact === true) return { value: compactX(value), note: null };
    if (compact === false) return { value, note: null };
    const size = JSON.stringify(value, null, 2)?.length ?? 0;
    return size > X_FULL_MAX_CHARS ? { value: compactX(value), note: X_COMPACT_NOTE } : { value, note: null };
}
