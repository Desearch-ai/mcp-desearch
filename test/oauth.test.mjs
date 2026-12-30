import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import test from "node:test";
import protectedResource from "../api/oauth-protected-resource.js";
import protectedResourceMcp from "../api/oauth-protected-resource-mcp.js";
import { startHttpServer } from "../build/http.js";
import {
    resetOAuthForTests,
    setApiKeyCheckerForTests,
    validateDesearchApiKey,
} from "../build/oauth/http.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { clientIp } from "../build/oauth/client-ip.js";
import {
    clientTtlSec,
    getOAuthStore,
    KvOAuthStore,
    memoryStoreForTests,
    redisKvForTests,
} from "../build/oauth/store.js";

const API_KEY = "dt_test_key_do_not_leak";
const MCP_HEADERS = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
};

function pkce() {
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    return { verifier, challenge };
}

function decodeHtmlAttribute(value) {
    return value
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&amp;/g, "&");
}

function hiddenFormFields(html) {
    const fields = {};
    for (const tag of html.match(/<input\b[^>]*>/gi) ?? []) {
        const attrs = {};
        for (const match of tag.matchAll(/([\w:-]+)="([^"]*)"/g)) {
            attrs[match[1]] = decodeHtmlAttribute(match[2]);
        }
        if (attrs.type === "hidden" && attrs.name) {
            fields[attrs.name] = attrs.value ?? "";
        }
    }
    return fields;
}

function restoreEnv(name, previous) {
    if (previous === undefined) {
        delete process.env[name];
    } else {
        process.env[name] = previous;
    }
}

async function withServer(fn) {
    const previousIssuer = process.env.OAUTH_ISSUER;
    const previousResource = process.env.OAUTH_RESOURCE;
    const previousStore = process.env.OAUTH_STORE;
    const previousKey = process.env.OAUTH_ENCRYPTION_KEY;
    delete process.env.OAUTH_ISSUER;
    delete process.env.OAUTH_RESOURCE;
    process.env.OAUTH_STORE = "memory";
    process.env.OAUTH_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64url");
    resetOAuthForTests();
    setApiKeyCheckerForTests(async (apiKey) => {
        if (apiKey === API_KEY) {
            return { ok: true };
        }
        return { ok: false, message: "That API key was rejected." };
    });
    const server = await startHttpServer({ host: "127.0.0.1", port: 0 });
    try {
        await fn(server);
    } finally {
        await server.close();
        setApiKeyCheckerForTests(null);
        resetOAuthForTests();
        restoreEnv("OAUTH_ISSUER", previousIssuer);
        restoreEnv("OAUTH_RESOURCE", previousResource);
        restoreEnv("OAUTH_STORE", previousStore);
        restoreEnv("OAUTH_ENCRYPTION_KEY", previousKey);
    }
}

async function register(port, redirectUri) {
    const response = await fetch(`http://127.0.0.1:${port}/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
            client_name: "oauth-test",
            redirect_uris: [redirectUri],
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
            token_endpoint_auth_method: "none",
        }),
    });
    assert.equal(response.status, 201);
    return response.json();
}

async function authorizeAndToken(port, redirectUri) {
    const client = await register(port, redirectUri);
    const { verifier, challenge } = pkce();
    const state = "state-1";
    const resource = `http://127.0.0.1:${port}/mcp`;
    const authorizeUrl = new URL(`http://127.0.0.1:${port}/authorize`);
    authorizeUrl.searchParams.set("response_type", "code");
    authorizeUrl.searchParams.set("client_id", client.client_id);
    authorizeUrl.searchParams.set("redirect_uri", redirectUri);
    authorizeUrl.searchParams.set("code_challenge", challenge);
    authorizeUrl.searchParams.set("code_challenge_method", "S256");
    authorizeUrl.searchParams.set("state", state);
    authorizeUrl.searchParams.set("scope", "mcp offline_access");
    authorizeUrl.searchParams.set("resource", resource);

    const page = await fetch(authorizeUrl);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /Desearch API key/);
    assert.match(html, /console\.desearch\.ai\/api-keys/);
    assert.equal(html.includes(API_KEY), false);

    const submitted = await fetch(`http://127.0.0.1:${port}/authorize`, {
        method: "POST",
        redirect: "manual",
        headers: {
            "content-type": "application/x-www-form-urlencoded",
            origin: `http://127.0.0.1:${port}`,
        },
        body: new URLSearchParams({
            response_type: "code",
            client_id: client.client_id,
            redirect_uri: redirectUri,
            code_challenge: challenge,
            code_challenge_method: "S256",
            state,
            scope: "mcp offline_access",
            resource,
            api_key: API_KEY,
            decision: "allow",
        }),
    });
    assert.equal(submitted.status, 302);
    const location = new URL(submitted.headers.get("location"));
    assert.equal(location.origin + location.pathname, redirectUri);
    assert.equal(location.searchParams.get("state"), state);
    assert.equal(location.searchParams.get("iss"), `http://127.0.0.1:${port}`);
    assert.equal(location.searchParams.get("code")?.includes(API_KEY), false);
    const code = location.searchParams.get("code");
    assert.ok(code);

    const token = await fetch(`http://127.0.0.1:${port}/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
            grant_type: "authorization_code",
            code,
            redirect_uri: redirectUri,
            client_id: client.client_id,
            code_verifier: verifier,
            resource,
        }),
    });
    assert.equal(token.status, 200);
    const body = await token.json();
    assert.equal(body.token_type, "Bearer");
    assert.equal(body.scope, "mcp offline_access");
    assert.equal(body.access_token.includes(API_KEY), false);
    assert.equal(body.refresh_token.includes(API_KEY), false);
    assert.equal(body.access_token.startsWith("dsoat_"), true);
    assert.notEqual(body.access_token.split(".").length, 3);
    return { client, resource, body, code, verifier };
}

test("authorize preserves long relay state and escaped state through the form and redirect", async () => {
    await withServer(async (server) => {
        const origin = `http://127.0.0.1:${server.port}`;
        const redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect";
        const client = await register(server.port, redirectUri);
        const { challenge } = pkce();
        const relayState = "openai_platform_oauth_relay__" + randomBytes(1100).toString("base64url");
        const states = [relayState, "a".repeat(4096), '"<>&\' +/=?#%'.repeat(200)];
        for (const state of states) {
            const authorizeUrl = new URL(`${origin}/authorize`);
            authorizeUrl.search = new URLSearchParams({
                response_type: "code",
                client_id: client.client_id,
                redirect_uri: redirectUri,
                code_challenge: challenge,
                code_challenge_method: "S256",
                state,
                resource: `${origin}/mcp`,
            }).toString();
            const page = await fetch(authorizeUrl, { redirect: "manual" });
            assert.equal(page.status, 200);
            const html = await page.text();
            const fields = hiddenFormFields(html);
            assert.equal(fields.state, state);
            if (state.includes('"')) {
                assert.ok(html.includes('&quot;&lt;&gt;&amp;&#39;'));
            }
            const submitted = await fetch(`${origin}/authorize`, {
                method: "POST",
                redirect: "manual",
                headers: { "content-type": "application/x-www-form-urlencoded", origin },
                body: new URLSearchParams({ ...fields, api_key: API_KEY, decision: "allow" }),
            });
            assert.equal(submitted.status, 302);
            const location = new URL(submitted.headers.get("location"));
            assert.equal(location.origin + location.pathname, redirectUri);
            assert.equal(location.searchParams.get("state"), state);
            assert.equal(location.searchParams.get("error"), null);
            const code = location.searchParams.get("code");
            assert.ok(code);
            const stored = await (await getOAuthStore()).consumeCode(code);
            assert.equal(stored.ok, true);
        }
    });
});

test("authorize rejects oversized, empty and missing state on GET and POST", async () => {
    await withServer(async (server) => {
        const origin = `http://127.0.0.1:${server.port}`;
        const redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect";
        const client = await register(server.port, redirectUri);
        const { challenge } = pkce();
        for (const [state, description] of [
            ["a".repeat(4097), "The state value is too long."],
            ["", "A state value is required."],
            [undefined, "A state value is required."],
        ]) {
            const fields = new URLSearchParams({
                response_type: "code",
                client_id: client.client_id,
                redirect_uri: redirectUri,
                code_challenge: challenge,
                code_challenge_method: "S256",
                resource: `${origin}/mcp`,
            });
            if (state !== undefined) fields.set("state", state);
            for (const method of ["GET", "POST"]) {
                const response = await fetch(`${origin}/authorize${method === "GET" ? `?${fields}` : ""}`, {
                    method,
                    redirect: "manual",
                    ...(method === "POST" ? {
                        headers: { "content-type": "application/x-www-form-urlencoded", origin },
                        body: fields,
                    } : {}),
                });
                assert.equal(response.status, 302);
                const location = new URL(response.headers.get("location"));
                assert.equal(location.searchParams.get("error"), "invalid_request");
                assert.equal(location.searchParams.get("error_description"), description);
                assert.equal(location.searchParams.get("code"), null);
            }
        }
    });
});

test("protected resource and authorization server metadata", async () => {
    await withServer(async (server) => {
        const origin = `http://127.0.0.1:${server.port}`;
        const resourceDoc = await fetch(`${origin}/.well-known/oauth-protected-resource`);
        assert.equal(resourceDoc.status, 200);
        const resource = await resourceDoc.json();
        assert.equal(resource.resource, `${origin}/mcp`);
        assert.deepEqual(resource.authorization_servers, [origin]);
        assert.deepEqual(resource.scopes_supported, ["mcp", "offline_access"]);
        assert.deepEqual(resource.bearer_methods_supported, ["header"]);

        const pathDoc = await fetch(`${origin}/.well-known/oauth-protected-resource/mcp`);
        assert.deepEqual(await pathDoc.json(), resource);

        const authorization = await fetch(`${origin}/.well-known/oauth-authorization-server`);
        const metadata = await authorization.json();
        assert.equal(metadata.issuer, origin);
        assert.equal(metadata.authorization_endpoint, `${origin}/authorize`);
        assert.equal(metadata.token_endpoint, `${origin}/token`);
        assert.equal(metadata.registration_endpoint, `${origin}/register`);
        assert.equal(metadata.revocation_endpoint, `${origin}/revoke`);
        assert.deepEqual(metadata.revocation_endpoint_auth_methods_supported, ["none"]);
        assert.deepEqual(metadata.code_challenge_methods_supported, ["S256"]);
        assert.deepEqual(metadata.token_endpoint_auth_methods_supported, ["none"]);
        assert.equal(metadata.authorization_response_iss_parameter_supported, true);
        assert.equal(metadata.client_id_metadata_document_supported, undefined);
        assert.deepEqual(metadata.grant_types_supported, ["authorization_code", "refresh_token"]);

        const alias = await fetch(`${origin}/.well-known/openid-configuration`);
        assert.deepEqual(await alias.json(), metadata);

        const denied = await fetch(`${origin}/mcp`, {
            method: "POST",
            headers: MCP_HEADERS,
            body: JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "tools/call",
                params: { name: "search", arguments: { query: "should-not-run" } },
            }),
        });
        assert.equal(denied.status, 401);
        assert.equal(
            denied.headers.get("www-authenticate"),
            `Bearer realm="Desearch", resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="mcp"`
        );
    });
});

test("dynamic client registration accepts hosted callbacks and rejects others", async () => {
    const previous = process.env.OAUTH_REGISTER_RATE_LIMIT;
    process.env.OAUTH_REGISTER_RATE_LIMIT = "100";
    try {
        await withServer(async (server) => {
            const origin = `http://127.0.0.1:${server.port}`;
            const allowed = [
                "https://claude.ai/api/mcp/auth_callback",
                "https://claude.com/api/mcp/auth_callback",
                "https://chatgpt.com/connector_platform_oauth_redirect",
                "https://chatgpt.com/connector/oauth/cb_123",
                "https://muse.ai/api/hatch/oauth/callback",
                "https://platform.muse.ai/oauth/credential-test/callback",
                "https://agent.meta.ai/api/hatch/oauth/callback",
                "https://www.perplexity.ai/rest/connections/oauth_callback",
                "https://enterprise.perplexity.ai/rest/connections/oauth_callback",
                "https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect",
                "http://127.0.0.1:4312/callback",
                "http://localhost:5999/callback/codex",
            ];
            for (const redirectUri of allowed) {
                const response = await fetch(`${origin}/register`, {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({ redirect_uris: [redirectUri], client_name: "probe" }),
                });
                assert.equal(response.status, 201, redirectUri);
                const body = await response.json();
                assert.equal(typeof body.client_id, "string");
                assert.equal(body.client_secret, undefined);
                assert.equal(body.token_endpoint_auth_method, "none");
            }

            const rejected = await fetch(`${origin}/register`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ redirect_uris: ["https://evil.example/callback"] }),
            });
            assert.equal(rejected.status, 400);
            const error = await rejected.json();
            assert.equal(error.error, "invalid_redirect_uri");
            assert.equal(JSON.stringify(error).includes("evil.example"), false);

            const lookalike = await fetch(`${origin}/register`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ redirect_uris: ["https://chatgpt.com.evil.example/connector/oauth/cb"] }),
            });
            assert.equal(lookalike.status, 400);

            const museLookalike = await fetch(`${origin}/register`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ redirect_uris: ["https://muse.ai.evil.example/api/hatch/oauth/callback"] }),
            });
            assert.equal(museLookalike.status, 400);

            const platformMuseLookalike = await fetch(`${origin}/register`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ redirect_uris: ["https://platform.muse.ai.evil.example/oauth/credential-test/callback"] }),
            });
            assert.equal(platformMuseLookalike.status, 400);

            const agentMetaLookalike = await fetch(`${origin}/register`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ redirect_uris: ["https://agent.meta.ai.evil.example/api/hatch/oauth/callback"] }),
            });
            assert.equal(agentMetaLookalike.status, 400);
            for (const redirectUri of [
                "https://www.perplexity.ai.evil.example/rest/connections/oauth_callback",
                "https://enterprise.perplexity.ai.evil.example/rest/connections/oauth_callback",
                "http://teams.microsoft.com/api/platform/v1.0/oAuthRedirect",
                "https://teams.microsoft.com.evil.com/api/platform/v1.0/oAuthRedirect",
                "https://evilteams.microsoft.com/api/platform/v1.0/oAuthRedirect",
                "https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect/",
                "https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect/extra",
                "https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect?x=1",
                "https://teams.microsoft.com/api/platform/v1.0/oauthredirect",
                "https://teams.microsoft.com/api/platform/v1.1/oAuthRedirect",
            ]) {
                const response = await fetch(`${origin}/register`, {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({ redirect_uris: [redirectUri] }),
                });
                assert.equal(response.status, 400, redirectUri);
            }
        });
    } finally {
        restoreEnv("OAUTH_REGISTER_RATE_LIMIT", previous);
    }
});

test("authorization code PKCE issues an opaque token that calls the server", async () => {
    await withServer(async (server) => {
        const origin = `http://127.0.0.1:${server.port}`;
        const redirectUri = "https://claude.ai/api/mcp/auth_callback";
        const issued = await authorizeAndToken(server.port, redirectUri);

        const listed = await fetch(`${origin}/mcp`, {
            method: "POST",
            headers: { ...MCP_HEADERS, authorization: `Bearer ${issued.body.access_token}` },
            body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
        });
        assert.equal(listed.status, 200);
        const tools = await listed.json();
        const names = tools.result.tools.map((tool) => tool.name);
        assert.equal(names.includes("search"), true);
        assert.equal(names.includes("fetch"), true);
        const expectedSchemes = [{ type: "oauth2", scopes: ["mcp"] }];
        assert.equal(tools.result.tools.length, 52);
        for (const tool of tools.result.tools) {
            assert.deepEqual(tool.securitySchemes, expectedSchemes, tool.name);
            assert.deepEqual(tool._meta.securitySchemes, expectedSchemes, tool.name);
        }

        const rawKey = await fetch(`${origin}/mcp`, {
            method: "POST",
            headers: { ...MCP_HEADERS, authorization: `Bearer ${API_KEY}` },
            body: JSON.stringify({
                jsonrpc: "2.0",
                id: 3,
                method: "initialize",
                params: {
                    protocolVersion: "2025-03-26",
                    capabilities: {},
                    clientInfo: { name: "oauth", version: "0.0.1" },
                },
            }),
        });
        assert.equal(rawKey.status, 200);
        assert.equal((await rawKey.json()).result.serverInfo.name, "Desearch");

        const reused = await fetch(`${origin}/token`, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
                grant_type: "authorization_code",
                code: issued.code,
                redirect_uri: redirectUri,
                client_id: issued.client.client_id,
                code_verifier: issued.verifier,
                resource: issued.resource,
            }),
        });
        assert.equal(reused.status, 400);
        assert.equal((await reused.json()).error, "invalid_grant");
    });
});

test("wrong PKCE verifier is invalid_grant and the code cannot be retried", async () => {
    await withServer(async (server) => {
        const redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect";
        const client = await register(server.port, redirectUri);
        const { verifier, challenge } = pkce();
        const resource = `http://127.0.0.1:${server.port}/mcp`;
        const state = "pkce-state";
        const submitted = await fetch(`http://127.0.0.1:${server.port}/authorize`, {
            method: "POST",
            redirect: "manual",
            headers: {
                "content-type": "application/x-www-form-urlencoded",
                origin: `http://127.0.0.1:${server.port}`,
            },
            body: new URLSearchParams({
                response_type: "code",
                client_id: client.client_id,
                redirect_uri: redirectUri,
                code_challenge: challenge,
                code_challenge_method: "S256",
                state,
                resource,
                api_key: API_KEY,
                decision: "allow",
            }),
        });
        const code = new URL(submitted.headers.get("location")).searchParams.get("code");
        const wrong = await fetch(`http://127.0.0.1:${server.port}/token`, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
                grant_type: "authorization_code",
                code,
                redirect_uri: redirectUri,
                client_id: client.client_id,
                code_verifier: randomBytes(32).toString("base64url"),
                resource,
            }),
        });
        assert.equal(wrong.status, 400);
        assert.equal((await wrong.json()).error, "invalid_grant");

        const retry = await fetch(`http://127.0.0.1:${server.port}/token`, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
                grant_type: "authorization_code",
                code,
                redirect_uri: redirectUri,
                client_id: client.client_id,
                code_verifier: verifier,
                resource,
            }),
        });
        assert.equal(retry.status, 400);
        assert.equal((await retry.json()).error, "invalid_grant");
    });
});

test("refresh rotates tokens and reuse revokes the grant", async () => {
    await withServer(async (server) => {
        const origin = `http://127.0.0.1:${server.port}`;
        const issued = await authorizeAndToken(server.port, "https://claude.com/api/mcp/auth_callback");
        const refreshed = await fetch(`${origin}/token`, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
                grant_type: "refresh_token",
                refresh_token: issued.body.refresh_token,
                client_id: issued.client.client_id,
                resource: issued.resource,
            }),
        });
        assert.equal(refreshed.status, 200);
        const next = await refreshed.json();
        assert.notEqual(next.access_token, issued.body.access_token);
        assert.notEqual(next.refresh_token, issued.body.refresh_token);
        assert.equal(next.access_token.includes(API_KEY), false);

        const listed = await fetch(`${origin}/mcp`, {
            method: "POST",
            headers: { ...MCP_HEADERS, authorization: `Bearer ${next.access_token}` },
            body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/list" }),
        });
        assert.equal(listed.status, 200);

        const reused = await fetch(`${origin}/token`, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
                grant_type: "refresh_token",
                refresh_token: issued.body.refresh_token,
                client_id: issued.client.client_id,
            }),
        });
        assert.equal(reused.status, 400);
        assert.equal((await reused.json()).error, "invalid_grant");

        const revoked = await fetch(`${origin}/token`, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
                grant_type: "refresh_token",
                refresh_token: next.refresh_token,
                client_id: issued.client.client_id,
            }),
        });
        assert.equal(revoked.status, 400);
        assert.equal((await revoked.json()).error, "invalid_grant");

        const afterRevoke = await fetch(`${origin}/mcp`, {
            method: "POST",
            headers: { ...MCP_HEADERS, authorization: `Bearer ${next.access_token}` },
            body: JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "search", arguments: { query: "x" } } }),
        });
        assert.equal(afterRevoke.status, 401);
    });
});

test("an invalid API key does not issue a code or echo the key", async () => {
    await withServer(async (server) => {
        const redirectUri = "https://chatgpt.com/connector/oauth/callback-9";
        const client = await register(server.port, redirectUri);
        const { challenge } = pkce();
        const secret = "dt_rejected_key_value";
        const submitted = await fetch(`http://127.0.0.1:${server.port}/authorize`, {
            method: "POST",
            redirect: "manual",
            headers: {
                "content-type": "application/x-www-form-urlencoded",
                origin: `http://127.0.0.1:${server.port}`,
            },
            body: new URLSearchParams({
                response_type: "code",
                client_id: client.client_id,
                redirect_uri: redirectUri,
                code_challenge: challenge,
                code_challenge_method: "S256",
                state: "bad-key",
                resource: `http://127.0.0.1:${server.port}/mcp`,
                api_key: secret,
                decision: "allow",
            }),
        });
        assert.equal(submitted.status, 400);
        assert.equal(submitted.headers.get("location"), null);
        const html = await submitted.text();
        assert.match(html, /rejected/);
        assert.equal(html.includes(secret), false);
    });
});

test("pasted-key validation requires an explicit account-wide decision and never falls back", async () => {
    const previous = process.env.DESEARCH_API_BASE;
    process.env.DESEARCH_API_BASE = "https://api.example.test";
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (message) => warnings.push(String(message));
    try {
        const calls = [];
        const replies = new Map([
            ["synthetic-account", [200, { key_scope: "account_wide" }]],
            ["synthetic-owner-a", [200, { key_scope: "isolated" }]],
            ["synthetic-owner-b", [403, { detail: "forbidden" }]],
            ["synthetic-revoked", [401, {}]],
            ["synthetic-unknown-scope", [200, { key_scope: "future" }]],
            ["synthetic-missing-scope", [200, { ok: true }]],
            ["synthetic-legacy", [422, {}]],
            ["synthetic-missing-endpoint", [404, {}]],
            ["synthetic-down", [503, {}]],
            ["synthetic-redirect", [302, {}]],
        ]);
        const fakeFetch = async (url, init) => {
            const authorization = init.headers.Authorization;
            calls.push({ url: String(url), authorization });
            assert.equal(init.redirect, "error");
            assert.equal(init.cache, "no-store");
            if (String(url).endsWith("/retention-policy")) {
                return new Response(
                    JSON.stringify({ policy_version: 1, zero_retention: false, index_search: false }),
                    { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" } }
                );
            }
            const [status, body] = String(url).includes("/twitter/trends")
                ? [422, {}]
                : replies.get(authorization);
            return new Response(JSON.stringify({ ...body, echo: authorization }), { status });
        };

        assert.deepEqual(await validateDesearchApiKey("synthetic-account", fakeFetch), { ok: true });
        for (const key of [...replies.keys()].slice(1)) {
            const result = await validateDesearchApiKey(key, fakeFetch);
            if (key === "synthetic-missing-endpoint") {
                assert.deepEqual(result, { ok: true });
                continue;
            }
            assert.equal(result.ok, false, key);
            const rejected = ["synthetic-owner-a", "synthetic-owner-b", "synthetic-revoked"].includes(key);
            assert.equal(result.reason, rejected ? "rejected" : "unavailable");
            assert.equal(result.message.includes(key), false);
        }
        assert.deepEqual(calls, [...replies.keys()].flatMap((authorization) => [
            { url: "https://api.example.test/desearch/auth/key-scope", authorization },
            ...(authorization === "synthetic-account"
                ? [{ url: "https://api.example.test/desearch/auth/retention-policy", authorization }]
                : []),
            ...(authorization === "synthetic-missing-endpoint"
                ? [{ url: "https://api.example.test/twitter/trends?woeid=1&count=1", authorization }]
                : []),
        ]));
        assert.deepEqual(warnings, [422, 503, 302].map((status) =>
            `Desearch API key check returned unexpected HTTP ${status}`));
    } finally {
        console.warn = originalWarn;
        restoreEnv("DESEARCH_API_BASE", previous);
    }
});

test("redis storage without REDIS_URL fails closed", async () => {
    const previousStore = process.env.OAUTH_STORE;
    const previousUrl = process.env.REDIS_URL;
    const previousKey = process.env.OAUTH_ENCRYPTION_KEY;
    process.env.OAUTH_STORE = "redis";
    delete process.env.REDIS_URL;
    process.env.OAUTH_ENCRYPTION_KEY = Buffer.alloc(32, 3).toString("base64url");
    resetOAuthForTests();
    try {
        await assert.rejects(getOAuthStore(), /REDIS_URL/);
    } finally {
        resetOAuthForTests();
        restoreEnv("OAUTH_STORE", previousStore);
        restoreEnv("REDIS_URL", previousUrl);
        restoreEnv("OAUTH_ENCRYPTION_KEY", previousKey);
    }
});

test("rewritten /api oauth paths alias the public endpoints", async () => {
    await withServer(async (server) => {
        const origin = `http://127.0.0.1:${server.port}`;
        const documents = [
            ["/.well-known/oauth-protected-resource", "/api/oauth-protected-resource"],
            ["/.well-known/oauth-protected-resource/mcp", "/api/oauth-protected-resource-mcp"],
            ["/.well-known/oauth-authorization-server", "/api/oauth-authorization-server"],
            ["/.well-known/openid-configuration", "/api/openid-configuration"],
        ];
        for (const [publicPath, alias] of documents) {
            const direct = await fetch(`${origin}${publicPath}`);
            const rewritten = await fetch(`${origin}${alias}`);
            assert.equal(direct.status, 200, publicPath);
            assert.equal(rewritten.status, 200, alias);
            const body = await rewritten.json();
            assert.deepEqual(body, await direct.json());
            const serialized = JSON.stringify(body);
            assert.equal(serialized.includes("/api/oauth"), false, alias);
            assert.equal(serialized.includes("/api/openid"), false, alias);
        }

        const metadata = await (await fetch(`${origin}/api/oauth-authorization-server`)).json();
        assert.equal(metadata.issuer, origin);
        assert.equal(metadata.authorization_endpoint, `${origin}/authorize`);
        assert.equal(metadata.token_endpoint, `${origin}/token`);
        assert.equal(metadata.registration_endpoint, `${origin}/register`);
        const resource = await (await fetch(`${origin}/api/oauth-protected-resource`)).json();
        assert.equal(resource.resource, `${origin}/mcp`);
        assert.deepEqual(resource.authorization_servers, [origin]);

        process.env.OAUTH_ISSUER = "https://mcp.desearch.ai";
        try {
            const configured = await (await fetch(`${origin}/api/oauth-authorization-server`)).json();
            assert.equal(configured.issuer, "https://mcp.desearch.ai");
            assert.equal(configured.authorization_endpoint, "https://mcp.desearch.ai/authorize");
            assert.equal(configured.token_endpoint, "https://mcp.desearch.ai/token");
            assert.equal(configured.registration_endpoint, "https://mcp.desearch.ai/register");
            assert.equal(configured.revocation_endpoint, "https://mcp.desearch.ai/revoke");
            const configuredResource = await (await fetch(`${origin}/api/oauth-protected-resource-mcp`)).json();
            assert.equal(configuredResource.resource, "https://mcp.desearch.ai/mcp");
            assert.equal(JSON.stringify(configuredResource).includes("/api/"), false);
        } finally {
            delete process.env.OAUTH_ISSUER;
        }

        const registered = await fetch(`${origin}/api/oauth-register`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
                redirect_uris: ["http://127.0.0.1:4312/callback"],
                client_name: "rewritten-path",
            }),
        });
        assert.equal(registered.status, 201);
        assert.equal(typeof (await registered.json()).client_id, "string");

        const authorize = await fetch(`${origin}/api/oauth-authorize`);
        assert.equal(authorize.status, 400);
        assert.match(await authorize.text(), /sign-in link is missing/);

        const token = await fetch(`${origin}/api/oauth-token`, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: "",
        });
        assert.equal(token.status, 400);
        assert.notEqual((await token.json()).error, undefined);
    });
});

test("vercel function entries serve both protected resource documents", async () => {
    const previousIssuer = process.env.OAUTH_ISSUER;
    process.env.OAUTH_ISSUER = "https://mcp.desearch.ai";
    try {
        const root = await protectedResource.fetch(
            new Request("https://mcp.desearch.ai/api/oauth-protected-resource")
        );
        assert.equal(root.status, 200);
        const body = await root.json();
        assert.equal(body.resource, "https://mcp.desearch.ai/mcp");
        assert.deepEqual(body.authorization_servers, ["https://mcp.desearch.ai"]);

        const nested = await protectedResourceMcp.fetch(
            new Request("https://example.vercel.app/api/oauth-protected-resource-mcp", {
                headers: { "x-forwarded-host": "evil.example", "x-forwarded-proto": "http" },
            })
        );
        const nestedBody = await nested.json();
        assert.equal(nestedBody.resource, "https://mcp.desearch.ai/mcp");
        assert.equal(JSON.stringify(nestedBody).includes("evil.example"), false);
    } finally {
        restoreEnv("OAUTH_ISSUER", previousIssuer);
    }
});

test("issuer ignores X-Forwarded-Host", async () => {
    await withServer(async (server) => {
        const origin = `http://127.0.0.1:${server.port}`;
        const response = await fetch(`${origin}/.well-known/oauth-authorization-server`, {
            headers: { "x-forwarded-host": "evil.example", "x-forwarded-proto": "https" },
        });
        assert.equal(response.status, 200);
        const metadata = await response.json();
        assert.equal(metadata.issuer, origin);
        assert.equal(metadata.authorization_endpoint, `${origin}/authorize`);
        assert.equal(JSON.stringify(metadata).includes("evil.example"), false);

        const resourceDoc = await fetch(`${origin}/.well-known/oauth-protected-resource/mcp`, {
            headers: { "x-forwarded-host": "evil.example" },
        });
        const resource = await resourceDoc.json();
        assert.equal(resource.resource, `${origin}/mcp`);
        assert.equal(JSON.stringify(resource).includes("evil.example"), false);
    });
});

test("production refuses a missing issuer and the in-memory store", async () => {
    const previousNode = process.env.NODE_ENV;
    const previousVercel = process.env.VERCEL;
    const previousIssuer = process.env.OAUTH_ISSUER;
    const previousResource = process.env.OAUTH_RESOURCE;
    const previousStore = process.env.OAUTH_STORE;
    if (process.env.NODE_ENV !== "production") {
        resetOAuthForTests();
    }
    delete process.env.OAUTH_ISSUER;
    delete process.env.OAUTH_RESOURCE;
    delete process.env.VERCEL;
    process.env.NODE_ENV = "production";
    process.env.OAUTH_STORE = "memory";
    const server = await startHttpServer({ host: "127.0.0.1", port: 0 });
    try {
        await assert.rejects(() => getOAuthStore(), /OAUTH_STORE must be redis/);
        const metadata = await fetch(
            `http://127.0.0.1:${server.port}/.well-known/oauth-authorization-server`,
            { headers: { "x-forwarded-host": "evil.example", "x-forwarded-proto": "https" } }
        );
        assert.equal(metadata.status, 500);
        assert.equal((await metadata.text()).includes("evil.example"), false);

        const denied = await fetch(`http://127.0.0.1:${server.port}/mcp`, {
            method: "POST",
            headers: { ...MCP_HEADERS, "x-forwarded-host": "evil.example" },
            body: JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "tools/call",
                params: { name: "search", arguments: { query: "x" } },
            }),
        });
        assert.equal(denied.status, 500);
        assert.equal((await denied.text()).includes("evil.example"), false);

        delete process.env.NODE_ENV;
        process.env.VERCEL = "1";
        await assert.rejects(() => getOAuthStore(), /OAUTH_STORE must be redis/);
        const vercelMetadata = await fetch(
            `http://127.0.0.1:${server.port}/.well-known/oauth-protected-resource`,
            { headers: { "x-forwarded-host": "evil.example" } }
        );
        assert.equal(vercelMetadata.status, 500);
        assert.equal((await vercelMetadata.text()).includes("evil.example"), false);

        process.env.OAUTH_ISSUER = "https://mcp.desearch.ai";
        const configured = await fetch(
            `http://127.0.0.1:${server.port}/.well-known/oauth-authorization-server`,
            { headers: { "x-forwarded-host": "evil.example", "x-forwarded-proto": "http" } }
        );
        assert.equal(configured.status, 200);
        const configuredBody = await configured.json();
        assert.equal(configuredBody.issuer, "https://mcp.desearch.ai");
        assert.equal(JSON.stringify(configuredBody).includes("evil.example"), false);
        await assert.rejects(() => getOAuthStore(), /OAUTH_STORE must be redis/);
    } finally {
        await server.close();
        restoreEnv("NODE_ENV", previousNode);
        restoreEnv("VERCEL", previousVercel);
        restoreEnv("OAUTH_ISSUER", previousIssuer);
        restoreEnv("OAUTH_RESOURCE", previousResource);
        restoreEnv("OAUTH_STORE", previousStore);
        if (process.env.NODE_ENV !== "production") {
            resetOAuthForTests();
        }
    }
});

test("a bad access token and a token for another resource are invalid_token", async () => {
    await withServer(async (server) => {
        const origin = `http://127.0.0.1:${server.port}`;
        const issued = await authorizeAndToken(server.port, "https://claude.ai/api/mcp/auth_callback");
        const callBody = JSON.stringify({
            jsonrpc: "2.0",
            id: 9,
            method: "tools/call",
            params: { name: "search", arguments: { query: "x" } },
        });
        const bad = await fetch(`${origin}/mcp`, {
            method: "POST",
            headers: { ...MCP_HEADERS, authorization: "Bearer dsoat_not-a-real-token" },
            body: callBody,
        });
        assert.equal(bad.status, 401);
        const badHeader = bad.headers.get("www-authenticate") ?? "";
        assert.match(badHeader, /error="invalid_token"/);
        assert.match(badHeader, /error_description="The access token is invalid or expired\."/);
        const badBody = await bad.json();
        assert.equal(badBody.result.isError, true);
        assert.match(badBody.result._meta["mcp/www_authenticate"][0], /error="invalid_token"/);

        process.env.OAUTH_RESOURCE = "https://other.example/mcp";
        const wrongAudience = await fetch(`${origin}/mcp`, {
            method: "POST",
            headers: { ...MCP_HEADERS, authorization: `Bearer ${issued.body.access_token}` },
            body: callBody,
        });
        assert.equal(wrongAudience.status, 401);
        assert.match(wrongAudience.headers.get("www-authenticate") ?? "", /error="invalid_token"/);
        const wrongBody = await wrongAudience.json();
        assert.match(wrongBody.result._meta["mcp/www_authenticate"][0], /error="invalid_token"/);
        delete process.env.OAUTH_RESOURCE;

        const restored = await fetch(`${origin}/mcp`, {
            method: "POST",
            headers: { ...MCP_HEADERS, authorization: `Bearer ${issued.body.access_token}` },
            body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
        });
        assert.equal(restored.status, 200);
    });
});

test("keyless tools/call returns the ChatGPT tool error and keeps HTTP 401", async () => {
    await withServer(async (server) => {
        const origin = `http://127.0.0.1:${server.port}`;
        const response = await fetch(`${origin}/mcp`, {
            method: "POST",
            headers: MCP_HEADERS,
            body: JSON.stringify({
                jsonrpc: "2.0",
                id: 4,
                method: "tools/call",
                params: { name: "search", arguments: { query: "should-not-run" } },
            }),
        });
        assert.equal(response.status, 401);
        const header = response.headers.get("www-authenticate") ?? "";
        assert.match(header, /resource_metadata=/);
        assert.equal(header.includes("error="), false);
        const body = await response.json();
        assert.equal(body.error, undefined);
        assert.equal(body.result.isError, true);
        assert.equal(body.id, 4);
        const challenge = body.result._meta["mcp/www_authenticate"][0];
        assert.match(challenge, /error="insufficient_scope"/);
        assert.match(challenge, /error_description="You need to login to continue"/);
        assert.match(challenge, new RegExp(`resource_metadata="${origin}/\\.well-known/oauth-protected-resource/mcp"`));
    });
});

test("strict mode requires auth on initialize and leaves tools/list public", async () => {
    await withServer(async (server) => {
        const origin = `http://127.0.0.1:${server.port}`;
        const initialize = {
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
                protocolVersion: "2025-03-26",
                capabilities: {},
                clientInfo: { name: "strict", version: "0.0.1" },
            },
        };
        const open = await fetch(`${origin}/mcp`, {
            method: "POST",
            headers: MCP_HEADERS,
            body: JSON.stringify(initialize),
        });
        assert.equal(open.status, 200);
        assert.equal(open.headers.get("www-authenticate"), null);

        process.env.OAUTH_REQUIRE_AUTH_ON_INITIALIZE = "true";
        try {
            const closed = await fetch(`${origin}/mcp`, {
                method: "POST",
                headers: MCP_HEADERS,
                body: JSON.stringify(initialize),
            });
            assert.equal(closed.status, 401);
            assert.match(
                closed.headers.get("www-authenticate") ?? "",
                new RegExp(`resource_metadata="${origin}/\\.well-known/oauth-protected-resource/mcp"`)
            );
            const tools = await fetch(`${origin}/mcp`, {
                method: "POST",
                headers: MCP_HEADERS,
                body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
            });
            assert.equal(tools.status, 200);
        } finally {
            delete process.env.OAUTH_REQUIRE_AUTH_ON_INITIALIZE;
        }

        const openAgain = await fetch(`${origin}/mcp`, {
            method: "POST",
            headers: MCP_HEADERS,
            body: JSON.stringify(initialize),
        });
        assert.equal(openAgain.status, 200);
    });
});

// The names the editors send in initialize's clientInfo: VS Code 1.149.0 (product nameLong),
// Cursor 3.31.15 (its editor MCP client, and its agents).
function initializeFrom(name, id = 1) {
    return {
        jsonrpc: "2.0",
        id,
        method: "initialize",
        params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            ...(name === undefined ? {} : { clientInfo: { name, version: "1.0.0" } }),
        },
    };
}

test("Cursor and VS Code get the sign-in challenge on a keyless initialize", async () => {
    await withServer(async (server) => {
        const origin = `http://127.0.0.1:${server.port}`;
        const names = [
            "Visual Studio Code",
            "Visual Studio Code - Insiders",
            "cursor-vscode",
            "Cursor",
            " CURSOR-VSCODE ",
        ];
        for (const name of names) {
            const response = await fetch(`${origin}/mcp`, {
                method: "POST",
                headers: MCP_HEADERS,
                body: JSON.stringify(initializeFrom(name)),
            });
            assert.equal(response.status, 401, name);
            const header = response.headers.get("www-authenticate") ?? "";
            assert.match(
                header,
                new RegExp(`resource_metadata="${origin}/\\.well-known/oauth-protected-resource/mcp"`),
                name
            );
            assert.equal(header.includes("error="), false, name);
            assert.equal((await response.json()).error.code, -32001, name);
        }

        const batched = await fetch(`${origin}/mcp`, {
            method: "POST",
            headers: MCP_HEADERS,
            body: JSON.stringify([initializeFrom("cursor-vscode"), { jsonrpc: "2.0", method: "notifications/initialized" }]),
        });
        assert.equal(batched.status, 401);
        assert.match(batched.headers.get("www-authenticate") ?? "", /resource_metadata=/);
    });
});

test("other keyless clients keep the public initialize and tools/list", async () => {
    await withServer(async (server) => {
        const origin = `http://127.0.0.1:${server.port}`;
        for (const name of ["Claude", "claude-code", "codex-mcp-client", "openai-mcp", "Visual Studio Code Extension", "Cursor Agent"]) {
            const response = await fetch(`${origin}/mcp`, {
                method: "POST",
                headers: MCP_HEADERS,
                body: JSON.stringify(initializeFrom(name)),
            });
            assert.equal(response.status, 200, name);
            assert.equal(response.headers.get("www-authenticate"), null, name);
            assert.equal((await response.json()).result.serverInfo.name, "Desearch", name);
        }
        // No clientInfo at all: the SDK answers its own validation error, as before; no sign-in challenge.
        const nameless = await fetch(`${origin}/mcp`, {
            method: "POST",
            headers: MCP_HEADERS,
            body: JSON.stringify(initializeFrom(undefined)),
        });
        assert.equal(nameless.status, 200);
        assert.equal(nameless.headers.get("www-authenticate"), null);
        const tools = await fetch(`${origin}/mcp`, {
            method: "POST",
            headers: MCP_HEADERS,
            body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
        });
        assert.equal(tools.status, 200);
        assert.equal((await tools.json()).result.tools.length, 52);
    });
});

test("Cursor and VS Code connect as before with an API key or an access token", async () => {
    await withServer(async (server) => {
        const origin = `http://127.0.0.1:${server.port}`;
        const issued = await authorizeAndToken(server.port, "https://vscode.dev/redirect");
        const credentials = [
            { authorization: `Bearer ${API_KEY}` },
            { "x-api-key": API_KEY },
            { authorization: `Bearer ${issued.body.access_token}` },
        ];
        for (const name of ["Visual Studio Code", "cursor-vscode"]) {
            for (const credential of credentials) {
                const label = `${name} ${Object.keys(credential)[0]}`;
                const response = await fetch(`${origin}/mcp`, {
                    method: "POST",
                    headers: { ...MCP_HEADERS, ...credential },
                    body: JSON.stringify(initializeFrom(name)),
                });
                assert.equal(response.status, 200, label);
                assert.equal((await response.json()).result.serverInfo.name, "Desearch", label);
            }
        }

        // The MCP SDK client, named as VS Code: refused without a credential, connected with one.
        const keyless = new Client({ name: "Visual Studio Code", version: "1.149.0" });
        await assert.rejects(keyless.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`))));
        const signedIn = new Client({ name: "Visual Studio Code", version: "1.149.0" });
        await signedIn.connect(
            new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
                requestInit: { headers: { authorization: `Bearer ${issued.body.access_token}` } },
            })
        );
        try {
            assert.equal((await signedIn.listTools()).tools.length, 52);
        } finally {
            await signedIn.close();
        }
    });
});

test("authorize POST rejects a cross-site Origin or Referer", async () => {
    await withServer(async (server) => {
        const origin = `http://127.0.0.1:${server.port}`;
        const redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect";
        const client = await register(server.port, redirectUri);
        const { challenge } = pkce();
        const fields = {
            response_type: "code",
            client_id: client.client_id,
            redirect_uri: redirectUri,
            code_challenge: challenge,
            code_challenge_method: "S256",
            state: "csrf-state",
            resource: `${origin}/mcp`,
            api_key: API_KEY,
            decision: "allow",
        };
        const post = (headers) =>
            fetch(`${origin}/authorize`, {
                method: "POST",
                redirect: "manual",
                headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
                body: new URLSearchParams(fields),
            });

        const crossSite = await post({ origin: "https://evil.example", "sec-fetch-site": "cross-site" });
        assert.equal(crossSite.status, 400);
        assert.equal(crossSite.headers.get("location"), null);
        assert.equal((await crossSite.text()).includes(API_KEY), false);

        const evilOrigin = await post({ origin: "https://evil.example" });
        assert.equal(evilOrigin.status, 400);
        assert.equal(evilOrigin.headers.get("location"), null);

        const evilReferer = await post({ referer: "https://evil.example/phish" });
        assert.equal(evilReferer.status, 400);
        assert.equal(evilReferer.headers.get("location"), null);

        const missing = await fetch(`${origin}/authorize`, {
            method: "POST",
            redirect: "manual",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams(fields),
        });
        assert.equal(missing.status, 403);
        assert.equal(missing.headers.get("location"), null);
        assert.equal((await missing.text()).includes(API_KEY), false);

        const sameSite = await post({ "sec-fetch-site": "same-site" });
        assert.equal(sameSite.status, 400);
        assert.equal(sameSite.headers.get("location"), null);

        const foreignWithSameOrigin = await post({
            origin: "https://evil.example",
            "sec-fetch-site": "same-origin",
        });
        assert.equal(foreignWithSameOrigin.status, 400);
        assert.equal(foreignWithSameOrigin.headers.get("location"), null);

        const nullOriginAlone = await post({ origin: "null" });
        assert.equal(nullOriginAlone.status, 403);
        assert.equal(nullOriginAlone.headers.get("location"), null);

        const sameOrigin = await post({ origin });
        assert.equal(sameOrigin.status, 302);
        const location = new URL(sameOrigin.headers.get("location"));
        assert.equal(location.searchParams.get("state"), "csrf-state");
        assert.ok(location.searchParams.get("code"));

        const sameReferer = await post({ referer: `${origin}/authorize` });
        assert.equal(sameReferer.status, 302);

        const sameFetchSite = await post({ "sec-fetch-site": "same-origin" });
        assert.equal(sameFetchSite.status, 302);

        const nullOriginSameSite = await post({ origin: "null", "sec-fetch-site": "same-origin" });
        assert.equal(nullOriginSameSite.status, 302);
    });
});

const APPS_SCRIPT_CALLBACK =
    "https://script.google.com/macros/d/1q3nQZY0VanjPTREexH3qUWIKQd4Ghd7_yFb5ElZ8YXiWolagOSlk2j-1/usercallback";

test("Workspace add-on Apps Script callback is allowed for its exact script ID only", async () => {
    const previous = process.env.OAUTH_REGISTER_RATE_LIMIT;
    process.env.OAUTH_REGISTER_RATE_LIMIT = "100";
    try {
        await withServer(async (server) => {
            const origin = `http://127.0.0.1:${server.port}`;
            const client = await register(server.port, APPS_SCRIPT_CALLBACK);
            assert.equal(client.token_endpoint_auth_method, "none");
            assert.deepEqual(client.redirect_uris, [APPS_SCRIPT_CALLBACK]);

            const { challenge } = pkce();
            const authorizeUrl = (redirectUri) => {
                const url = new URL(`${origin}/authorize`);
                url.search = new URLSearchParams({
                    response_type: "code",
                    client_id: client.client_id,
                    redirect_uri: redirectUri,
                    code_challenge: challenge,
                    code_challenge_method: "S256",
                    state: "apps-script",
                    resource: `${origin}/mcp`,
                }).toString();
                return url;
            };
            const page = await fetch(authorizeUrl(APPS_SCRIPT_CALLBACK));
            assert.equal(page.status, 200);
            assert.match(
                page.headers.get("content-security-policy") ?? "",
                /form-action 'self' https:\/\/script\.google\.com(?:;|$)/
            );
            await page.text();

            const scriptPath = "/macros/d/1q3nQZY0VanjPTREexH3qUWIKQd4Ghd7_yFb5ElZ8YXiWolagOSlk2j-1/usercallback";
            const rejected = [
                "https://script.google.com/macros/d/1AnotherScriptIdAnotherScriptIdAnotherScriptId0/usercallback",
                "https://script.google.com/macros/d/1q3nQZY0VanjPTREexH3qUWIKQd4Ghd7_yFb5ElZ8YXiWolagOSlk2j-2/usercallback",
                "https://script.google.com/macros/d/1Q3NQZY0VANJPTREEXH3QUWIKQD4GHD7_YFB5ELZ8YXIWOLAGOSLK2J-1/usercallback",
                `${APPS_SCRIPT_CALLBACK}?x=1`,
                `${APPS_SCRIPT_CALLBACK}#frag`,
                `${APPS_SCRIPT_CALLBACK}/`,
                `http://script.google.com${scriptPath}`,
                `https://script.google.com.evil.example${scriptPath}`,
                `https://evil.example${scriptPath}`,
                `https://script.googleusercontent.com${scriptPath}`,
            ];
            for (const redirectUri of rejected) {
                const response = await fetch(`${origin}/register`, {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({ redirect_uris: [redirectUri], client_name: "probe" }),
                });
                assert.equal(response.status, 400, redirectUri);
                assert.equal((await response.json()).error, "invalid_redirect_uri", redirectUri);

                const authorize = await fetch(authorizeUrl(redirectUri));
                assert.equal(authorize.status, 400, redirectUri);
                await authorize.text();
            }
        });
    } finally {
        restoreEnv("OAUTH_REGISTER_RATE_LIMIT", previous);
    }
});

const MCPBUNDLES_CALLBACK = "https://api.mcpbundles.com/oauth/callback/desearch-60432bc8";
const MCPBUNDLES_OTHER_CALLBACK = "https://api.mcpbundles.com/oauth/callback/desearch-0a1b2c3d";
const MCPBUNDLES_PATH = "/oauth/callback/desearch-60432bc8";
const MCPBUNDLES_LISTING_CALLBACK = "https://api.mcpbundles.com/oauth/callback/mcp-desearch-mcp-32e439677b";
const MCPBUNDLES_LISTING_PATH = "/oauth/callback/mcp-desearch-mcp-32e439677b";
const MCPBUNDLES_REJECTED = [
    // Listing bundle: only the one exact URI is allowed.
    `${MCPBUNDLES_LISTING_CALLBACK}/`,
    `${MCPBUNDLES_LISTING_CALLBACK}?x=1`,
    `${MCPBUNDLES_LISTING_CALLBACK}?`,
    `${MCPBUNDLES_LISTING_CALLBACK}#frag`,
    "https://api.mcpbundles.com/oauth/callback/mcp-desearch-mcp-32e439677c",
    "https://api.mcpbundles.com/oauth/callback/mcp-desearch-mcp-32e439677",
    "https://api.mcpbundles.com/oauth/callback/mcp-desearch-mcp-32e439677bb",
    "https://api.mcpbundles.com/oauth/callback/MCP-desearch-mcp-32e439677b",
    "https://api.mcpbundles.com/oauth/callback/mcp-other-mcp-32e439677b",
    `${MCPBUNDLES_LISTING_CALLBACK}/extra`,
    `https://www.mcpbundles.com${MCPBUNDLES_LISTING_PATH}`,
    `https://mcpbundles.com${MCPBUNDLES_LISTING_PATH}`,
    `http://api.mcpbundles.com${MCPBUNDLES_LISTING_PATH}`,
    `https://api.mcpbundles.com:443${MCPBUNDLES_LISTING_PATH}`,
    `https://API.mcpbundles.com${MCPBUNDLES_LISTING_PATH}`,
    `https://evil.example${MCPBUNDLES_LISTING_PATH}`,
    "https://api.mcpbundles.com/oauth/callback/desearch-60432BC8",
    "https://api.mcpbundles.com/oauth/callback/DESEARCH-60432bc8",
    "https://api.mcpbundles.com/oauth/callback/desearch-60432bc",
    "https://api.mcpbundles.com/oauth/callback/desearch-60432bc8a",
    "https://api.mcpbundles.com/oauth/callback/desearch-60432bg8",
    "https://api.mcpbundles.com/oauth/callback/desearch-",
    "https://api.mcpbundles.com/oauth/callback/other-60432bc8",
    "https://api.mcpbundles.com/oauth/callback/",
    `${MCPBUNDLES_CALLBACK}/`,
    `${MCPBUNDLES_CALLBACK}/extra`,
    "https://api.mcpbundles.com/extra/oauth/callback/desearch-60432bc8",
    "https://api.mcpbundles.com/oauth/callback/x/../desearch-60432bc8",
    "https://api.mcpbundles.com/oauth/callback/desearch%2D60432bc8",
    `${MCPBUNDLES_CALLBACK}?x=1`,
    `${MCPBUNDLES_CALLBACK}?`,
    `${MCPBUNDLES_CALLBACK}#frag`,
    `${MCPBUNDLES_CALLBACK}#`,
    `https://www.mcpbundles.com${MCPBUNDLES_PATH}`,
    `https://mcpbundles.com${MCPBUNDLES_PATH}`,
    `https://api.mcpbundles.com.evil.com${MCPBUNDLES_PATH}`,
    `https://evil.api.mcpbundles.com${MCPBUNDLES_PATH}`,
    `https://API.mcpbundles.com${MCPBUNDLES_PATH}`,
    `http://api.mcpbundles.com${MCPBUNDLES_PATH}`,
    `https://api.mcpbundles.com:8443${MCPBUNDLES_PATH}`,
    `https://api.mcpbundles.com:443${MCPBUNDLES_PATH}`,
    `https://user@api.mcpbundles.com${MCPBUNDLES_PATH}`,
    `https://evil.example${MCPBUNDLES_PATH}`,
];

function captureWarnings() {
    const lines = [];
    const originalWarn = console.warn;
    console.warn = (message) => {
        lines.push(String(message));
    };
    return {
        lines,
        rejectLogs: () =>
            lines
                .filter((line) => line.includes("oauth_redirect_rejected"))
                .map((line) => JSON.parse(line)),
        restore: () => {
            console.warn = originalWarn;
        },
    };
}

test("MCPBundles callback rule accepts any lower-case 8-hex desearch id and the listing bundle URI on api.mcpbundles.com", async () => {
    const previous = process.env.OAUTH_REGISTER_RATE_LIMIT;
    process.env.OAUTH_REGISTER_RATE_LIMIT = "100";
    const warnings = captureWarnings();
    try {
        await withServer(async (server) => {
            const origin = `http://127.0.0.1:${server.port}`;
            const { challenge } = pkce();
            const authorizeUrl = (clientId, redirectUri) => {
                const url = new URL(`${origin}/authorize`);
                url.search = new URLSearchParams({
                    response_type: "code",
                    client_id: clientId,
                    redirect_uri: redirectUri,
                    code_challenge: challenge,
                    code_challenge_method: "S256",
                    state: "mcpbundles",
                    resource: `${origin}/mcp`,
                }).toString();
                return url;
            };

            for (const callback of [MCPBUNDLES_CALLBACK, MCPBUNDLES_OTHER_CALLBACK, MCPBUNDLES_LISTING_CALLBACK]) {
                const client = await register(server.port, callback);
                assert.equal(client.token_endpoint_auth_method, "none");
                assert.deepEqual(client.redirect_uris, [callback]);
                const page = await fetch(authorizeUrl(client.client_id, callback));
                assert.equal(page.status, 200, callback);
                assert.match(
                    page.headers.get("content-security-policy") ?? "",
                    /form-action 'self' https:\/\/api\.mcpbundles\.com https:\/\/www\.mcpbundles\.com(?:;|$)/
                );
                await page.text();
            }
            assert.deepEqual(warnings.rejectLogs(), []);

            // A client registered for one id cannot use another allowed id:
            // the callback at /authorize must equal the registered one.
            const client = await register(server.port, MCPBUNDLES_CALLBACK);
            const crossed = await fetch(authorizeUrl(client.client_id, MCPBUNDLES_OTHER_CALLBACK));
            assert.equal(crossed.status, 400);
            assert.match(await crossed.text(), /not registered for that callback/);
            assert.deepEqual(warnings.rejectLogs(), [
                {
                    event: "oauth_redirect_rejected",
                    stage: "authorize",
                    reason: "not_registered",
                    rejected: [MCPBUNDLES_OTHER_CALLBACK],
                },
            ]);
        });
    } finally {
        warnings.restore();
        restoreEnv("OAUTH_REGISTER_RATE_LIMIT", previous);
    }
});

test("MCPBundles callback rule rejects every other shape at /register and /authorize", async () => {
    const previous = process.env.OAUTH_REGISTER_RATE_LIMIT;
    process.env.OAUTH_REGISTER_RATE_LIMIT = "200";
    try {
        await withServer(async (server) => {
            const origin = `http://127.0.0.1:${server.port}`;
            const client = await register(server.port, MCPBUNDLES_CALLBACK);
            const { challenge } = pkce();
            for (const redirectUri of MCPBUNDLES_REJECTED) {
                const response = await fetch(`${origin}/register`, {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({ redirect_uris: [redirectUri], client_name: "probe" }),
                });
                assert.equal(response.status, 400, redirectUri);
                assert.equal((await response.json()).error, "invalid_redirect_uri", redirectUri);

                const url = new URL(`${origin}/authorize`);
                url.search = new URLSearchParams({
                    response_type: "code",
                    client_id: client.client_id,
                    redirect_uri: redirectUri,
                    code_challenge: challenge,
                    code_challenge_method: "S256",
                    state: "mcpbundles",
                    resource: `${origin}/mcp`,
                }).toString();
                const authorize = await fetch(url);
                assert.equal(authorize.status, 400, redirectUri);
                await authorize.text();
            }
        });
    } finally {
        restoreEnv("OAUTH_REGISTER_RATE_LIMIT", previous);
    }
});

test("rejected callbacks are logged with origin and path only", async () => {
    const previous = process.env.OAUTH_REGISTER_RATE_LIMIT;
    process.env.OAUTH_REGISTER_RATE_LIMIT = "100";
    const warnings = captureWarnings();
    try {
        await withServer(async (server) => {
            const origin = `http://127.0.0.1:${server.port}`;
            const register400 = await fetch(`${origin}/register`, {
                method: "POST",
                headers: { "content-type": "application/json", "user-agent": "probe-agent/1.0" },
                body: JSON.stringify({
                    redirect_uris: [
                        MCPBUNDLES_CALLBACK,
                        "https://user:pw@new-directory.example/oauth/cb/abc123?token=SECRET_Q&state=SECRET_S#SECRET_F",
                        42,
                    ],
                    client_name: "SECRET_NAME",
                    software_id: "SECRET_SOFTWARE",
                }),
            });
            assert.equal(register400.status, 400);
            assert.equal((await register400.json()).error, "invalid_redirect_uri");

            const client = await register(server.port, MCPBUNDLES_CALLBACK);
            const url = new URL(`${origin}/authorize`);
            url.search = new URLSearchParams({
                response_type: "code",
                client_id: client.client_id,
                redirect_uri: "https://api.mcpbundles.com/oauth/callback/desearch-60432bc8/x?code=SECRET_Q",
                code_challenge: pkce().challenge,
                code_challenge_method: "S256",
                state: "SECRET_STATE",
                resource: `${origin}/mcp`,
            }).toString();
            const authorize400 = await fetch(url);
            assert.equal(authorize400.status, 400);
            await authorize400.text();

            const unknownClient = new URL(url);
            unknownClient.searchParams.set("client_id", "SECRET_CLIENT");
            unknownClient.searchParams.set("redirect_uri", MCPBUNDLES_OTHER_CALLBACK);
            const authorizeUnknown = await fetch(unknownClient);
            assert.equal(authorizeUnknown.status, 400);
            await authorizeUnknown.text();

            assert.deepEqual(warnings.rejectLogs(), [
                {
                    event: "oauth_redirect_rejected",
                    stage: "register",
                    reason: "not_allowed",
                    rejected: ["https://new-directory.example/oauth/cb/abc123", "<not a string>"],
                },
                {
                    event: "oauth_redirect_rejected",
                    stage: "authorize",
                    reason: "not_allowed",
                    rejected: ["https://api.mcpbundles.com/oauth/callback/desearch-60432bc8/x"],
                },
                {
                    event: "oauth_redirect_rejected",
                    stage: "authorize",
                    reason: "not_registered",
                    rejected: [MCPBUNDLES_OTHER_CALLBACK],
                },
            ]);
            const joined = warnings.lines.join("\n");
            for (const secret of [
                "SECRET_Q",
                "SECRET_S",
                "SECRET_F",
                "SECRET_NAME",
                "SECRET_SOFTWARE",
                "SECRET_STATE",
                "SECRET_CLIENT",
                client.client_id,
                "user:pw",
                "probe-agent",
            ]) {
                assert.equal(joined.includes(secret), false, secret);
            }
        });
    } finally {
        warnings.restore();
        restoreEnv("OAUTH_REGISTER_RATE_LIMIT", previous);
    }
});

test("callbacks that are not HTTP(S) URLs are logged as fixed markers, never raw text", async () => {
    const previous = process.env.OAUTH_REGISTER_RATE_LIMIT;
    process.env.OAUTH_REGISTER_RATE_LIMIT = "100";
    const warnings = captureWarnings();
    try {
        await withServer(async (server) => {
            const origin = `http://127.0.0.1:${server.port}`;
            const register400 = await fetch(`${origin}/register`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                    redirect_uris: [
                        "SECRET_RAW not a url",
                        "cursor://SECRET_HOST/cb?SECRET_Q",
                        "javascript:alert(SECRET_JS)",
                        "data:text/html,SECRET_DATA",
                        "https://",
                        null,
                    ],
                }),
            });
            assert.equal(register400.status, 400);
            assert.equal((await register400.json()).error, "invalid_redirect_uri");

            const client = await register(server.port, MCPBUNDLES_CALLBACK);
            for (const redirectUri of ["SECRET_RAW2 not a url", "mailto:SECRET_MAIL@example.com"]) {
                const url = new URL(`${origin}/authorize`);
                url.search = new URLSearchParams({
                    response_type: "code",
                    client_id: client.client_id,
                    redirect_uri: redirectUri,
                    code_challenge: pkce().challenge,
                    code_challenge_method: "S256",
                    state: "s",
                    resource: `${origin}/mcp`,
                }).toString();
                const response = await fetch(url);
                assert.equal(response.status, 400, redirectUri);
                await response.text();
            }

            assert.deepEqual(warnings.rejectLogs(), [
                {
                    event: "oauth_redirect_rejected",
                    stage: "register",
                    reason: "not_allowed",
                    rejected: [
                        "<unparsable>",
                        "<unsupported scheme>",
                        "<unsupported scheme>",
                        "<unsupported scheme>",
                        "<unparsable>",
                        "<not a string>",
                    ],
                },
                {
                    event: "oauth_redirect_rejected",
                    stage: "authorize",
                    reason: "not_allowed",
                    rejected: ["<unparsable>"],
                },
                {
                    event: "oauth_redirect_rejected",
                    stage: "authorize",
                    reason: "not_allowed",
                    rejected: ["<unsupported scheme>"],
                },
            ]);
            assert.equal(/SECRET_/.test(warnings.lines.join("\n")), false);
        });
    } finally {
        warnings.restore();
        restoreEnv("OAUTH_REGISTER_RATE_LIMIT", previous);
    }
});

test("early callback 400s at /register and /authorize write one bounded event each", async () => {
    const previous = process.env.OAUTH_REGISTER_RATE_LIMIT;
    process.env.OAUTH_REGISTER_RATE_LIMIT = "100";
    const warnings = captureWarnings();
    try {
        await withServer(async (server) => {
            const origin = `http://127.0.0.1:${server.port}`;
            const post = async (body) => {
                const response = await fetch(`${origin}/register`, {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify(body),
                });
                assert.equal(response.status, 400, JSON.stringify(body).slice(0, 80));
                assert.equal((await response.json()).error, "invalid_redirect_uri");
            };
            const allowedEleven = Array.from(
                { length: 11 },
                (_, i) => `https://api.mcpbundles.com/oauth/callback/desearch-0000000${i.toString(16)}`
            );
            const bad = "https://new-directory.example/oauth/cb?SECRET_Q=1";

            await post({ redirect_uris: [] });
            await post({ client_name: "SECRET_NAME" });
            await post({ redirect_uris: "SECRET_STRING" });
            await post({ redirect_uris: [...allowedEleven.slice(0, 10), bad] });
            await post({ redirect_uris: allowedEleven });

            const authorize = async (params) => {
                const url = new URL(`${origin}/authorize`);
                url.search = new URLSearchParams(params).toString();
                const response = await fetch(url);
                assert.equal(response.status, 400, JSON.stringify(params));
                assert.match(await response.text(), /missing a client or callback/);
            };
            await authorize({ response_type: "code", client_id: "SECRET_CLIENT", state: "SECRET_STATE" });
            await authorize({ response_type: "code", redirect_uri: `${MCPBUNDLES_CALLBACK}?SECRET_Q2=1` });

            const logs = warnings.rejectLogs();
            assert.deepEqual(logs, [
                { event: "oauth_redirect_rejected", stage: "register", reason: "missing", rejected: ["<none>"] },
                { event: "oauth_redirect_rejected", stage: "register", reason: "missing", rejected: ["<none>"] },
                { event: "oauth_redirect_rejected", stage: "register", reason: "missing", rejected: ["<none>"] },
                {
                    event: "oauth_redirect_rejected",
                    stage: "register",
                    reason: "too_many",
                    rejected: ["https://new-directory.example/oauth/cb", ...allowedEleven.slice(0, 9)],
                },
                {
                    event: "oauth_redirect_rejected",
                    stage: "register",
                    reason: "too_many",
                    rejected: allowedEleven.slice(0, 10),
                },
                { event: "oauth_redirect_rejected", stage: "authorize", reason: "missing", rejected: ["<none>"] },
                {
                    event: "oauth_redirect_rejected",
                    stage: "authorize",
                    reason: "not_registered",
                    rejected: [MCPBUNDLES_CALLBACK],
                },
            ]);
            assert.equal(/SECRET_/.test(warnings.lines.join("\n")), false);
        });
    } finally {
        warnings.restore();
        restoreEnv("OAUTH_REGISTER_RATE_LIMIT", previous);
    }
});

// The exact registration body of VS Code 1.149.0 (fetchDynamicRegistration in
// src/vs/base/common/oauth.ts): two hosted callbacks and two loopback ones.
const VSCODE_REDIRECT = "https://vscode.dev/redirect";
const VSCODE_INSIDERS_REDIRECT = "https://insiders.vscode.dev/redirect";
const VSCODE_REGISTRATION = {
    client_name: "Visual Studio Code",
    client_uri: "https://code.visualstudio.com",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    redirect_uris: [VSCODE_INSIDERS_REDIRECT, VSCODE_REDIRECT, "http://127.0.0.1/", "http://127.0.0.1:33418/"],
    token_endpoint_auth_method: "none",
    application_type: "native",
};

test("VS Code registers its four callbacks in one request; near misses stay rejected", async () => {
    const previous = process.env.OAUTH_REGISTER_RATE_LIMIT;
    process.env.OAUTH_REGISTER_RATE_LIMIT = "100";
    try {
        await withServer(async (server) => {
            const origin = `http://127.0.0.1:${server.port}`;
            const registerBody = (body) =>
                fetch(`${origin}/register`, {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify(body),
                });

            const registered = await registerBody(VSCODE_REGISTRATION);
            assert.equal(registered.status, 201);
            const client = await registered.json();
            assert.deepEqual(client.redirect_uris, VSCODE_REGISTRATION.redirect_uris);
            assert.equal(client.token_endpoint_auth_method, "none");

            const { challenge } = pkce();
            const authorizeUrl = (redirectUri, clientId = client.client_id) => {
                const url = new URL(`${origin}/authorize`);
                url.search = new URLSearchParams({
                    response_type: "code",
                    client_id: clientId,
                    redirect_uri: redirectUri,
                    code_challenge: challenge,
                    code_challenge_method: "S256",
                    state: "vscode",
                    resource: `${origin}/mcp`,
                }).toString();
                return url;
            };
            const formAction = (response) =>
                (response.headers.get("content-security-policy") ?? "")
                    .split(";")
                    .map((directive) => directive.trim())
                    .find((directive) => directive.startsWith("form-action "));

            // VS Code's hosted fallback: the page lets the redirect page hand on to the editor.
            for (const redirectUri of [VSCODE_REDIRECT, VSCODE_INSIDERS_REDIRECT]) {
                const page = await fetch(authorizeUrl(redirectUri));
                assert.equal(page.status, 200, redirectUri);
                assert.equal(
                    formAction(page),
                    `form-action 'self' ${new URL(redirectUri).origin} vscode: vscode-insiders:`,
                    redirectUri
                );
                await page.text();
            }
            // VS Code's usual desktop path: the loopback server on a port it picks.
            const loopback = await fetch(authorizeUrl("http://127.0.0.1:53127/"));
            assert.equal(loopback.status, 200);
            assert.equal(formAction(loopback), "form-action 'self' http://127.0.0.1:53127");
            assert.equal((await loopback.text()).includes("vscode:"), false);

            // One refused callback still fails the whole registration.
            const mixed = await registerBody({
                ...VSCODE_REGISTRATION,
                redirect_uris: [...VSCODE_REGISTRATION.redirect_uris, "https://www.vscode.dev/redirect"],
            });
            assert.equal(mixed.status, 400);
            assert.equal((await mixed.json()).error, "invalid_redirect_uri");

            const rejected = [
                "https://vscode.dev/redirect/x",
                "https://www.vscode.dev/redirect",
                "http://vscode.dev/redirect",
                "https://vscode.dev/redirect/",
                "https://vscode.dev/redirect?x=1",
                "https://vscode.dev/redirect#frag",
                "https://vscode.dev/Redirect",
                "https://vscode.dev:8443/redirect",
                "https://vscode.dev.evil.example/redirect",
                "https://evilvscode.dev/redirect",
                "https://insiders.vscode.dev/redirect/x",
                "https://insiders.vscode.dev.evil.example/redirect",
                "https://exploration.vscode.dev/redirect",
                "https://user@vscode.dev/redirect",
                "vscode://dynamicauthprovider/mcp.desearch.ai/authorize",
                "vscode-insiders://dynamicauthprovider/mcp.desearch.ai/authorize",
            ];
            for (const redirectUri of rejected) {
                const response = await registerBody({ ...VSCODE_REGISTRATION, redirect_uris: [redirectUri] });
                assert.equal(response.status, 400, redirectUri);
                assert.equal((await response.json()).error, "invalid_redirect_uri", redirectUri);

                const authorize = await fetch(authorizeUrl(redirectUri));
                assert.equal(authorize.status, 400, redirectUri);
                assert.equal(formAction(authorize), "form-action 'self'", redirectUri);
                await authorize.text();
            }
        });
    } finally {
        restoreEnv("OAUTH_REGISTER_RATE_LIMIT", previous);
    }
});

test("VS Code hosted callback completes code and token exchange", async () => {
    await withServer(async (server) => {
        const { body } = await authorizeAndToken(server.port, VSCODE_REDIRECT);
        assert.equal(body.token_type, "Bearer");
    });
});

// Cursor 3.31.15 (cursor-mcp extension): the first registration lists its hosted
// callback, a loopback one and its own scheme; after invalid_redirect_uri it
// registers its own scheme alone.
const CURSOR_CALLBACK = "cursor://anysphere.cursor-mcp/oauth/callback";
const CURSOR_FIRST_REGISTRATION = {
    redirect_uris: [
        "https://www.cursor.com/agents/mcp/oauth/callback",
        "http://localhost:8787/callback",
        CURSOR_CALLBACK,
    ],
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    client_name: "Cursor",
};
const CURSOR_RETRY_REGISTRATION = { ...CURSOR_FIRST_REGISTRATION, redirect_uris: [CURSOR_CALLBACK] };

test("Cursor registers its own-scheme callback on the retry and signs in with PKCE", async () => {
    const previous = process.env.OAUTH_REGISTER_RATE_LIMIT;
    process.env.OAUTH_REGISTER_RATE_LIMIT = "100";
    try {
        await withServer(async (server) => {
            const origin = `http://127.0.0.1:${server.port}`;
            const registerBody = (body) =>
                fetch(`${origin}/register`, {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify(body),
                });

            // Cursor's hosted callback is not on the list, so its first try still fails...
            const first = await registerBody(CURSOR_FIRST_REGISTRATION);
            assert.equal(first.status, 400);
            assert.equal((await first.json()).error, "invalid_redirect_uri");
            // ...and the retry with its own scheme alone succeeds.
            const retry = await registerBody(CURSOR_RETRY_REGISTRATION);
            assert.equal(retry.status, 201);
            const client = await retry.json();
            assert.deepEqual(client.redirect_uris, [CURSOR_CALLBACK]);
            assert.equal(client.token_endpoint_auth_method, "none");

            const { verifier, challenge } = pkce();
            const resource = `${origin}/mcp`;
            const fields = {
                response_type: "code",
                client_id: client.client_id,
                redirect_uri: CURSOR_CALLBACK,
                code_challenge: challenge,
                code_challenge_method: "S256",
                state: "cursor-state",
                scope: "mcp offline_access",
                resource,
            };
            const page = await fetch(`${origin}/authorize?${new URLSearchParams(fields)}`);
            assert.equal(page.status, 200);
            const directives = (page.headers.get("content-security-policy") ?? "")
                .split(";")
                .map((directive) => directive.trim());
            assert.equal(
                directives.find((directive) => directive.startsWith("form-action ")),
                "form-action 'self' cursor:"
            );
            const html = await page.text();
            assert.match(html, /<span class="host">Cursor<\/span>, an app on this computer/);
            assert.equal(html.includes('<span class="host">anysphere'), false);

            const submitted = await fetch(`${origin}/authorize`, {
                method: "POST",
                redirect: "manual",
                headers: { "content-type": "application/x-www-form-urlencoded", origin },
                body: new URLSearchParams({ ...fields, api_key: API_KEY, decision: "allow" }),
            });
            assert.equal(submitted.status, 302);
            const location = submitted.headers.get("location");
            assert.ok(location.startsWith(`${CURSOR_CALLBACK}?`), location);
            const params = new URL(location).searchParams;
            assert.equal(params.get("state"), "cursor-state");
            assert.equal(params.get("iss"), origin);
            assert.equal(location.includes(API_KEY), false);
            const code = params.get("code");
            assert.ok(code?.startsWith("dsoc_"));

            const exchange = (body) =>
                fetch(`${origin}/token`, {
                    method: "POST",
                    headers: { "content-type": "application/x-www-form-urlencoded" },
                    body: new URLSearchParams({
                        grant_type: "authorization_code",
                        code,
                        redirect_uri: CURSOR_CALLBACK,
                        client_id: client.client_id,
                        resource,
                        ...body,
                    }),
                });
            // Another app that caught the redirect has the code but not Cursor's verifier.
            const stolen = await exchange({ code_verifier: pkce().verifier });
            assert.equal(stolen.status, 400);
            assert.equal((await stolen.json()).error, "invalid_grant");
            // The code is single use: after a failed exchange it is gone, even for Cursor.
            const afterTheft = await exchange({ code_verifier: verifier });
            assert.equal(afterTheft.status, 400);

            // A fresh sign-in by Cursor itself completes.
            const second = await fetch(`${origin}/authorize`, {
                method: "POST",
                redirect: "manual",
                headers: { "content-type": "application/x-www-form-urlencoded", origin },
                body: new URLSearchParams({ ...fields, state: "cursor-state-2", api_key: API_KEY, decision: "allow" }),
            });
            assert.equal(second.status, 302);
            const secondCode = new URL(second.headers.get("location")).searchParams.get("code");
            const token = await fetch(`${origin}/token`, {
                method: "POST",
                headers: { "content-type": "application/x-www-form-urlencoded" },
                body: new URLSearchParams({
                    grant_type: "authorization_code",
                    code: secondCode,
                    redirect_uri: CURSOR_CALLBACK,
                    client_id: client.client_id,
                    code_verifier: verifier,
                    resource,
                }),
            });
            assert.equal(token.status, 200);
            assert.equal((await token.json()).token_type, "Bearer");

            // Without PKCE the request goes back to Cursor as an error, with no code.
            const noPkce = { ...fields };
            delete noPkce.code_challenge;
            delete noPkce.code_challenge_method;
            const refused = await fetch(`${origin}/authorize?${new URLSearchParams(noPkce)}`, { redirect: "manual" });
            assert.equal(refused.status, 302);
            const refusedAt = new URL(refused.headers.get("location"));
            assert.equal(refusedAt.searchParams.get("error"), "invalid_request");
            assert.equal(refusedAt.searchParams.get("code"), null);
        });
    } finally {
        restoreEnv("OAUTH_REGISTER_RATE_LIMIT", previous);
    }
});

test("only Cursor's exact own-scheme callback is allowed; near misses stay rejected", async () => {
    const previous = process.env.OAUTH_REGISTER_RATE_LIMIT;
    process.env.OAUTH_REGISTER_RATE_LIMIT = "100";
    try {
        await withServer(async (server) => {
            const origin = `http://127.0.0.1:${server.port}`;
            const client = await (
                await fetch(`${origin}/register`, {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify(CURSOR_RETRY_REGISTRATION),
                })
            ).json();
            const { challenge } = pkce();
            const rejected = [
                `${CURSOR_CALLBACK}/`,
                `${CURSOR_CALLBACK}?x=1`,
                `${CURSOR_CALLBACK}#frag`,
                `${CURSOR_CALLBACK}x`,
                ` ${CURSOR_CALLBACK}`,
                `${CURSOR_CALLBACK} `,
                "cursor://anysphere.cursor-mcp/oauth/return",
                "cursor://anysphere.cursor-mcp/OAUTH/callback",
                "CURSOR://anysphere.cursor-mcp/oauth/callback",
                "cursor://ANYSPHERE.cursor-mcp/oauth/callback",
                "cursor://anysphere.cursor-mcp:443/oauth/callback",
                "cursor://user@anysphere.cursor-mcp/oauth/callback",
                "cursor://anysphere.cursor-mcp.evil.example/oauth/callback",
                "cursor://evil.example/oauth/callback",
                "cursor:anysphere.cursor-mcp/oauth/callback",
                "cursor:///oauth/callback",
                "cursor-nightly://anysphere.cursor-mcp/oauth/callback",
                "vscode://anysphere.cursor-mcp/oauth/callback",
                "grokbot://mcp/oauth/callback",
                "https://anysphere.cursor-mcp/oauth/callback",
                "https://www.cursor.com/agents/mcp/oauth/callback",
                "https://www.cursor.com/bot/mcp/oauth/callback",
            ];
            for (const redirectUri of rejected) {
                const response = await fetch(`${origin}/register`, {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({ ...CURSOR_RETRY_REGISTRATION, redirect_uris: [redirectUri] }),
                });
                assert.equal(response.status, 400, redirectUri);
                assert.equal((await response.json()).error, "invalid_redirect_uri", redirectUri);

                const authorizeUrl = new URL(`${origin}/authorize`);
                authorizeUrl.search = new URLSearchParams({
                    response_type: "code",
                    client_id: client.client_id,
                    redirect_uri: redirectUri,
                    code_challenge: challenge,
                    code_challenge_method: "S256",
                    state: "cursor",
                    resource: `${origin}/mcp`,
                }).toString();
                const authorize = await fetch(authorizeUrl, { redirect: "manual" });
                assert.equal(authorize.status, 400, redirectUri);
                const csp = authorize.headers.get("content-security-policy") ?? "";
                assert.equal(csp.includes("cursor:"), false, redirectUri);
                await authorize.text();
            }
        });
    } finally {
        restoreEnv("OAUTH_REGISTER_RATE_LIMIT", previous);
    }
});

test("authorize CSP allows extra hops only for ChatGPT, MCPBundles and VS Code callbacks", async () => {
    await withServer(async (server) => {
        const origin = `http://127.0.0.1:${server.port}`;
        const { challenge } = pkce();
        const cases = [
            ["https://chatgpt.com/connector_platform_oauth_redirect", "https://chatgpt.com https://platform.openai.com"],
            ["https://chatgpt.com/connector/oauth/test-connector", "https://chatgpt.com https://platform.openai.com"],
            ["https://claude.ai/api/mcp/auth_callback", "https://claude.ai"],
            ["https://claude.com/api/mcp/auth_callback", "https://claude.com"],
            ["http://127.0.0.1:4312/callback", "http://127.0.0.1:4312"],
            [APPS_SCRIPT_CALLBACK, "https://script.google.com"],
            [MCPBUNDLES_CALLBACK, "https://api.mcpbundles.com https://www.mcpbundles.com"],
            [MCPBUNDLES_LISTING_CALLBACK, "https://api.mcpbundles.com https://www.mcpbundles.com"],
            [VSCODE_REDIRECT, "https://vscode.dev vscode: vscode-insiders:"],
            [VSCODE_INSIDERS_REDIRECT, "https://insiders.vscode.dev vscode: vscode-insiders:"],
        ];
        for (const [redirectUri, targets] of cases) {
            const client = await register(server.port, redirectUri);
            const authorizeUrl = new URL(`${origin}/authorize`);
            authorizeUrl.search = new URLSearchParams({
                response_type: "code",
                client_id: client.client_id,
                redirect_uri: redirectUri,
                code_challenge: challenge,
                code_challenge_method: "S256",
                state: "csp-state",
                resource: `${origin}/mcp`,
            }).toString();
            const page = await fetch(authorizeUrl);
            assert.equal(page.status, 200, redirectUri);
            const csp = page.headers.get("content-security-policy") ?? "";
            const directives = csp.split(";").map((directive) => directive.trim());
            assert.equal(
                directives.find((directive) => directive.startsWith("form-action ")),
                `form-action 'self' ${targets}`,
                redirectUri
            );
            assert.deepEqual(
                directives.filter((directive) => !directive.startsWith("form-action ")),
                ["default-src 'none'", "style-src 'unsafe-inline'", "base-uri 'none'", "frame-ancestors 'none'"]
            );
            if (new URL(redirectUri).hostname !== "chatgpt.com") {
                assert.equal(csp.includes("platform.openai.com"), false);
            }
            if (new URL(redirectUri).hostname !== "api.mcpbundles.com") {
                assert.equal(csp.includes("mcpbundles.com"), false);
            }
            if (!new URL(redirectUri).hostname.endsWith("vscode.dev")) {
                assert.equal(csp.includes("vscode"), false, redirectUri);
            }
            assert.equal(csp.includes("cursor:"), false, redirectUri);
            await page.text();
        }
    });
});

test("authorize CSP for an unlisted callback allows only 'self'", async () => {
    const warnings = captureWarnings();
    try {
        await withServer(async (server) => {
            const origin = `http://127.0.0.1:${server.port}`;
            const { challenge } = pkce();
            for (const redirectUri of [
                "https://www.mcpbundles.com/oauth/callback/desearch-60432bc8",
                "https://platform.openai.com/callback",
                "https://evil.example/callback",
            ]) {
                const authorizeUrl = new URL(`${origin}/authorize`);
                authorizeUrl.search = new URLSearchParams({
                    response_type: "code",
                    client_id: "unlisted-client",
                    redirect_uri: redirectUri,
                    code_challenge: challenge,
                    code_challenge_method: "S256",
                    state: "csp-state",
                    resource: `${origin}/mcp`,
                }).toString();
                const page = await fetch(authorizeUrl);
                assert.equal(page.status, 400, redirectUri);
                assert.match(await page.text(), /This callback URL is not allowed/);
                const directives = (page.headers.get("content-security-policy") ?? "")
                    .split(";")
                    .map((directive) => directive.trim());
                assert.equal(
                    directives.find((directive) => directive.startsWith("form-action ")),
                    "form-action 'self'",
                    redirectUri
                );
            }
        });
    } finally {
        warnings.restore();
    }
});

test("browser authorize form posts parsed fields with Origin null", async () => {
    await withServer(async (server) => {
        const origin = `http://127.0.0.1:${server.port}`;
        const redirectUri = "https://claude.ai/api/mcp/auth_callback";
        const client = await register(server.port, redirectUri);
        const { challenge } = pkce();
        const state = "state&1";
        const resource = `${origin}/mcp`;
        const scope = "mcp offline_access";
        const authorizeUrl = new URL(`${origin}/authorize`);
        authorizeUrl.searchParams.set("response_type", "code");
        authorizeUrl.searchParams.set("client_id", client.client_id);
        authorizeUrl.searchParams.set("redirect_uri", redirectUri);
        authorizeUrl.searchParams.set("code_challenge", challenge);
        authorizeUrl.searchParams.set("code_challenge_method", "S256");
        authorizeUrl.searchParams.set("state", state);
        authorizeUrl.searchParams.set("scope", scope);
        authorizeUrl.searchParams.set("resource", resource);

        const page = await fetch(authorizeUrl);
        assert.equal(page.status, 200);
        assert.equal(page.headers.get("referrer-policy"), "same-origin");
        const csp = page.headers.get("content-security-policy") ?? "";
        assert.match(csp, /form-action 'self' https:\/\/claude\.ai(?:;|$)/);
        const html = await page.text();
        assert.match(html, /<meta name="referrer" content="same-origin">/);
        assert.equal(html.includes("no-referrer"), false);
        assert.match(html, /<form method="post" action="\/authorize"/);
        const fields = hiddenFormFields(html);
        assert.deepEqual(fields, {
            response_type: "code",
            client_id: client.client_id,
            redirect_uri: redirectUri,
            state,
            code_challenge: challenge,
            code_challenge_method: "S256",
            resource,
            scope,
        });

        const submitted = await fetch(`${origin}/authorize`, {
            method: "POST",
            redirect: "manual",
            headers: {
                "content-type": "application/x-www-form-urlencoded",
                origin: "null",
                "sec-fetch-site": "same-origin",
            },
            body: new URLSearchParams({
                ...fields,
                api_key: API_KEY,
                decision: "allow",
            }),
        });
        assert.equal(submitted.status, 302);
        const location = new URL(submitted.headers.get("location"));
        assert.equal(`${location.origin}${location.pathname}`, redirectUri);
        assert.equal(location.searchParams.get("state"), state);
        assert.equal(location.searchParams.get("iss"), origin);
        assert.ok(location.searchParams.get("code"));
        assert.equal(location.searchParams.get("error"), null);

        const loopback = "http://127.0.0.1:4312/callback";
        const loopClient = await register(server.port, loopback);
        const loopUrl = new URL(`${origin}/authorize`);
        loopUrl.searchParams.set("response_type", "code");
        loopUrl.searchParams.set("client_id", loopClient.client_id);
        loopUrl.searchParams.set("redirect_uri", loopback);
        loopUrl.searchParams.set("code_challenge", challenge);
        loopUrl.searchParams.set("code_challenge_method", "S256");
        loopUrl.searchParams.set("state", "loop");
        loopUrl.searchParams.set("resource", resource);
        const loopPage = await fetch(loopUrl);
        assert.equal(loopPage.status, 200);
        const loopCsp = loopPage.headers.get("content-security-policy") ?? "";
        assert.match(loopCsp, /form-action 'self' http:\/\/127\.0\.0\.1:4312(?:;|$)/);
    });
});

test("replaying an authorization code revokes tokens already issued", async () => {
    await withServer(async (server) => {
        const origin = `http://127.0.0.1:${server.port}`;
        const redirectUri = "https://claude.com/api/mcp/auth_callback";
        const issued = await authorizeAndToken(server.port, redirectUri);
        const replay = await fetch(`${origin}/token`, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
                grant_type: "authorization_code",
                code: issued.code,
                redirect_uri: redirectUri,
                client_id: issued.client.client_id,
                code_verifier: issued.verifier,
                resource: issued.resource,
            }),
        });
        assert.equal(replay.status, 400);
        assert.equal((await replay.json()).error, "invalid_grant");

        const revoked = await fetch(`${origin}/mcp`, {
            method: "POST",
            headers: { ...MCP_HEADERS, authorization: `Bearer ${issued.body.access_token}` },
            body: JSON.stringify({
                jsonrpc: "2.0",
                id: 6,
                method: "tools/call",
                params: { name: "search", arguments: { query: "x" } },
            }),
        });
        assert.equal(revoked.status, 401);
        assert.match(revoked.headers.get("www-authenticate") ?? "", /error="invalid_token"/);
    });
});

test("concurrent refresh of one token cannot both succeed", async () => {
    await withServer(async (server) => {
        const issued = await authorizeAndToken(server.port, "https://claude.ai/api/mcp/auth_callback");
        const store = await getOAuthStore();
        const options = {
            clientId: issued.client.client_id,
            canonicalResource: issued.resource,
            presentedResource: null,
        };
        const [first, second] = await Promise.all([
            store.rotateRefresh(issued.body.refresh_token, options),
            store.rotateRefresh(issued.body.refresh_token, options),
        ]);
        const winners = [first, second].filter((result) => result.ok);
        assert.ok(winners.length <= 1);
        for (const winner of winners) {
            assert.equal(await store.getAccess(winner.accessToken), null);
            const follow = await store.rotateRefresh(winner.refreshToken, options);
            assert.equal(follow.ok, false);
        }
        assert.equal(await store.getAccess(issued.body.access_token), null);
        const again = await store.rotateRefresh(issued.body.refresh_token, options);
        assert.equal(again.ok, false);
    });
});

test("every tools/list entry carries oauth securitySchemes", async () => {
    await withServer(async (server) => {
        const origin = `http://127.0.0.1:${server.port}`;
        const expected = [{ type: "oauth2", scopes: ["mcp"] }];
        const listed = await fetch(`${origin}/mcp`, {
            method: "POST",
            headers: MCP_HEADERS,
            body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
        });
        assert.equal(listed.status, 200);
        const tools = (await listed.json()).result.tools;
        assert.equal(tools.length, 52);
        for (const tool of tools) {
            assert.deepEqual(tool.securitySchemes, expected, tool.name);
            assert.deepEqual(tool._meta.securitySchemes, expected, tool.name);
        }

        const transport = new StreamableHTTPClientTransport(new URL(`${origin}/mcp`));
        const client = new Client({ name: "security-schemes", version: "0.0.1" });
        try {
            await client.connect(transport);
            const viaSdk = await client.listTools();
            assert.equal(viaSdk.tools.length, tools.length);
            for (const tool of viaSdk.tools) {
                assert.deepEqual(tool._meta.securitySchemes, expected, tool.name);
            }
        } finally {
            await client.close();
        }
    });
});

test("register and authorize key checks return 429 after the per-IP limit", async () => {
    const previous = {
        registerLimit: process.env.OAUTH_REGISTER_RATE_LIMIT,
        registerWindow: process.env.OAUTH_REGISTER_RATE_WINDOW_SEC,
        authorizeLimit: process.env.OAUTH_AUTHORIZE_RATE_LIMIT,
        authorizeWindow: process.env.OAUTH_AUTHORIZE_RATE_WINDOW_SEC,
    };
    process.env.OAUTH_REGISTER_RATE_LIMIT = "2";
    process.env.OAUTH_REGISTER_RATE_WINDOW_SEC = "3600";
    process.env.OAUTH_AUTHORIZE_RATE_LIMIT = "2";
    process.env.OAUTH_AUTHORIZE_RATE_WINDOW_SEC = "600";
    try {
        await withServer(async (server) => {
            const origin = `http://127.0.0.1:${server.port}`;
            const redirectUri = "https://claude.ai/api/mcp/auth_callback";
            const postRegister = (headers = {}) =>
                fetch(`${origin}/register`, {
                    method: "POST",
                    headers: { "content-type": "application/json", ...headers },
                    body: JSON.stringify({ redirect_uris: [redirectUri], client_name: "limit" }),
                });
            const first = await postRegister();
            assert.equal(first.status, 201);
            const client = await first.json();
            assert.equal((await postRegister()).status, 201);
            const limited = await postRegister({ "x-forwarded-for": "203.0.113.50, 10.0.0.4" });
            assert.equal(limited.status, 429);
            const retryAfter = Number(limited.headers.get("retry-after"));
            assert.equal(Number.isInteger(retryAfter), true);
            assert.ok(retryAfter >= 1 && retryAfter <= 3600);
            const payload = await limited.json();
            assert.equal(payload.error, "temporarily_unavailable");
            assert.equal(JSON.stringify(payload).includes("203.0.113.50"), false);

            let checks = 0;
            setApiKeyCheckerForTests(async (apiKey) => {
                checks += 1;
                assert.equal(apiKey, API_KEY);
                return { ok: true };
            });
            const { challenge } = pkce();
            const fields = {
                response_type: "code",
                client_id: client.client_id,
                redirect_uri: redirectUri,
                code_challenge: challenge,
                code_challenge_method: "S256",
                state: "rate-state",
                resource: `${origin}/mcp`,
                api_key: API_KEY,
                decision: "allow",
            };
            const postAuthorize = (headers = {}) =>
                fetch(`${origin}/authorize`, {
                    method: "POST",
                    redirect: "manual",
                    headers: {
                        "content-type": "application/x-www-form-urlencoded",
                        origin,
                        ...headers,
                    },
                    body: new URLSearchParams(fields),
                });
            assert.equal((await postAuthorize()).status, 302);
            assert.equal((await postAuthorize()).status, 302);
            const slowed = await postAuthorize({ "x-forwarded-for": "198.51.100.20" });
            assert.equal(slowed.status, 429);
            const authorizeRetry = Number(slowed.headers.get("retry-after"));
            assert.equal(Number.isInteger(authorizeRetry), true);
            assert.ok(authorizeRetry >= 1 && authorizeRetry <= 600);
            const html = await slowed.text();
            assert.match(html, /Too many sign-in attempts/);
            assert.equal(html.includes(API_KEY), false);
            assert.equal(checks, 2);
        });
    } finally {
        restoreEnv("OAUTH_REGISTER_RATE_LIMIT", previous.registerLimit);
        restoreEnv("OAUTH_REGISTER_RATE_WINDOW_SEC", previous.registerWindow);
        restoreEnv("OAUTH_AUTHORIZE_RATE_LIMIT", previous.authorizeLimit);
        restoreEnv("OAUTH_AUTHORIZE_RATE_WINDOW_SEC", previous.authorizeWindow);
    }
});

test("dynamic clients expire after 90 days", async () => {
    const previous = process.env.OAUTH_CLIENT_TTL_SEC;
    delete process.env.OAUTH_CLIENT_TTL_SEC;
    try {
        assert.equal(clientTtlSec(), 90 * 24 * 60 * 60);
        const writes = [];
        const store = new KvOAuthStore({
            async set(key, value, ttlSec) {
                writes.push({ key, value, ttlSec });
            },
            async get() {
                return null;
            },
            async getDel() {
                return null;
            },
            async del() {},
            async consumeAuthCode() {
                return { status: "missing" };
            },
            async commitAuthCode() {
                return "committed";
            },
            async claimRefresh() {
                return { status: "invalid" };
            },
            async increment() {
                return 1;
            },
        });
        await store.saveClient({
            clientId: "dsocid_ttl",
            clientName: "ttl",
            redirectUris: ["http://127.0.0.1:9/callback"],
            tokenEndpointAuthMethod: "none",
            createdAt: 1,
        });
        assert.equal(writes.length, 1);
        assert.equal(writes[0].ttlSec, 90 * 24 * 60 * 60);
        assert.equal(writes[0].key.includes("dsocid_ttl"), true);
        assert.notEqual(writes[0].ttlSec, 60 * 60 * 24 * 365 * 2);

        process.env.OAUTH_CLIENT_TTL_SEC = "7200";
        assert.equal(clientTtlSec(), 7200);
    } finally {
        restoreEnv("OAUTH_CLIENT_TTL_SEC", previous);
    }
});

test("vercel rate limits use the first x-forwarded-for hop", async () => {
    const previousVercel = process.env.VERCEL;
    process.env.VERCEL = "1";
    try {
        const store = memoryStoreForTests();
        const first = clientIp(
            new Request("https://mcp.desearch.ai/register", {
                headers: { "x-forwarded-for": "203.0.113.4, 10.0.0.2" },
            })
        );
        const second = clientIp(
            new Request("https://mcp.desearch.ai/register", {
                headers: { "x-forwarded-for": "198.51.100.7, 10.0.0.2" },
            })
        );
        const ignoresDirect = clientIp(
            new Request("https://mcp.desearch.ai/register", {
                headers: {
                    "x-forwarded-for": "203.0.113.4",
                    "x-desearch-remote-address": "198.51.100.9",
                },
            })
        );
        assert.equal(first, "203.0.113.4");
        assert.equal(second, "198.51.100.7");
        assert.equal(ignoresDirect, "203.0.113.4");
        assert.equal((await store.consumeRateLimit("register", first, 1, 3600)).allowed, true);
        const blocked = await store.consumeRateLimit("register", first, 1, 3600);
        assert.equal(blocked.allowed, false);
        assert.ok(blocked.retryAfterSec >= 1 && blocked.retryAfterSec <= 3600);
        assert.equal((await store.consumeRateLimit("register", second, 1, 3600)).allowed, true);

        delete process.env.VERCEL;
        assert.equal(
            clientIp(
                new Request("https://mcp.desearch.ai/register", {
                    headers: { "x-forwarded-for": "203.0.113.4" },
                })
            ),
            "unknown"
        );
        assert.equal(
            clientIp(
                new Request("https://mcp.desearch.ai/register", {
                    headers: {
                        "x-forwarded-for": "203.0.113.4",
                        "x-desearch-remote-address": "127.0.0.1",
                    },
                })
            ),
            "127.0.0.1"
        );
    } finally {
        restoreEnv("VERCEL", previousVercel);
    }
});

test("redis rate limit counter uses the store increment", async () => {
    const counts = new Map();
    const expires = new Map();
    const kv = redisKvForTests({
        async get() {
            return null;
        },
        async getDel() {
            return null;
        },
        async set() {},
        async del() {},
        async eval(script, options) {
            assert.match(script, /INCR/);
            assert.match(script, /EXPIRE/);
            const key = options.keys[0];
            const ttl = Number(options.arguments[0]);
            const next = (counts.get(key) ?? 0) + 1;
            counts.set(key, next);
            if (next === 1) {
                expires.set(key, ttl);
            }
            return next;
        },
        async consumeAuthCode() {
            return { status: "missing" };
        },
        async commitAuthCode() {
            return "committed";
        },
        async claimRefresh() {
            return { status: "invalid" };
        },
    });
    const store = new KvOAuthStore(kv);
    const first = await store.consumeRateLimit("register", "203.0.113.4", 1, 3600);
    const second = await store.consumeRateLimit("register", "203.0.113.4", 1, 3600);
    assert.equal(first.allowed, true);
    assert.equal(second.allowed, false);
    assert.ok(second.retryAfterSec >= 1 && second.retryAfterSec <= 3600);
    assert.deepEqual([...expires.values()], [3600]);
    assert.equal(counts.size, 1);
});

async function revoke(origin, fields, path = "/revoke") {
    return fetch(`${origin}${path}`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(fields),
    });
}

async function refreshGrant(origin, issued, refreshToken) {
    return fetch(`${origin}/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
            grant_type: "refresh_token",
            refresh_token: refreshToken,
            client_id: issued.client.client_id,
        }),
    });
}

async function callSearch(origin, accessToken) {
    return fetch(`${origin}/mcp`, {
        method: "POST",
        headers: { ...MCP_HEADERS, authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "search", arguments: { query: "x" } } }),
    });
}

async function listTools(origin, accessToken) {
    return fetch(`${origin}/mcp`, {
        method: "POST",
        headers: { ...MCP_HEADERS, authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 8, method: "tools/list" }),
    });
}

async function assertEmpty200(response) {
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "");
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
}

for (const [label, pick, hint] of [
    ["refresh token", (body) => body.refresh_token, "refresh_token"],
    ["access token", (body) => body.access_token, "access_token"],
    ["refresh token without a hint", (body) => body.refresh_token, undefined],
    ["access token with the wrong hint", (body) => body.access_token, "refresh_token"],
]) {
    test(`revoke by ${label} ends the whole sign-in and a new sign-in works`, async () => {
        await withServer(async (server) => {
            const origin = `http://127.0.0.1:${server.port}`;
            // The Workspace add-on's own callback: its Sign out is what needs /revoke.
            const redirectUri =
                "https://script.google.com/macros/d/1q3nQZY0VanjPTREexH3qUWIKQd4Ghd7_yFb5ElZ8YXiWolagOSlk2j-1/usercallback";
            const issued = await authorizeAndToken(server.port, redirectUri);
            assert.equal((await listTools(origin, issued.body.access_token)).status, 200);

            const fields = { token: pick(issued.body), client_id: issued.client.client_id };
            if (hint) fields.token_type_hint = hint;
            await assertEmpty200(await revoke(origin, fields));

            const denied = await callSearch(origin, issued.body.access_token);
            assert.equal(denied.status, 401);
            assert.match(denied.headers.get("www-authenticate") ?? "", /error="invalid_token"/);
            const refresh = await refreshGrant(origin, issued, issued.body.refresh_token);
            assert.equal(refresh.status, 400);
            assert.equal((await refresh.json()).error, "invalid_grant");

            // Revoking again is the same empty 200.
            await assertEmpty200(await revoke(origin, fields));

            const fresh = await authorizeAndToken(server.port, "https://claude.ai/api/mcp/auth_callback");
            assert.equal((await listTools(origin, fresh.body.access_token)).status, 200);
            const rotated = await refreshGrant(origin, fresh, fresh.body.refresh_token);
            assert.equal(rotated.status, 200);
        });
    });
}

test("revoke after a refresh rotation ends the rotated pair too", async () => {
    await withServer(async (server) => {
        const origin = `http://127.0.0.1:${server.port}`;
        const issued = await authorizeAndToken(server.port, "https://claude.ai/api/mcp/auth_callback");
        const rotated = await (await refreshGrant(origin, issued, issued.body.refresh_token)).json();
        await assertEmpty200(await revoke(origin, { token: rotated.access_token, client_id: issued.client.client_id }));
        assert.equal((await callSearch(origin, rotated.access_token)).status, 401);
        const refresh = await refreshGrant(origin, issued, rotated.refresh_token);
        assert.equal((await refresh.json()).error, "invalid_grant");
    });
});

test("revoke with another client's id changes nothing", async () => {
    await withServer(async (server) => {
        const origin = `http://127.0.0.1:${server.port}`;
        const issued = await authorizeAndToken(server.port, "https://claude.ai/api/mcp/auth_callback");
        const other = await register(server.port, "https://claude.ai/api/mcp/auth_callback");
        for (const token of [issued.body.access_token, issued.body.refresh_token]) {
            await assertEmpty200(await revoke(origin, { token, client_id: other.client_id }));
            await assertEmpty200(await revoke(origin, { token, client_id: "dsoc_made_up" }));
        }
        assert.equal((await listTools(origin, issued.body.access_token)).status, 200);
        const refresh = await refreshGrant(origin, issued, issued.body.refresh_token);
        assert.equal(refresh.status, 200);
    });
});

test("revoke answers 200 for unknown tokens and 400 for a missing token or client", async () => {
    await withServer(async (server) => {
        const origin = `http://127.0.0.1:${server.port}`;
        const issued = await authorizeAndToken(server.port, "https://claude.ai/api/mcp/auth_callback");
        const clientId = issued.client.client_id;
        for (const token of ["dsoat_not-a-real-token", "dsort_not-a-real-token", "anything", API_KEY]) {
            await assertEmpty200(await revoke(origin, { token, client_id: clientId }));
        }
        await assertEmpty200(await revoke(origin, { token: "dsoat_x", client_id: clientId, token_type_hint: "id_token" }));

        const missing = await revoke(origin, { client_id: clientId });
        assert.equal(missing.status, 400);
        assert.equal((await missing.json()).error, "invalid_request");
        const empty = await revoke(origin, { token: "", client_id: clientId });
        assert.equal(empty.status, 400);
        const noClient = await revoke(origin, { token: issued.body.refresh_token });
        assert.equal(noClient.status, 400);
        assert.equal((await noClient.json()).error, "invalid_request");

        const json = await fetch(`${origin}/revoke`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ token: issued.body.refresh_token, client_id: clientId }),
        });
        assert.equal(json.status, 400);
        const get = await fetch(`${origin}/revoke`);
        assert.equal(get.status, 405);
        assert.equal(get.headers.get("allow"), "POST");
        const preflight = await fetch(`${origin}/revoke`, { method: "OPTIONS" });
        assert.equal(preflight.status, 204);
        assert.equal(preflight.headers.get("access-control-allow-origin"), "*");

        // None of the above touched the live sign-in.
        assert.equal((await listTools(origin, issued.body.access_token)).status, 200);
    });
});

test("the rewritten /api/oauth-revoke path revokes too", async () => {
    await withServer(async (server) => {
        const origin = `http://127.0.0.1:${server.port}`;
        const issued = await authorizeAndToken(server.port, "https://claude.ai/api/mcp/auth_callback");
        await assertEmpty200(
            await revoke(origin, { token: issued.body.refresh_token, client_id: issued.client.client_id }, "/api/oauth-revoke")
        );
        assert.equal((await callSearch(origin, issued.body.access_token)).status, 401);
    });
});

test("revoke is rate limited per address and never logs the token", async () => {
    const previous = process.env.OAUTH_REVOKE_RATE_LIMIT;
    process.env.OAUTH_REVOKE_RATE_LIMIT = "3";
    const lines = [];
    const originalLog = console.log;
    const originalError = console.error;
    const originalWarn = console.warn;
    console.log = (...args) => lines.push(args.join(" "));
    console.error = (...args) => lines.push(args.join(" "));
    console.warn = (...args) => lines.push(args.join(" "));
    try {
        await withServer(async (server) => {
            const origin = `http://127.0.0.1:${server.port}`;
            const issued = await authorizeAndToken(server.port, "https://claude.ai/api/mcp/auth_callback");
            for (let i = 0; i < 3; i++) {
                await assertEmpty200(await revoke(origin, { token: `dsoat_probe_${i}`, client_id: issued.client.client_id }));
            }
            const limited = await revoke(origin, { token: issued.body.refresh_token, client_id: issued.client.client_id });
            assert.equal(limited.status, 429);
            assert.ok(Number(limited.headers.get("retry-after")) > 0);
            assert.equal((await limited.json()).error, "temporarily_unavailable");
            // The limited request revoked nothing.
            assert.equal((await listTools(origin, issued.body.access_token)).status, 200);
            for (const line of lines) {
                assert.equal(line.includes(issued.body.refresh_token), false);
                assert.equal(line.includes(issued.body.access_token), false);
                assert.equal(line.includes("dsoat_probe_"), false);
            }
        });
    } finally {
        console.log = originalLog;
        console.error = originalError;
        console.warn = originalWarn;
        restoreEnv("OAUTH_REVOKE_RATE_LIMIT", previous);
    }
});

test("/mcp refuses an access token saved into a sign-in that was already revoked", async () => {
    await withServer(async (server) => {
        const origin = `http://127.0.0.1:${server.port}`;
        const store = await getOAuthStore();
        const familyId = "family-raced-revoke";
        await store.revokeFamily(familyId);
        // A token written after the family list was cleared, as a racing refresh could.
        const token = "dsoat_" + randomBytes(32).toString("base64url");
        await store.saveAccess(token, {
            clientId: "dsoc_x",
            resource: `${origin}/mcp`,
            scope: "mcp offline_access",
            apiKeyCiphertext: store.sealApiKey(API_KEY),
            expiresAt: Date.now() + 60_000,
            familyId,
        });
        assert.equal((await callSearch(origin, token)).status, 401);
    });
});

test("legacy API validation after a 404 rejects credentials and fails closed on errors", async () => {
    for (const [status, expected] of [[401, "rejected"], [403, "rejected"], [200, "unavailable"], [503, "unavailable"]]) {
        const fetchImpl = async url => new Response("{}", {
            status: String(url).endsWith("/key-scope") ? 404 : status,
        });
        assert.equal((await validateDesearchApiKey("legacy-fixture", fetchImpl)).reason, expected);
    }
    const timeout = async () => { throw new DOMException("Timed out", "TimeoutError"); };
    assert.equal((await validateDesearchApiKey("legacy-fixture", timeout)).reason, "unavailable");
});

test("key scope coalesces concurrent checks, separates keys and expires or invalidates decisions", async t => {
    const { checkDesearchApiKey, invalidateKeyScope } = await import("../build/oauth/validate-key.js");
    const previous = globalThis.fetch;
    const calls = [];
    t.mock.method(Date, "now", () => now);
    let now = 10000;
    globalThis.fetch = async (url, request) => {
        if (String(url).endsWith("/retention-policy")) {
            return Response.json(
                { policy_version: 1, zero_retention: false, index_search: false },
                { headers: { "cache-control": "no-store" } }
            );
        }
        calls.push(request.headers.Authorization);
        return Response.json({ key_scope: "account_wide" });
    };
    try {
        await Promise.all(Array.from({ length: 20 }, () => checkDesearchApiKey("cache-fixture-a")));
        await checkDesearchApiKey("cache-fixture-a");
        await checkDesearchApiKey("cache-fixture-b");
        assert.deepEqual(calls, ["cache-fixture-a", "cache-fixture-b"]);
        now += 30_000;
        await checkDesearchApiKey("cache-fixture-a");
        invalidateKeyScope("cache-fixture-a");
        await checkDesearchApiKey("cache-fixture-a");
        assert.deepEqual(calls, ["cache-fixture-a", "cache-fixture-b", "cache-fixture-a", "cache-fixture-a"]);
    } finally {
        invalidateKeyScope("cache-fixture-a");
        invalidateKeyScope("cache-fixture-b");
        globalThis.fetch = previous;
    }
});

test("hosted MCP budget credential is sent only to key-scope and never to its legacy fallback", async () => {
    const previous = process.env.KEY_SCOPE_MCP_TOKEN;
    process.env.KEY_SCOPE_MCP_TOKEN = "synthetic-budget-proof";
    try {
        const observed = [];
        const fixtureFetch = async (url, request) => {
            observed.push(request.headers["X-Key-Scope-MCP-Token"]);
            return new Response("{}", { status: String(url).endsWith("/key-scope") ? 404 : 422 });
        };
        assert.deepEqual(await validateDesearchApiKey("legacy-fixture", fixtureFetch), { ok: true });
        assert.deepEqual(observed, ["synthetic-budget-proof", undefined]);
    } finally {
        restoreEnv("KEY_SCOPE_MCP_TOKEN", previous);
    }
});

test("required key authority disables legacy credential validation on 404", async () => {
    const previous = process.env.RETENTION_AUTHORITY_REQUIRED;
    process.env.RETENTION_AUTHORITY_REQUIRED = "1";
    try {
        let checks = 0;
        const fixtureFetch = async url => {
            checks++;
            assert.ok(String(url).endsWith("/key-scope"));
            return new Response("{}", { status: 404 });
        };
        assert.equal((await validateDesearchApiKey("legacy-fixture", fixtureFetch)).reason, "unavailable");
        assert.equal(checks, 1);
    } finally {
        restoreEnv("RETENTION_AUTHORITY_REQUIRED", previous);
    }
});

test("the key-scope cache evicts expired entries before unexpired entries at capacity", async t => {
    const { checkDesearchApiKey, invalidateKeyScope } = await import("../build/oauth/validate-key.js");
    const previous = globalThis.fetch;
    let now = 10000;
    const keys = Array.from({ length: 4095 }, (_, index) => "capacity-fixture-" + index);
    let completeEarlierCheck;
    const earlier = new Promise(resolve => { completeEarlierCheck = resolve; });
    const fetched = [];
    t.mock.method(Date, "now", () => now);
    globalThis.fetch = async (url, request) => {
        if (String(url).endsWith("/retention-policy")) {
            return Response.json(
                { policy_version: 1, zero_retention: false, index_search: false },
                { headers: { "cache-control": "no-store" } }
            );
        }
        const key = request.headers.Authorization;
        fetched.push(key);
        if (key === "capacity-fixture-earlier") await earlier;
        return Response.json({ key_scope: "account_wide" });
    };
    try {
        const earlierCheck = checkDesearchApiKey("capacity-fixture-earlier");
        now++;
        for (const key of keys) await checkDesearchApiKey(key);
        completeEarlierCheck();
        await earlierCheck;
        now += 29_999;
        await checkDesearchApiKey("capacity-fixture-overflow");
        await checkDesearchApiKey(keys[0]);
        assert.equal(fetched.filter(key => key === keys[0]).length, 1);
    } finally {
        globalThis.fetch = previous;
        for (const key of [...keys, "capacity-fixture-earlier", "capacity-fixture-overflow"]) invalidateKeyScope(key);
    }
});

test("OAuth key validation rejects zero-retention account-wide keys and fails closed on retention policy errors", async () => {
    const noStore = { "content-type": "application/json", "cache-control": "no-store" };
    const makeFetch = (policyStatus, policyBody, policyHeaders = noStore) => async (url, init) => {
        assert.equal(init.redirect, "error");
        assert.equal(init.cache, "no-store");
        if (String(url).endsWith("/key-scope")) {
            return new Response(JSON.stringify({ key_scope: "account_wide" }), { status: 200 });
        }
        assert.ok(String(url).endsWith("/retention-policy"), String(url));
        return new Response(JSON.stringify(policyBody), { status: policyStatus, headers: policyHeaders });
    };

    const rejected = await validateDesearchApiKey(
        "zr-account-key",
        makeFetch(200, { policy_version: 1, zero_retention: true, index_search: true })
    );
    assert.equal(rejected.ok, false);
    assert.equal(rejected.reason, "rejected");
    assert.match(rejected.message, /Zero-retention/i);
    assert.match(rejected.message, /Authorization: Bearer/);
    assert.equal(rejected.message.includes("zr-account-key"), false);

    // Pre-cutover 404 passes when RETENTION_AUTHORITY_REQUIRED is unset, fails closed when set to 1.
    const previous = process.env.RETENTION_AUTHORITY_REQUIRED;
    try {
        delete process.env.RETENTION_AUTHORITY_REQUIRED;
        assert.deepEqual(await validateDesearchApiKey("legacy-zr-check", makeFetch(404, {})), { ok: true });
        process.env.RETENTION_AUTHORITY_REQUIRED = "1";
        assert.equal((await validateDesearchApiKey("legacy-zr-check", makeFetch(404, {}))).reason, "unavailable");
    } finally {
        restoreEnv("RETENTION_AUTHORITY_REQUIRED", previous);
    }

    // Missing Cache-Control: no-store, 503, and malformed policy all fail closed.
    assert.equal(
        (await validateDesearchApiKey("no-header-key", makeFetch(200, { policy_version: 1, zero_retention: false, index_search: false }, { "content-type": "application/json" }))).reason,
        "unavailable"
    );
    assert.equal((await validateDesearchApiKey("down-key", makeFetch(503, { detail: "down" }))).reason, "unavailable");
    assert.equal((await validateDesearchApiKey("bad-policy-key", makeFetch(200, { policy_version: 1, zero_retention: false, index_search: true }))).reason, "unavailable");
    assert.equal((await validateDesearchApiKey("revoked-mid-check", makeFetch(401, { detail: "revoked" }))).reason, "rejected");
});
