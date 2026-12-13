import { randomBytes } from "node:crypto";
import { htmlResponse } from "./flow.js";
import { messagePage } from "./page.js";
import { getOAuthStore } from "./store.js";

/**
 * Short links for addresses an assistant hands to a person.
 *
 * An account-connect link carries its one-time token after "#", so the token
 * never reaches a server log. Some assistants drop that part when the person
 * clicks the link in the chat (the Codex desktop app does), and the full
 * address is about 500 characters long. The assistant gets `/l/<code>`
 * instead; this server answers it with a redirect to the full address, and a
 * browser keeps the "#" part of a redirect.
 *
 * The code is 128 random bits, so it is as hard to guess as the link it
 * stands for. It works until the link itself expires, and only for addresses
 * this server stored: it cannot be used to redirect anywhere else.
 */

export const SHORT_LINK_PATH = /^\/l\/([A-Za-z0-9_-]{22})$/;

const MIN_TTL_SEC = 60;
const MAX_TTL_SEC = 3600;

export async function createShortLink(target: string, ttlSec: number, base: string): Promise<string> {
    const code = randomBytes(16).toString("base64url");
    const store = await getOAuthStore();
    await store.saveShortLink(code, target, Math.min(MAX_TTL_SEC, Math.max(MIN_TTL_SEC, ttlSec)));
    return `${base.replace(/\/+$/, "")}/l/${code}`;
}

export async function followShortLink(code: string): Promise<Response> {
    const store = await getOAuthStore();
    const target = await store.getShortLink(code);
    if (!target) {
        return htmlResponse(
            404,
            messagePage("Desearch", "This link has expired or does not exist. Go back to your assistant and ask it for a new one.")
        );
    }
    return new Response(null, {
        status: 302,
        headers: {
            Location: target,
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
        },
    });
}
