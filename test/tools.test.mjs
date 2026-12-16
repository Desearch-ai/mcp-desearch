import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createDesearchMcpServer } from "./helpers/standard-server.mjs";

function textOf(result) {
    assert.equal(result.content[0].type, "text");
    return result.content[0].text;
}

async function withFakeClient(fake, fn) {
    const server = createDesearchMcpServer("ignored-when-client-is-injected", fake);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "tools", version: "0.0.1" });
    try {
        await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
        await fn(client);
    } finally {
        await client.close();
        await server.close();
    }
}

test("tools call the desearch-js 1.5 methods with the existing ai/x payloads", async () => {
    const calls = [];
    const fake = {
        async aiSearch(payload) {
            calls.push(["aiSearch", payload]);
            return { completion: "summary" };
        },
        async xSearch(payload) {
            calls.push(["xSearch", payload]);
            return [{ id: "1", text: "tweet" }];
        },
        async webSearch(payload) {
            calls.push(["webSearch", payload]);
            if (payload.query === "fail") {
                throw new Error("HTTP 401: bad key");
            }
            return { data: [{ title: "Docs", link: "https://desearch.ai", snippet: "sdk" }] };
        },
        async aiWebLinksSearch(payload) {
            calls.push(["aiWebLinksSearch", payload]);
            return {
                search_results: [{ title: "Docs", link: "https://desearch.ai", snippet: "sdk" }],
                cost_usd: 0.00015,
                usage_count: 10,
                service: "/desearch/ai/search/links/web",
                currency: "USD",
            };
        },
    };

    await withFakeClient(fake, async (client) => {
        const ai = await client.callTool({
            name: "ai-search",
            arguments: { prompt: "latest AI news" },
        });
        assert.equal(ai.isError, undefined);
        assert.equal(JSON.parse(textOf(ai)).completion, "summary");

        const x = await client.callTool({
            name: "x-search",
            arguments: { query: "from:elonmusk" },
        });
        assert.equal(JSON.parse(textOf(x))[0].id, "1");

        const web = await client.callTool({
            name: "web-search",
            arguments: { query: "desearch sdk", start: 10 },
        });
        assert.equal(JSON.parse(textOf(web)).data[0].link, "https://desearch.ai");

        const links = await client.callTool({
            name: "web-links-search",
            arguments: { prompt: "browser automation", tools: ["web"], count: 20 },
        });
        const linksBody = JSON.parse(textOf(links));
        assert.equal(linksBody.search_results[0].title, "Docs");
        assert.equal(linksBody.search_results[0].link, "https://desearch.ai");
        assert.equal(linksBody.cost_usd, 0.00015);
        assert.equal(linksBody.usage_count, 10);
        assert.equal(linksBody.service, "/desearch/ai/search/links/web");
        assert.equal(linksBody.currency, "USD");

        const failed = await client.callTool({
            name: "web-search",
            arguments: { query: "fail" },
        });
        assert.equal(failed.isError, true);
        assert.match(textOf(failed), /^Web Search error: HTTP 401: bad key$/);

        const rejected = await client.callTool({
            name: "web-links-search",
            arguments: { prompt: "too few", tools: ["web"], count: 5 },
        });
        assert.equal(rejected.isError, true);

        const defaultTools = await client.callTool({
            name: "web-links-search",
            arguments: { prompt: "browser automation" },
        });
        assert.equal(defaultTools.isError, undefined);
        assert.equal(JSON.parse(textOf(defaultTools)).search_results[0].title, "Docs");

        for (const source of ["hackernews", "reddit", "wikipedia", "youtube", "arxiv"]) {
            const rejectedSource = await client.callTool({
                name: "web-links-search",
                arguments: { prompt: "browser automation", tools: [source] },
            });
            assert.equal(rejectedSource.isError, true, source);
        }
    });

    assert.deepEqual(calls, [
        [
            "aiSearch",
            {
                prompt: "latest AI news",
                tools: ["web", "twitter"],
                date_filter: undefined,
                start_date: undefined,
                end_date: undefined,
                result_type: undefined,
                include_domains: undefined,
                exclude_domains: undefined,
                model: "NOVA",
                streaming: false,
            },
        ],
        ["xSearch", { query: "from:elonmusk", sort: "Top", count: 20 }],
        ["webSearch", { query: "desearch sdk", start: 10 }],
        [
            "aiWebLinksSearch",
            { prompt: "browser automation", tools: ["web"], count: 20 },
        ],
        ["webSearch", { query: "fail", start: undefined }],
        ["aiWebLinksSearch", { prompt: "browser automation", tools: ["web"] }],
    ]);
});

test("phase 3 x tools call the matching desearch-js methods", async () => {
    const calls = [];
    const fake = {
        async xSearch(payload) {
            calls.push(["xSearch", payload]);
            return [{ id: "filtered" }];
        },
        async aiXLinksSearch(payload) {
            calls.push(["aiXLinksSearch", payload]);
            return { search_results: [{ link: "https://x.com/user/status/1" }] };
        },
        async xPostsByUrls(payload) {
            calls.push(["xPostsByUrls", payload]);
            return [{ id: "url-post" }];
        },
        async xPostById(payload) {
            calls.push(["xPostById", payload]);
            if (payload.id === "missing") {
                throw new Error("HTTP 404: not found");
            }
            return { id: payload.id, text: "one post" };
        },
        async xPostsByUser(payload) {
            calls.push(["xPostsByUser", payload]);
            return [{ id: "user-post" }];
        },
        async xPostRetweeters(payload) {
            calls.push(["xPostRetweeters", payload]);
            return { users: [{ username: "alice" }], cursor: "next" };
        },
        async xUserPosts(payload) {
            calls.push(["xUserPosts", payload]);
            return { posts: [{ id: "timeline" }] };
        },
        async xUserReplies(payload) {
            calls.push(["xUserReplies", payload]);
            return [{ id: "reply" }];
        },
        async xPostReplies(payload) {
            calls.push(["xPostReplies", payload]);
            return [{ id: "thread" }];
        },
    };

    await withFakeClient(fake, async (client) => {
        const filtered = await client.callTool({
            name: "x-search",
            arguments: {
                query: "bittensor",
                count: 15,
                user: "opentensor",
                start_date: "2024-01-01",
                end_date: "2024-02-01",
                lang: "en",
                verified: true,
                blue_verified: false,
                is_quote: true,
                is_video: false,
                is_image: true,
                min_retweets: 5,
                min_replies: 2,
                min_likes: 10,
            },
        });
        assert.equal(JSON.parse(textOf(filtered))[0].id, "filtered");

        const links = await client.callTool({
            name: "x-links-search",
            arguments: { prompt: "subnet updates", count: 20 },
        });
        assert.equal(JSON.parse(textOf(links)).search_results[0].link, "https://x.com/user/status/1");

        const byUrls = await client.callTool({
            name: "x-posts-by-urls",
            arguments: { urls: ["https://x.com/user/status/1"] },
        });
        assert.equal(JSON.parse(textOf(byUrls))[0].id, "url-post");

        const byId = await client.callTool({
            name: "x-post-by-id",
            arguments: { id: "123" },
        });
        assert.equal(JSON.parse(textOf(byId)).text, "one post");

        const byUser = await client.callTool({
            name: "x-posts-by-user",
            arguments: { user: "elonmusk", query: "mars", count: 5 },
        });
        assert.equal(JSON.parse(textOf(byUser))[0].id, "user-post");

        const retweeters = await client.callTool({
            name: "x-post-retweeters",
            arguments: { id: "123", cursor: "page-2" },
        });
        assert.equal(JSON.parse(textOf(retweeters)).users[0].username, "alice");

        const timeline = await client.callTool({
            name: "x-user-posts",
            arguments: { username: "elonmusk" },
        });
        assert.equal(JSON.parse(textOf(timeline)).posts[0].id, "timeline");

        const userReplies = await client.callTool({
            name: "x-user-replies",
            arguments: { user: "elonmusk", count: 8, query: "starship" },
        });
        assert.equal(JSON.parse(textOf(userReplies))[0].id, "reply");

        const postReplies = await client.callTool({
            name: "x-post-replies",
            arguments: { post_id: "123" },
        });
        assert.equal(JSON.parse(textOf(postReplies))[0].id, "thread");

        const failed = await client.callTool({
            name: "x-post-by-id",
            arguments: { id: "missing" },
        });
        assert.equal(failed.isError, true);
        assert.match(textOf(failed), /^X Post By ID error: HTTP 404: not found$/);

        const rejectedLinks = await client.callTool({
            name: "x-links-search",
            arguments: { prompt: "too few", count: 5 },
        });
        assert.equal(rejectedLinks.isError, true);

        const rejectedUrls = await client.callTool({
            name: "x-posts-by-urls",
            arguments: { urls: [] },
        });
        assert.equal(rejectedUrls.isError, true);
    });

    assert.deepEqual(calls, [
        [
            "xSearch",
            {
                query: "bittensor",
                sort: "Top",
                count: 15,
                user: "opentensor",
                start_date: "2024-01-01",
                end_date: "2024-02-01",
                lang: "en",
                verified: true,
                blue_verified: false,
                is_quote: true,
                is_video: false,
                is_image: true,
                min_retweets: 5,
                min_replies: 2,
                min_likes: 10,
            },
        ],
        ["aiXLinksSearch", { prompt: "subnet updates", count: 20 }],
        ["xPostsByUrls", { urls: ["https://x.com/user/status/1"] }],
        ["xPostById", { id: "123" }],
        ["xPostsByUser", { user: "elonmusk", query: "mars", count: 5 }],
        ["xPostRetweeters", { id: "123", cursor: "page-2" }],
        ["xUserPosts", { username: "elonmusk", cursor: undefined }],
        ["xUserReplies", { user: "elonmusk", count: 8, query: "starship" }],
        // Unset arguments are left out of the query.
        ["xPostReplies", { post_id: "123" }],
        ["xPostById", { id: "missing" }],
    ]);
});

test("phase 4 extract, web-crawl, and x-trends call the matching desearch-js methods", async () => {
    const calls = [];
    const fake = {
        async extract(payload) {
            calls.push(["extract", payload]);
            if (payload.url === "https://fail.example") {
                throw new Error("HTTP 422: bad url");
            }
            return "page text";
        },
        async webCrawl(payload) {
            calls.push(["webCrawl", payload]);
            return "<p>legacy</p>";
        },
        async xTrends(payload) {
            calls.push(["xTrends", payload]);
            return { trends: [{ name: "Desearch", rank: 1 }] };
        },
    };

    await withFakeClient(fake, async (client) => {
        const listed = await client.listTools();
        assert.deepEqual(
            listed.tools.map((tool) => tool.name).sort(),
            [
                "ai-search",
                "balance",
                "company-enrich",
                "company-search",
                "company-search-cancel",
                "company-search-pause",
                "company-search-resume",
                "company-search-status",
                "company-search-tasks",
                "extract",
                "facebook",
                "fetch",
                "instagram",
                "monitor-create",
                "monitor-delete",
                "monitor-estimate",
                "monitor-get",
                "monitor-items",
                "monitor-list",
                "monitor-run",
                "monitor-runs",
                "monitor-trigger",
                "monitor-update",
                "monitor-webhook-rotate-secret",
                "monitor-webhook-test",
                "people-profiles",
                "people-search",
                "people-search-cancel",
                "people-search-export",
                "people-search-pause",
                "people-search-resume",
                "people-search-status",
                "people-search-tasks",
                "reddit",
                "search",
                "search-api",
                "threads",
                "tiktok",
                "web-crawl",
                "web-links-search",
                "web-search",
                "x-links-search",
                "x-post-by-id",
                "x-post-replies",
                "x-post-retweeters",
                "x-posts-by-urls",
                "x-posts-by-user",
                "x-search",
                "x-trends",
                "x-user-posts",
                "x-user-replies",
                "youtube",
            ]
        );

        const extracted = await client.callTool({
            name: "extract",
            arguments: {
                url: "https://desearch.ai",
                format: "text",
                js: true,
                wait: 1500,
                full_page: true,
            },
        });
        assert.equal(extracted.isError, undefined);

        const markdown = await client.callTool({
            name: "extract",
            arguments: { url: "https://desearch.ai/docs", format: "markdown" },
        });
        assert.equal(markdown.isError, undefined);
        assert.equal(extracted.isError, undefined);
        assert.equal(JSON.parse(textOf(extracted)), "page text");

        const extractedDefaults = await client.callTool({
            name: "extract",
            arguments: { url: "https://desearch.ai/docs" },
        });
        assert.equal(JSON.parse(textOf(extractedDefaults)), "page text");

        const crawled = await client.callTool({
            name: "web-crawl",
            arguments: {
                url: "https://desearch.ai",
                format: "html",
                js: false,
                wait: 0,
            },
        });
        assert.equal(JSON.parse(textOf(crawled)), "<p>legacy</p>");

        const trends = await client.callTool({
            name: "x-trends",
            arguments: { woeid: 23424977, count: 30 },
        });
        assert.equal(JSON.parse(textOf(trends)).trends[0].name, "Desearch");

        const trendsDefaultCount = await client.callTool({
            name: "x-trends",
            arguments: { woeid: 1 },
        });
        assert.equal(JSON.parse(textOf(trendsDefaultCount)).trends[0].rank, 1);

        const failed = await client.callTool({
            name: "extract",
            arguments: { url: "https://fail.example" },
        });
        assert.equal(failed.isError, true);
        assert.match(textOf(failed), /^Extract error: HTTP 422: bad url$/);

        const rejectedFormat = await client.callTool({
            name: "extract",
            arguments: { url: "https://desearch.ai", format: "pdf" },
        });
        assert.equal(rejectedFormat.isError, true);

        const rejectedCrawl = await client.callTool({
            name: "web-crawl",
            arguments: { format: "text" },
        });
        assert.equal(rejectedCrawl.isError, true);

        const rejectedCount = await client.callTool({
            name: "x-trends",
            arguments: { woeid: 23424977, count: 10 },
        });
        assert.equal(rejectedCount.isError, true);

        const rejectedWoeid = await client.callTool({
            name: "x-trends",
            arguments: { count: 30 },
        });
        assert.equal(rejectedWoeid.isError, true);
    });

    assert.deepEqual(calls, [
        [
            "extract",
            { url: "https://desearch.ai", format: "text", js: true, wait: 1500, full_page: true },
        ],
        [
            "extract",
            { url: "https://desearch.ai/docs", format: "markdown", js: undefined, wait: undefined, full_page: undefined },
        ],
        [
            "extract",
            { url: "https://desearch.ai/docs", format: undefined, js: undefined, wait: undefined, full_page: undefined },
        ],
        [
            "webCrawl",
            { url: "https://desearch.ai", format: "html", js: false, wait: 0, full_page: undefined },
        ],
        ["xTrends", { woeid: 23424977, count: 30 }],
        ["xTrends", { woeid: 1, count: undefined }],
        ["extract", { url: "https://fail.example", format: undefined, js: undefined, wait: undefined, full_page: undefined }],
    ]);
});

test("every listed tool has a title and annotations", async () => {
    const expected = {
        "ai-search": "Existing customers only · AI Search (use search-api or x-search)",
        "balance": "Get Balance",
        search: "Search",
        fetch: "Fetch Page",
        "x-search": "X Search",
        "web-search": "Web Search",
        "web-links-search": "Existing customers only · Web Links Search (use search-api)",
        "x-links-search": "Existing customers only · X Links Search (use x-search)",
        "x-posts-by-urls": "Get X Posts by URLs",
        "x-post-by-id": "Get X Post by ID",
        "x-posts-by-user": "Search X Posts by User",
        "x-post-retweeters": "List X Post Retweeters",
        "x-user-posts": "Get X User Timeline",
        "x-user-replies": "Get X User Replies",
        "x-post-replies": "Get X Post Replies",
        extract: "Extract Page Content",
        "web-crawl": "Crawl Web Page (Legacy)",
        "x-trends": "Get X Trends",
        "people-search": "People Search",
        "people-search-status": "Get People Search Status",
        "people-search-pause": "Pause People Search",
        "people-search-resume": "Resume People Search",
        "people-search-cancel": "Cancel People Search",
        "people-search-tasks": "List People Search Tasks",
        "people-profiles": "List People Found",
        "people-search-export": "Export People Found",
        "search-api": "Search API",
        tiktok: "TikTok",
        facebook: "Facebook",
        instagram: "Instagram",
        "company-search": "Company Search",
        "company-enrich": "Company Enrich",
        "company-search-status": "Get Company Search Status",
        "company-search-pause": "Pause Company Search",
        "company-search-resume": "Resume Company Search",
        "company-search-cancel": "Cancel Company Search",
        "company-search-tasks": "List Company Search Tasks",
        youtube: "YouTube",
        reddit: "Reddit",
        threads: "Threads",
        "monitor-create": "Track Mentions: Create Monitor",
        "monitor-estimate": "Track Mentions: Estimate Cost",
        "monitor-list": "Track Mentions: List Monitors",
        "monitor-get": "Track Mentions: Get Monitor",
        "monitor-update": "Track Mentions: Update Monitor",
        "monitor-delete": "Track Mentions: Delete Monitor",
        "monitor-trigger": "Track Mentions: Run Now",
        "monitor-runs": "Track Mentions: List Runs",
        "monitor-run": "Track Mentions: Get Run",
        "monitor-items": "Track Mentions: List Items",
        "monitor-webhook-test": "Track Mentions: Test Webhook",
        "monitor-webhook-rotate-secret": "Track Mentions: Rotate Webhook Secret",
    };
    // people-search, company-search, and company-enrich spend the user's balance but delete
    // nothing; pause and resume undo each other; only cancel cannot be undone. status, tasks,
    // profiles, and export only read. monitor-create and monitor-trigger queue billed runs;
    // monitor-update and monitor-delete overwrite or remove a monitor; rotate replaces the
    // signing secret; webhook-test sends one more delivery; the other monitor tools only read.
    const people = {
        "people-search": { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        "people-search-status": { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
        "people-search-tasks": { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
        "people-profiles": { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
        "people-search-export": { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
        "people-search-pause": { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
        "people-search-resume": { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
        "people-search-cancel": { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
        "company-search": { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        "company-enrich": { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        "company-search-status": { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
        "company-search-tasks": { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
        "company-search-pause": { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
        "company-search-resume": { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
        "company-search-cancel": { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
        "monitor-create": { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        "monitor-estimate": { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
        "monitor-list": { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
        "monitor-get": { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
        "monitor-update": { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
        "monitor-delete": { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
        "monitor-trigger": { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        "monitor-runs": { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
        "monitor-run": { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
        "monitor-items": { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
        "monitor-webhook-test": { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        "monitor-webhook-rotate-secret": { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    };
    await withFakeClient({}, async (client) => {
        const listed = await client.listTools();
        assert.equal(listed.tools.length, 52);
        assert.equal(listed.tools.some((tool) => tool.name === "people-search-control"), false);
        for (const name of Object.keys(people)) {
            assert.ok(listed.tools.some((tool) => tool.name === name), name);
        }
        for (const tool of listed.tools) {
            assert.equal(tool.title, expected[tool.name], tool.name);
            assert.equal(tool.annotations?.title, expected[tool.name], tool.name);
            const hints = people[tool.name] ?? { readOnlyHint: true, destructiveHint: false };
            for (const [hint, value] of Object.entries(hints)) {
                assert.equal(tool.annotations?.[hint], value, `${tool.name} ${hint}`);
            }
            assert.equal(tool.annotations?.openWorldHint, true, tool.name);
        }
    });
});

test("search and fetch map web results into the page lookup shape", async () => {
    const calls = [];
    const fake = {
        async webSearch(payload) {
            calls.push(["webSearch", payload]);
            return {
                data: [
                    { title: "Docs", link: "https://desearch.ai/docs", snippet: "sdk" },
                    { title: "Skip", link: "not a url" },
                    { title: "Docs again", link: "https://desearch.ai/docs", snippet: "dup" },
                ],
            };
        },
        async extract(payload) {
            calls.push(["extract", payload]);
            return "Page text";
        },
    };
    await withFakeClient(fake, async (client) => {
        const listed = await client.listTools();
        const search = listed.tools.find((tool) => tool.name === "search");
        const fetchTool = listed.tools.find((tool) => tool.name === "fetch");
        assert.deepEqual(search.inputSchema.required, ["query"]);
        assert.equal(search.outputSchema.properties.results.type, "array");
        assert.deepEqual(fetchTool.inputSchema.required, ["id"]);
        assert.equal(fetchTool.outputSchema.required.includes("text"), true);

        const found = await client.callTool({
            name: "search",
            arguments: { query: "desearch sdk" },
        });
        assert.equal(found.isError, undefined);
        assert.deepEqual(found.structuredContent, {
            results: [{ id: "https://desearch.ai/docs", title: "Docs", url: "https://desearch.ai/docs" }],
        });
        assert.equal(JSON.parse(textOf(found)).results[0].url, "https://desearch.ai/docs");

        const page = await client.callTool({
            name: "fetch",
            arguments: { id: "https://desearch.ai/docs" },
        });
        assert.equal(page.structuredContent.text, "Page text");
        assert.equal(page.structuredContent.url, "https://desearch.ai/docs");
        assert.equal(page.structuredContent.metadata.source, "desearch");

        const rejected = await client.callTool({
            name: "fetch",
            arguments: { id: "docs-1" },
        });
        assert.equal(rejected.isError, true);
        assert.match(textOf(rejected), /http or https URL/);
    });
    assert.deepEqual(calls, [
        ["webSearch", { query: "desearch sdk" }],
        ["extract", { url: "https://desearch.ai/docs", format: "text" }],
    ]);
});

test("web-search accepts start: null as 0 and still accepts an omitted start", async () => {
    const calls = [];
    const fake = {
        async webSearch(payload) {
            calls.push(["webSearch", payload]);
            return { data: [] };
        },
        async xSearch(payload) {
            calls.push(["xSearch", payload]);
            return [];
        },
    };
    const people = {
        async startSearch(platform, body, idempotencyKey) {
            calls.push(["startSearch", platform, body, idempotencyKey]);
            return {
                status: 202,
                data: { task_id: "3f1c2b9e-8d4a-4c1e-9b7a-2e5f6a7b8c9d", platform, status: "queued" },
            };
        },
    };
    const companies = {
        async startSearch(body, idempotencyKey) {
            calls.push(["startCompanySearch", body, idempotencyKey]);
            return {
                status: 202,
                data: { task_id: "5b33f3ee-168b-4780-9c8e-63a626781872", search_type: "company_search", status: "queued" },
            };
        },
        async startEnrich(body, idempotencyKey) {
            calls.push(["startCompanyEnrich", body, idempotencyKey]);
            return {
                status: 202,
                data: { task_id: "5b33f3ee-168b-4780-9c8e-63a626781872", search_type: "company_enrich", status: "queued" },
            };
        },
    };
    const server = createDesearchMcpServer("test-key", fake, people, companies);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "null-optionals", version: "0.0.1" });
    try {
        await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
        const listed = await client.listTools();
        assert.equal(listed.tools.length, 52);
        const webSearch = listed.tools.find((tool) => tool.name === "web-search");
        assert.equal(webSearch.inputSchema.properties.start.type, "integer");
        assert.equal(webSearch.inputSchema.properties.start.minimum, 0);
        assert.match(webSearch.inputSchema.properties.start.description, /Omit for the first page/);
        assert.deepEqual(webSearch.inputSchema.required, ["query"]);

        const withNull = await client.callTool({
            name: "web-search",
            arguments: { query: "desearch", start: null },
        });
        assert.equal(withNull.isError, undefined, textOf(withNull));

        const omitted = await client.callTool({
            name: "web-search",
            arguments: { query: "desearch" },
        });
        assert.equal(omitted.isError, undefined, textOf(omitted));

        const rejected = await client.callTool({
            name: "web-search",
            arguments: { query: "desearch", start: -1 },
        });
        assert.equal(rejected.isError, true);
        assert.match(textOf(rejected), /Input validation error/);

        const x = await client.callTool({
            name: "x-search",
            arguments: { query: "bittensor", count: null, user: null, verified: null },
        });
        assert.equal(x.isError, undefined, textOf(x));

        const peopleSearch = await client.callTool({
            name: "people-search",
            arguments: {
                platform: "x",
                query: "skincare creators",
                count: null,
                min_followers: null,
                verified_only: null,
            },
        });
        assert.equal(peopleSearch.isError, undefined, textOf(peopleSearch));

        const companySearch = await client.callTool({
            name: "company-search",
            arguments: {
                query: "fintech startups",
                count: null,
                roles: null,
                countries: null,
                require: null,
                infer_emails: null,
                metadata: null,
                idempotency_key: null,
            },
        });
        assert.equal(companySearch.isError, undefined, textOf(companySearch));

        const companyEnrich = await client.callTool({
            name: "company-enrich",
            arguments: { domains: ["acme.com"], roles: null, verify_emails: null },
        });
        assert.equal(companyEnrich.isError, undefined, textOf(companyEnrich));
    } finally {
        await client.close();
        await server.close();
    }

    assert.deepEqual(calls, [
        ["webSearch", { query: "desearch", start: 0 }],
        ["webSearch", { query: "desearch", start: undefined }],
        ["xSearch", { query: "bittensor", sort: "Top", count: 20 }],
        ["startSearch", "x", { query: "skincare creators" }, undefined],
        ["startCompanySearch", { query: "fintech startups" }, undefined],
        ["startCompanyEnrich", { domains: ["acme.com"] }, undefined],
    ]);
});

test("an empty API key does not call Desearch", async () => {
    let called = false;
    const fake = new Proxy(
        {},
        {
            get() {
                return async () => {
                    called = true;
                    throw new Error("Desearch was called");
                };
            },
        }
    );
    const server = createDesearchMcpServer("", fake, fake, fake);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "tools", version: "0.0.1" });
    try {
        await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
        const result = await client.callTool({
            name: "web-search",
            arguments: { query: "should-not-run" },
        });
        assert.equal(result.isError, true);
        assert.match(textOf(result), /API key required/);
        const people = await client.callTool({
            name: "people-search",
            arguments: { platform: "tiktok", query: "should-not-run" },
        });
        assert.equal(people.isError, true);
        assert.match(textOf(people), /API key required/);
        for (const [name, args] of [
            ["company-search", { query: "should-not-run" }],
            ["company-enrich", { domains: ["should-not-run.com"] }],
        ]) {
            const company = await client.callTool({ name, arguments: args });
            assert.equal(company.isError, true, name);
            assert.match(textOf(company), /API key required/, name);
        }
        assert.equal(called, false);
    } finally {
        await client.close();
        await server.close();
    }
});
