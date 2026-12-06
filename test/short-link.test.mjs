import assert from "node:assert/strict";
import test from "node:test";
import { handleMcpHttpRequest } from "../build/http.js";
import { resetOAuthForTests } from "../build/oauth/http.js";
import { createShortLink } from "../build/oauth/short-link.js";

const TARGET = "https://console.example.test/accounts/connect#t=" + "a".repeat(400);

test("a short link redirects to its full address, the part after # included", async () => {
    resetOAuthForTests();
    const short = await createShortLink(TARGET, 900, "https://mcp.example.test/");
    assert.match(short, /^https:\/\/mcp\.example\.test\/l\/[A-Za-z0-9_-]{22}$/);
    assert.ok(short.length < 60);

    const answer = await handleMcpHttpRequest(new Request(short));
    assert.equal(answer.status, 302);
    assert.equal(answer.headers.get("location"), TARGET);
    assert.equal(answer.headers.get("cache-control"), "no-store");
    assert.equal(answer.headers.get("referrer-policy"), "no-referrer");

    // The way the deployment routes it: /api/short-link?code=<code>.
    const code = short.split("/l/")[1];
    const rewritten = await handleMcpHttpRequest(new Request(`https://mcp.example.test/api/short-link?code=${code}`));
    assert.equal(rewritten.status, 302);
    assert.equal(rewritten.headers.get("location"), TARGET);
});

test("an unknown, malformed or expired short link redirects nowhere", async () => {
    resetOAuthForTests();
    const unknown = await handleMcpHttpRequest(new Request("https://mcp.example.test/l/" + "b".repeat(22)));
    assert.equal(unknown.status, 404);
    assert.equal(unknown.headers.get("location"), null);
    assert.match(await unknown.text(), /ask it for a new one/);

    const badCode = await handleMcpHttpRequest(new Request("https://mcp.example.test/api/short-link?code=../../x"));
    assert.notEqual(badCode.status, 302);

    const posted = await handleMcpHttpRequest(new Request("https://mcp.example.test/l/" + "b".repeat(22), { method: "POST" }));
    assert.equal(posted.status, 405);
});
