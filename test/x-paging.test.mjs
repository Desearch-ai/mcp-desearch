import assert from "node:assert/strict";
import test from "node:test";
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher } from "undici";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createDesearchMcpServer } from "./helpers/standard-server.mjs";

// The X routes that page (desearch-public-api routers/subnets.py): GET /twitter, /twitter/post/user,
// /twitter/replies and /twitter/replies/post answer with a JSON list of posts and, when there is
// another page, an `x-desearch-next-cursor` header. desearch-js 1.5 returns no headers, so the
// server calls these routes directly; these tests run that real path against a mocked API.

const API = "https://api.desearch.ai";
const CURSOR = "eyJiaW5kIjoiYWJjIn0.c2ln";
const NEXT_CURSOR = "eyJiaW5kIjoiZGVmIn0.c2ln";

function posts(n, prefix = "p") {
    return Array.from({ length: n }, (_, i) => ({
        id: `${prefix}${i}`,
        text: `post ${i} about bittensor`,
        url: `https://x.com/someone/status/${prefix}${i}`,
        created_at: "2026-12-07T10:00:00Z",
        user: { username: "someone", name: "Some One", followers_count: 10 },
    }));
}

function installMock() {
    const previous = getGlobalDispatcher();
    const agent = new MockAgent();
    agent.disableNetConnect();
    setGlobalDispatcher(agent);
    const pool = agent.get(API);
    const seen = [];
    return {
        seen,
        /** Reply once to the next request on `path` (pathname; the query is recorded). */
        reply(path, body, headers = {}) {
            pool.intercept({ method: () => true, path: (p) => new URL(p, API).pathname === path }).reply(
                200,
                (opts) => {
                    const url = new URL(opts.path, API);
                    seen.push({
                        method: opts.method,
                        path: url.pathname,
                        query: Object.fromEntries(url.searchParams),
                        authorization: opts.headers?.authorization ?? opts.headers?.Authorization,
                    });
                    return JSON.stringify(body);
                },
                { headers: { "content-type": "application/json", ...headers } }
            );
        },
        async restore() {
            setGlobalDispatcher(previous);
            await agent.close();
        },
    };
}

async function withServer(fn) {
    const mock = installMock();
    const server = createDesearchMcpServer("test-key");
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "x-paging", version: "0.0.1" });
    try {
        await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
        await fn(client, mock);
    } finally {
        await client.close();
        await server.close();
        await mock.restore();
    }
}

const texts = (result) => result.content.map((part) => part.text);

function nextBlock(result) {
    const block = texts(result).find((text) => text.includes('"next_cursor"'));
    return block === undefined ? undefined : JSON.parse(block);
}

test("x-search sends sort, cursor, count, and filters to GET /twitter and returns the next page's cursor", async () => {
    await withServer(async (client, mock) => {
        mock.reply("/twitter", posts(20), {
            "x-desearch-next-cursor": NEXT_CURSOR,
            "x-desearch-cost-usd": "0.003",
            "x-desearch-usage-count": "20",
        });
        const result = await client.callTool({
            name: "x-search",
            arguments: { query: "bittensor", sort: "Latest", cursor: CURSOR, lang: "en", min_likes: 5 },
        });
        assert.equal(result.isError, undefined, texts(result).join("\n"));
        assert.deepEqual(mock.seen, [
            {
                method: "GET",
                path: "/twitter",
                query: { query: "bittensor", sort: "Latest", count: "20", cursor: CURSOR, lang: "en", min_likes: "5" },
                authorization: "test-key",
            },
        ]);
        // The posts come first and unchanged, then the next page, then the cost line.
        assert.deepEqual(JSON.parse(result.content[0].text), posts(20));
        assert.deepEqual(nextBlock(result), {
            next_cursor: NEXT_CURSOR,
            next: "More posts: call x-search again with the same arguments and cursor set to next_cursor, unchanged. A cursor works for 24 hours.",
        });
        assert.equal(result.content[1].text.includes(NEXT_CURSOR), true);
        assert.equal(result.content.at(-1).text, "Cost of this call: $0.003 from the Desearch balance.");
        assert.deepEqual(result._meta, { cost_usd: 0.003, usage_count: 20 });
    });
});

test("x-search defaults: sort Top and count 20; no next block on the last page", async () => {
    await withServer(async (client, mock) => {
        mock.reply("/twitter", posts(3), { "x-desearch-cost-usd": "0.0015", "x-desearch-usage-count": "10" });
        const result = await client.callTool({ name: "x-search", arguments: { query: "rare words" } });
        assert.equal(result.isError, undefined);
        assert.deepEqual(mock.seen[0].query, { query: "rare words", sort: "Top", count: "20" });
        assert.equal(nextBlock(result), undefined);
        assert.equal(result.content.length, 2, "posts and the cost line");
    });
});

test("x-search returns every post the API returned: count is not trimmed, because each one was billed", async () => {
    // GET /twitter reads whole pages of 20 for count (desearch-public-api utils/billing_floor.py
    // x_search_units): count 5 returned and billed 16 posts on 2026-12-07.
    await withServer(async (client, mock) => {
        mock.reply("/twitter", posts(16), {
            "x-desearch-next-cursor": NEXT_CURSOR,
            "x-desearch-cost-usd": "0.0024",
            "x-desearch-usage-count": "16",
        });
        const result = await client.callTool({ name: "x-search", arguments: { query: "bittensor", count: 5 } });
        assert.equal(mock.seen[0].query.count, "5");
        assert.equal(JSON.parse(result.content[0].text).length, 16);
        assert.deepEqual(result._meta, { cost_usd: 0.0024, usage_count: 16 });
    });
});

test("x-search refuses a bad sort, count, or cursor before any request", async () => {
    await withServer(async (client, mock) => {
        for (const args of [
            { query: "bittensor", sort: "latest" },
            { query: "bittensor", sort: "Recent" },
            { query: "bittensor", count: 0 },
            { query: "bittensor", count: 101 },
            { query: "bittensor", count: 2.5 },
            { query: "bittensor", cursor: "" },
        ]) {
            const rejected = await client.callTool({ name: "x-search", arguments: args });
            assert.equal(rejected.isError, true, JSON.stringify(args));
            assert.match(rejected.content[0].text, /Input validation error/, JSON.stringify(args));
        }
        assert.equal(mock.seen.length, 0);
    });
});

test("x-posts-by-user, x-user-replies, and x-post-replies pass cursor and return the next page's cursor", async () => {
    await withServer(async (client, mock) => {
        mock.reply("/twitter/post/user", posts(18), { "x-desearch-next-cursor": NEXT_CURSOR });
        mock.reply("/twitter/replies", posts(5, "r"), { "x-desearch-next-cursor": NEXT_CURSOR });
        mock.reply("/twitter/replies/post", posts(5, "q"), { "x-desearch-next-cursor": NEXT_CURSOR });
        mock.reply("/twitter/replies/post", posts(2, "z"));

        const byUser = await client.callTool({
            name: "x-posts-by-user",
            arguments: { user: "elonmusk", count: 5, cursor: CURSOR },
        });
        const userReplies = await client.callTool({
            name: "x-user-replies",
            arguments: { user: "elonmusk", count: 5, cursor: CURSOR },
        });
        const postReplies = await client.callTool({
            name: "x-post-replies",
            arguments: { post_id: "2117961096409833877", count: 5, query: "bittensor" },
        });
        const lastPage = await client.callTool({
            name: "x-post-replies",
            arguments: { post_id: "2117961096409833877", count: 5, cursor: NEXT_CURSOR },
        });

        assert.deepEqual(
            mock.seen.map((sent) => [sent.path, sent.query]),
            [
                ["/twitter/post/user", { user: "elonmusk", count: "5", cursor: CURSOR }],
                ["/twitter/replies", { user: "elonmusk", count: "5", cursor: CURSOR }],
                ["/twitter/replies/post", { post_id: "2117961096409833877", count: "5", query: "bittensor" }],
                ["/twitter/replies/post", { post_id: "2117961096409833877", count: "5", cursor: NEXT_CURSOR }],
            ]
        );
        for (const [result, tool] of [
            [byUser, "x-posts-by-user"],
            [userReplies, "x-user-replies"],
            [postReplies, "x-post-replies"],
        ]) {
            assert.equal(result.isError, undefined, tool);
            assert.equal(nextBlock(result).next_cursor, NEXT_CURSOR, tool);
            assert.match(nextBlock(result).next, new RegExp(`call ${tool} again`), tool);
        }
        assert.equal(JSON.parse(byUser.content[0].text).length, 18, "x-posts-by-user is not trimmed either");
        assert.equal(nextBlock(lastPage), undefined);
    });
});

test("a long cursor goes through: a search cursor grows page by page, up to the API's 8,192 bytes", async () => {
    await withServer(async (client, mock) => {
        const long = "a".repeat(8000);
        mock.reply("/twitter", posts(1));
        const result = await client.callTool({ name: "x-search", arguments: { query: "bittensor", cursor: long } });
        assert.equal(result.isError, undefined);
        assert.equal(mock.seen[0].query.cursor, long);
        const tooLong = await client.callTool({ name: "x-search", arguments: { query: "bittensor", cursor: "a".repeat(8193) } });
        assert.equal(tooLong.isError, true);
    });
});

test("compact X results keep the next page's cursor", async () => {
    await withServer(async (client, mock) => {
        mock.reply("/twitter", posts(2), { "x-desearch-next-cursor": NEXT_CURSOR });
        const result = await client.callTool({ name: "x-search", arguments: { query: "bittensor", compact: true } });
        const [first] = JSON.parse(result.content[0].text);
        assert.equal(first.author.username, "someone");
        assert.equal(Object.hasOwn(first, "user"), false);
        assert.equal(nextBlock(result).next_cursor, NEXT_CURSOR);
    });
});

test("the X paging tools advertise cursor, and x-search sort Top or Latest", async () => {
    await withServer(async (client) => {
        const { tools } = await client.listTools();
        const of = (name) => tools.find((tool) => tool.name === name);
        for (const name of ["x-search", "x-posts-by-user", "x-user-replies", "x-post-replies"]) {
            const cursor = of(name).inputSchema.properties.cursor;
            assert.equal(cursor.type, "string", name);
            assert.match(cursor.description, /next_cursor/, name);
            assert.match(of(name).description, /next_cursor/, name);
        }
        const xSearch = of("x-search").inputSchema.properties;
        assert.deepEqual(xSearch.sort.enum, ["Top", "Latest"]);
        assert.equal(xSearch.sort.default, "Top");
        assert.equal(xSearch.count.maximum, 100);
        assert.match(xSearch.count.description, /whole pages of up to 20/);
        assert.match(of("x-posts-by-user").inputSchema.properties.count.description, /whole pages of up to 20/);
        assert.doesNotMatch(of("x-search").description, /Sort stays Top/);
    });
});
