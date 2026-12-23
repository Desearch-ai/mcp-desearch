# Desearch MCP Server

[![npm version](https://badge.fury.io/js/desearch-mcp-server.svg)](https://www.npmjs.com/package/desearch-mcp-server)
[![GitHub stars](https://img.shields.io/github/stars/Desearch-ai/mcp-desearch?style=social)](https://github.com/Desearch-ai/mcp-desearch/stargazers)
[![As seen on Open Source Alternatives](https://www.opensourcealternatives.to/badge-osa.svg)](https://www.opensourcealternatives.to)

If Desearch is useful, a [star](https://github.com/Desearch-ai/mcp-desearch/stargazers) helps others find it.

Remote: `https://mcp.desearch.ai/mcp` with header `Authorization: Bearer <DESEARCH_API_KEY>`.

Local: `npx -y desearch-mcp-server@latest` with env `DESEARCH_API_KEY`.

[Get a key](https://console.desearch.ai/api-keys).

## Find Desearch on

- [Official MCP Registry](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.Desearch-ai/mcp-desearch)
- [Glama](https://glama.ai/mcp/servers/Desearch-ai/mcp-desearch)
- [VoltAgent official MCP servers](https://github.com/VoltAgent/official-mcp-servers#search-and-research)
- [Gemini CLI extensions](https://geminicli.com/extensions/)
- [Raycast MCP Registry](https://www.raycast.com/raycast/model-context-protocol-registry)

## Demo

Prompt: Search the web for what the Model Context Protocol is.

`search-api` takes `query` (required) and optional `count` (10, 15 or 20), `mode`, dates, domain filters, `summary` and `page_text` (see [Search API](#web-search-and-extract)).

```json
{
    "name": "search-api",
    "arguments": {
        "query": "Model Context Protocol",
        "count": 10
    }
}
```

Example output (one of the 10 results shown, its passage shortened):

```json
{
    "results": [
        {
            "url": "https://modelcontextprotocol.io/specification/2024-11-05/index",
            "title": "Specification - Model Context Protocol",
            "published_date": "2024-11-05",
            "highlights": [
                "Model Context Protocol (MCP) is an open protocol that enables seamless integration between LLM applications and external data sources and tools. ..."
            ]
        }
    ],
    "meta": { "notices": [] },
    "cost_usd": 0.003,
    "usage_count": 10,
    "service": "Search API",
    "currency": "USD"
}
```

The tool returns that JSON as pretty-printed text in a first text block, then a second text block with the cost, and the cost again in `_meta`: `{ "content": [{ "type": "text", "text": "<json above>" }, { "type": "text", "text": "Cost of this call: $0.003 from the Desearch balance." }], "_meta": { "cost_usd": 0.003, "usage_count": 10 } }`.

Hosted `https://mcp.desearch.ai/mcp` offers Web Search (the Search API: ranked pages with the best-matching passage), page extraction, People Search (find people and creators on X, YouTube, LinkedIn, and TikTok), Company Search (find companies on the web, or enrich domains you have, with their public contacts and leaders), and, after sign-in or with a key, the Desearch Agents tools. Bring your own Desearch API key. Web Search and Extract on `/mcp` do not search or read X or social network pages.

Tool count on the hosted server, from a keyless `tools/list`:

- `https://mcp.desearch.ai/mcp`: 19 tools. With your key or after sign-in it also lists the 43 `agent-*` tools (62 in all).
- `https://mcp.desearch.ai/mcp/search`: the same 19 tools, never the Agents tools.
- `https://mcp.desearch.ai/mcp/web`: 4 tools, `search-api`, `search`, `fetch` and `extract`.

Other hosted addresses for the [legacy tools](#legacy-tools-self-hosted-with-desearch_mcp_legacy_tools1-or-npm-0150): `/mcp/x` (the 19 plus 10 X read tools, 29), `/mcp/social` (X and social reads only, 15) and `/mcp/full` (48, plus the Agents tools after sign-in or with a key). See [Tools on the hosted endpoint](#tools-on-the-hosted-endpoint).

Self-hosted: the npm package `desearch-mcp-server@0.15.0` still lists the older 52 tools until the next release, which brings the 19-tool list to `/mcp` and stdio. On a server built from this repository, `DESEARCH_MCP_LEGACY_TOOLS=1` brings back the old tools on `/mcp` and stdio. In both cases the `agent-*` tools are added only when `DESEARCH_AGENTS_LINK_URL` and `DESEARCH_AGENTS_API_BASE` are set and the request carries a key.

## Tools

The Desearch MCP server includes the following tools.

Lookup tools, including `search` and `fetch`, set `readOnlyHint: true`, `destructiveHint: false`, and `openWorldHint: true`. `search-api`, `tiktok`, `facebook`, `instagram`, `youtube`, `reddit`, `threads`, `people-search-status`, `people-search-tasks`, `people-profiles`, `people-search-export`, and `balance` are lookups too. `people-search` starts a paid job billed to the user's Desearch balance, so `readOnlyHint` is false; it creates a new task and does not delete or overwrite anything, so `destructiveHint` is false. `people-search-pause` and `people-search-resume` change a task's state and undo each other, so `readOnlyHint` and `destructiveHint` are false and `idempotentHint` is true. Pausing loses no data (people found so far stay readable and the search keeps its progress) and changes no billing (nothing is charged or refunded; the reservation stays until the search ends), and resume continues from where the search stopped with no new charge. The caveat: the API cancels a search paused for more than 7 days, and a cancelled search cannot be resumed, so a pause is reversible only within those 7 days. `people-search-cancel` cannot be undone, so `readOnlyHint` is false and `destructiveHint` and `idempotentHint` are true. The Company Search tools follow the same rules: `company-search` and `company-enrich` start paid jobs (`readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`), `company-search-status` and `company-search-tasks` are lookups, `company-search-pause` and `company-search-resume` set `destructiveHint: false` and `idempotentHint: true` (with the same 7-day caveat), and `company-search-cancel` sets `destructiveHint: true` and `idempotentHint: true`. Among the Monitors tools, `monitor-estimate`, `monitor-list`, `monitor-get`, `monitor-runs`, `monitor-run`, and `monitor-items` are lookups. `monitor-create` and `monitor-trigger` queue billed runs and delete nothing (`readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`). `monitor-update` overwrites settings and `monitor-delete` removes a monitor for good, so both set `destructiveHint: true` and `idempotentHint: true`. `monitor-webhook-rotate-secret` replaces the signing secret (`destructiveHint: true`, `idempotentHint: false`), and `monitor-webhook-test` sends one more delivery to your endpoint (`readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`). `openWorldHint` is true on every tool because the call reaches a live external source.

### Web Search and Extract

-   **Search API** (`search-api`): Web search on the Desearch index (`POST /search`): ranked pages, each with its title, URL, publication date when known, and the passage that best matches the query, plus an optional short answer with numbered citations. Arguments: `query` (required, 1–2000 characters), `mode` (optional, `fast` or `balanced`, API default `balanced`), `count` (optional, 10, 15, or 20), `start_date` and `end_date` (optional, YYYY-MM-DD), `highlights` (optional, default `true`), `page_text` (optional, default `false`; adds each page's full text), `include_domains` (optional, at most 100), `exclude_domains` (optional, at most 1,200; wins over `include_domains`), `summary` (optional, default `false`). Returns `summary` first when requested (`{ text, citations: [{ index, url, title }] }`; `[n]` in `text` refers to `citations[].index`; `null` with `meta.notices` `Summary unavailable.` when it could not be written), then `results`, `meta` (`notices`), `cost_usd`, `usage_count`, `service`, and `currency`. The summary has no extra charge.
-   **Search** (`search`): Web search that returns `{ results: [{ id, title, url }] }`. Argument: `query` (required). `id` is the result URL.
-   **Fetch Page** (`fetch`): Read a public page as text. Arguments: `id` (required, an `http` or `https` URL from `search`), `query` (optional: only the page's opening lines and the passages that match it), `offset` (optional: where to continue a long page). A long page comes back 20,000 characters at a time, with `metadata.next_offset`.
-   **Extract** (`extract`): Read a public URL as text or HTML. Preferred over crawl. Arguments: `url` (required), `format` (optional, `text`, `markdown` or `html`), `js` (optional), `wait` (optional milliseconds), `full_page` (optional, `text` only: every visible section of the page instead of its main content). Errors carry an `error_code`: `js_required` (retry with `js: true`), `blocked` (the site refused or showed a bot check), `page_not_found`.

### People Search and Company Search

-   **People Search** (`people-search`): Start a paid job billed to the user's Desearch balance: a search for people who match a plain-language description. Arguments: `platform` (required: `x`, `youtube`, `linkedin`, or `tiktok`), `query` (required, 3–1000 characters), `count` (optional, 5–200, API default 25), `min_score` (optional, 0–100), `exclude` (optional handles), `metadata` (optional labels, below), `idempotency_key` (optional), `max_cost_usd` (optional search budget in USD, more than 0 and up to 100; set it only with the user's agreement: the search then goes on until it delivers `count` or spends the budget, and bills its search effort up to the budget even when it finds few people or none), and that platform's filters (below). Returns the `task_id`, status, and `reserved_cost_usd` (`count` times the platform's per-person price at the time of the call, or the whole `max_cost_usd`; prices at https://desearch.ai/pricing); the ended task carries `final_cost_usd`. Public data only: public X posts and profile fields, public YouTube channel pages plus the creator's own website for publicly listed contact details, public LinkedIn posts and profiles, and public TikTok videos and profiles. Contacts are only those the person lists publicly.
-   **People Search Status** (`people-search-status`): A task's status, progress, and cost, plus a page of the people found so far. Arguments: `task_id` (required), `cursor` (optional, `next_cursor` from the previous call), `limit` (optional, 1–100, default 25), `include_people` (optional, default `true`). Free; it reads a search you already started (people come from public profiles and posts).
-   **Pause People Search** (`people-search-pause`): Pause a task. A queued search pauses at once; a running one finishes its current batch first. No data is lost and billing does not change; `people-search-resume` continues where it stopped with no new charge. A search paused for more than 7 days is cancelled by the API and can no longer be resumed. Argument: `task_id` (required). Free.
-   **Resume People Search** (`people-search-resume`): Resume a paused task from where it stopped, with no new charge. Works only on a paused search within 7 days of pausing (409 otherwise). Argument: `task_id` (required). Free.
-   **Cancel People Search** (`people-search-cancel`): Stop a task for good. You pay only for the people it already delivered; the rest of the reservation is returned. Cannot be undone. Argument: `task_id` (required). Free.
-   **List People Search Tasks** (`people-search-tasks`): Your searches, newest first. Arguments: `platform` (optional), `status` (optional list, for example `["running", "paused"]`), `limit` (optional, 1–100), `cursor` (optional), `metadata` (optional, up to 3 labels a task must have, for example `{"campaign": "q4-outbound"}`). Free; lists tasks, not the people they found.
-   **List People Found** (`people-profiles`): Everyone your own searches found on one platform, one entry per person, with the search that found them. Runs no new search and queries no outside source. Arguments: `platform` (required), `q` (optional text in name, handle, bio, or location), `sort` (optional: `score`, `recent`, or `audience`), `limit` (optional, 1–200, default 25), `cursor` (optional), and the filters `has` (channels every person must have: `email`, `website`, `x`, `linkedin`, `instagram`, `youtube`, `tiktok`), `min_audience`, `max_audience`, `min_score`, `location`, `verified`. Free.
-   **Export People Found** (`people-search-export`): The people your searches found as CSV or JSON Lines text. Pass `task_id` to export one search, or `platform` (without `task_id`) to export everyone found on that platform, with the same `q`, `sort`, and filters as `people-profiles`. Arguments: `task_id` or `platform`, `format` (optional, `csv` or `jsonl`, default `csv`), `has`, `min_audience`, `max_audience`, `min_score`, `location`, `verified`, `q` and `sort` (platform export only), `max_rows` (optional, 1–1000, default 100). The reply is a note, then the file text cut at a row boundary to `max_rows` rows and 50,000 characters; the note says how many rows were cut. Free.
-   **Company Search** (`company-search`): Start a paid job billed to the user's Desearch balance: find companies on the web that match a plain-language description and collect each one's public contact data. Arguments: `query` (required, 3–1000 characters), `count` (optional, 5–200, API default 25), `min_score` (optional, 0–100), `exclude` (optional domains or URLs, up to 1000), `countries` (optional ISO 3166-1 alpha-2 codes or names, up to 20), `require` (optional: `email`, `phone`, `linkedin`, `leader`, `leader_email`), `roles` (optional, below), `infer_emails` (optional, default `true`), `verify_emails` (optional, default `true`), `metadata` (optional labels, as on `people-search`), `idempotency_key` (optional), `max_cost_usd` (optional search budget in USD, more than 0 and up to 100; set it only with the user's agreement), `continue_from` (optional `task_id` of an ended Company Search, to find only new companies). `countries` and `require` are sent as the API's `filters`. Returns the `task_id`, status, and `reserved_cost_usd` (`count` times the Company Search per-company price at the time of the call, or the whole `max_cost_usd`; prices at https://desearch.ai/pricing); the ended task carries `final_cost_usd`. A query that names companies with their websites ("Restrict this search to Acme (acme.com.au) and Beta (beta.co.uk). Return only those.") checks only those domains. Public data only: each company's own website, public web search results, and public LinkedIn profiles of its leaders.
-   **Company Enrich** (`company-enrich`): Start a paid job billed to the user's Desearch balance: the same public contact data for companies you already know. Arguments: `domains` (required, 1–200 domains or URLs; reduced to the host without `www.`, lowercased, deduplicated), `roles`, `infer_emails`, `verify_emails`, `metadata`, `idempotency_key` (all optional). One company per domain, with `score: null`. Reserves one company per domain sent at the Company Enrich per-company price; duplicates and companies it does not deliver are returned when the task ends.
-   **Company Search Status** (`company-search-status`): A Company Search or Company Enrich task's status, progress, and cost, plus a page of the companies delivered so far. Arguments: `task_id` (required), `cursor` (optional, `next_cursor` from the previous call), `limit` (optional, 1–100, default 10), `include_companies` (optional, default `true`; `false` leaves out every company, including the ones held for review in `progress.review`). Free.
-   **Pause Company Search** (`company-search-pause`): Pause a task. No data is lost and billing does not change; `company-search-resume` continues where it stopped with no new charge. A task paused for more than 7 days is cancelled by the API. Argument: `task_id` (required). Free.
-   **Resume Company Search** (`company-search-resume`): Resume a paused task from where it stopped, with no new charge (409 when it is not paused). Argument: `task_id` (required). Free.
-   **Cancel Company Search** (`company-search-cancel`): Stop a task for good. You pay only for the companies it already delivered (a search with `max_cost_usd`: its search effort so far when that is more, up to the budget); the rest of the reservation is returned. Cannot be undone. Argument: `task_id` (required). Free.
-   **List Company Search Tasks** (`company-search-tasks`): Your Company Search and Company Enrich tasks, newest first. Arguments: `type` (optional, `search` or `enrich`), `status` (optional list), `limit` (optional, 1–100), `cursor` (optional), `metadata` (optional, up to 3 labels, exact match). Free; People Search tasks are not listed here.

### Legacy tools (self-hosted with `DESEARCH_MCP_LEGACY_TOOLS=1`, or npm 0.15.0)

Hosted `/mcp`, `/mcp/search` and `/mcp/web` do not list these tools and refuse them when called by name. On the hosted server, `/mcp/full` lists all of them except `ai-search`, `web-links-search`, `x-links-search` and `web-crawl`; `/mcp/x` adds the X read tools to the `/mcp` list; `/mcp/social` lists only the X read tools and the six social tools (see [Tools on the hosted endpoint](#tools-on-the-hosted-endpoint)).

-   **AI Search** (`ai-search`), deprecated: use `search-api` for web pages, or `x-search` for X posts. X (Twitter) posts and web (from the Desearch index) with relevant links and an optional AI summary, kept for existing users. Web results are capped at 20 per request. `tools` uses short source ids (`web`, `twitter`, `arxiv`, `wikipedia`, `hackernews`, `reddit`). Older labels such as `Web Search`, `ArXiv Search`, `Wikipedia Search`, `Hacker News Search`, and `Reddit Search` are still accepted and sent as the short id. `youtube` is not accepted. Default is `["web", "twitter"]`.
-   **X Search** (`x-search`): Tweet search on X. Arguments: `query` (required), `count` (optional, 1–100, default 20), `sort` (optional, `Top` (default) or `Latest`), `cursor` (optional, `next_cursor` from the previous page). Optional filters: `user`, `start_date`, `end_date` (YYYY-MM-DD), `lang`, `verified`, `blue_verified`, `is_quote`, `is_video`, `is_image`, `min_retweets`, `min_replies`, `min_likes`.
-   **Web Search** (`web-search`): SERP-style web search. Arguments: `query` (required), `start` (optional pagination offset).
-   **Web Links Search** (`web-links-search`): Deprecated; use `search-api`. Web link search on `POST /desearch/ai/search/links/web`. Arguments: `prompt` (required), `tools` (optional, only `web`, default `["web"]`; `Web Search` is accepted and rewritten to `web`), `count` (optional, 10–200). The links/web API rejects other sources, so they are not in the enum.
-   **Web Crawl** (`web-crawl`): Same arguments as `extract`, on the legacy `/web/crawl` route. The SDK marks `webCrawl` deprecated in favor of `extract`; this tool stays so that route remains reachable. Prefer `extract` for new integrations.
-   **X Links Search** (`x-links-search`): AI search for X post links. Arguments: `prompt` (required), `count` (optional, 10–200).
-   **X Posts By URLs** (`x-posts-by-urls`): Full posts for a list of URLs. Argument: `urls` (required).
-   **X Post By ID** (`x-post-by-id`): One post by ID. Argument: `id` (required).
-   **X Posts By User** (`x-posts-by-user`): Posts by a user, ranked by relevance. Arguments: `user` (required), `query` (optional), `count` (optional, 1–100), `cursor` (optional).
-   **X Post Retweeters** (`x-post-retweeters`): Users who retweeted a post. Arguments: `id` (required), `cursor` (optional).
-   **X User Posts** (`x-user-posts`): A user's timeline. Arguments: `username` (required), `cursor` (optional).
-   **X User Replies** (`x-user-replies`): Posts and replies by a user, newest first. Arguments: `user` (required), `count` (optional, 1–100), `query` (optional), `cursor` (optional).
-   **X Post Replies** (`x-post-replies`): Replies to a post, newest first. Arguments: `post_id` (required), `count` (optional, 1–100), `query` (optional), `cursor` (optional).
-   **X Trends** (`x-trends`): Trending topics for a location. Arguments: `woeid` (required), `count` (optional, 30–100).

`x-search`, `x-posts-by-user`, `x-user-replies`, and `x-post-replies` return one page. When there is another, the result has one more text part, `{ "next_cursor": "...", "next": "..." }`: send `next_cursor` back as `cursor` with the same other arguments for the next page (a cursor works for 24 hours). `x-search` and `x-posts-by-user` read X in whole pages of up to 20 posts and return every post on the pages they read, each one billed: `count` 5 can return up to 20 posts, `count` 50 up to 60. `x-user-replies` and `x-post-replies` return at most `count`.

The X read tools above that return posts or users (`x-search`, `x-posts-by-user`, `x-post-retweeters`, `x-user-posts`, `x-user-replies`, `x-post-replies`) cost $0.15 per 1,000 posts returned and take `compact` (optional): `true` returns each post as who posted (name, handle, bio, location, followers), its text, link, date and counts, about a tenth of the size; `false` returns every field. Without it, a result longer than 40,000 characters of JSON comes back compact, with a second text part that says so, because longer results go over what most assistants can read at once.
-   **TikTok** (`tiktok`): Public TikTok data. `action` (required) picks the route: `search` (`query`; optional `count`, `sort`, `cursor`), `post` (`id`), `profile` (`username`), `profile_posts` (`username`; optional `count`, `cursor`), `comments` (`video_id`; optional `count`, `cursor`), `hashtag` (`tag`; optional `count`, `cursor`), `trending` (optional `region`, `count`). See [TikTok, Facebook, and Instagram](#tiktok-facebook-and-instagram).
-   **Facebook** (`facebook`): Public Facebook data. `action` (required): `search` (`query`; optional `count`, `sort`: `impressions`, the API default, or `recent`; `cursor`) and `hashtag` (`tag`; optional `count`, `cursor`) return Meta Ad Library ads, not organic posts; `post` (`id`), `profile` (`profile_id`, a page or profile ID or public handle), `profile_posts` (`profile_id`; optional `count`, `cursor`), `comments` (`post_id`; optional `count`, `cursor`).
-   **Instagram** (`instagram`): Public Instagram data. `action` (required): `search` (`query`; optional `count`; profiles, one page, no cursor), `media` (`id`: shortcode, numeric ID, or URL), `profile` (`username`), `profile_posts` (`username`; optional `count`, `cursor`), `comments` (`shortcode`, the code in the post URL; optional `count`, `cursor`), `hashtag` (`tag`; optional `count`, `cursor`).
-   **YouTube** (`youtube`): Public YouTube data. `action` (required): `search` (`query`; optional `type`, `upload_date`, `sort_by`, `duration`, `cursor`; videos, Shorts, live streams, channels, and playlists, each with a `type`), `video` (`id`: video or Short ID or URL), `transcript` (`video_id`; optional `language`), `comments` (`video_id`; optional `order`, `cursor`), `channel` (`handle`, with or without `@`, or a `UC...` channel ID), `channel_videos` (`handle`; optional `sort`, `cursor`). See [YouTube, Reddit, and Threads](#youtube-reddit-and-threads).
-   **Reddit** (`reddit`): Public Reddit data. `action` (required): `search` (`query`; optional `sort`, `timeframe`, `cursor`), `subreddit` (`name`, case-sensitive), `subreddit_posts` (`name`; optional `sort`, `timeframe`, `cursor`), `post` (`id`: post ID or URL), `comments` (`post_id`; optional `cursor`).
-   **Threads** (`threads`): Public Threads data. `action` (required): `search` (`query`; optional `start_date`, `end_date`), `search_users` (`query`), `profile` (`username`), `profile_posts` (`username`), `post` (`id`: post URL or shortcode). One page each; no cursor.
-   **Track Mentions: Create Monitor** (`monitor-create`): Create a monitor that reruns a search on a schedule and keeps only new, relevant items. Arguments: `query` (required, 3–500 characters), `name` (optional, up to 120), `criteria` (optional, up to 5 conditions of up to 300 characters), `sources` (optional: `web`, `x`, `reddit`, `youtube`, `threads`, `tiktok`, `instagram`, `facebook`, `meta_ads`; API default `["web", "x"]`), `interval` (optional: `1h`, `3h`, `6h`, `12h`, `1d`, `7d`; API default `1d`), `web_count` (optional: 10, 15, or 20), `x_count` (optional, 1–100), `x_lang` (optional), `x_min_likes` (optional), `x_accounts`, `reddit_subreddits`, `youtube_channels`, `tiktok_accounts`, `threads_accounts` (optional watched accounts, up to 10 each), `tiktok_hashtags` and `instagram_hashtags` (optional watched hashtags, up to 10 each), `instagram_accounts` (up to 10; `instagram` needs accounts or hashtags) and `facebook_pages` (1–10, required with the `facebook` source), `tiktok_count` (optional: 10, 20, or 30), `meta_ads_count` (optional: 10, 20, or 30), `min_score` (optional, 0–100, API default 60), `summary` (optional), `webhook_url` and `webhook_events` (optional), `metadata` (optional, up to 20 labels), `monthly_limit_usd` (optional, 1–10,000 USD, at most 2 decimals: the most it may spend in a calendar month, UTC), `run_now` (optional, API default `true`). The per-source options are sent as the API's `options`. Free; with `run_now` the first run is queued and billed when it ends. Returns `webhook_secret` once when `webhook_url` is set.
-   **Track Mentions: Estimate Cost** (`monitor-estimate`): The most one run can cost (`max_run_cost_usd`), runs per month, the most a month can cost, and a breakdown. Arguments: `sources`, `web_count`, `x_count`, `x_accounts`, `reddit_subreddits`, `youtube_channels`, `tiktok_count`, `tiktok_accounts`, `tiktok_hashtags`, `threads_accounts`, `instagram_accounts`, `instagram_hashtags`, `facebook_pages`, `meta_ads_count`, `summary`, `interval` (all optional). The breakdown is per source plus screening and summary. Free.
-   **Track Mentions: List Monitors** (`monitor-list`): Your monitors, newest first. Arguments: `status` (optional list: `active`, `paused`), `limit` (optional, 1–100), `cursor` (optional). Returns `{ monitors, next_cursor }`. Free.
-   **Track Mentions: Get Monitor** (`monitor-get`): One monitor's settings, status and `paused_reason`, webhook (`url`, `events`, `consecutive_failures`, and `last_delivery`; never the secret), `monthly_limit_usd`, `spent_this_month_usd`, `items_this_month`, `next_run_at`, `last_run`, and totals. Argument: `monitor_id` (required). Free.
-   **Track Mentions: Update Monitor** (`monitor-update`): Change any setting of `monitor-create` except `run_now`, plus `status` (`active` or `paused`), `remove_webhook`, and `remove_monthly_limit` (sends `monthly_limit_usd: null`, which removes the monthly limit; a null `monthly_limit_usd` argument is treated as omitted). Arguments: `monitor_id` (required) and the settings to change. The per-source options replace the monitor's options as a whole; an update that leaves `instagram` without accounts or hashtags, or `facebook` without pages, is a 422. A new `webhook_url` returns a new `webhook_secret` once. Free.
-   **Track Mentions: Delete Monitor** (`monitor-delete`): Delete a monitor for good; a queued run is cancelled and its hold released. Argument: `monitor_id` (required). Free.
-   **Track Mentions: Run Now** (`monitor-trigger`): Queue one billed run now, also on a paused monitor (409 while a run is queued or running, or `monthly_limit_reached` when the run could pass this month's limit). Argument: `monitor_id` (required).
-   **Track Mentions: List Runs** (`monitor-runs`): A monitor's runs, newest first, with per-source stats (including `accounts_failed` and `hashtags_failed`, watched accounts and hashtags it could not read), how items were screened (`stats.screen`: `ai` or `keyword`), and cost. Arguments: `monitor_id` (required), `limit` (optional, 1–100), `cursor` (optional). Returns `{ runs, next_cursor }`. Free.
-   **Track Mentions: Get Run** (`monitor-run`): One run with the items it kept, most relevant first. Arguments: `monitor_id`, `run_id` (both required). Free.
-   **Track Mentions: List Items** (`monitor-items`): Everything a monitor kept, newest first. Arguments: `monitor_id` (required), `source` (optional, including `tiktok`, `instagram`, `facebook`, and `meta_ads`), `limit` (optional, 1–200), `cursor` (optional). Returns `{ items, next_cursor }`. Free.
-   **Track Mentions: Test Webhook** (`monitor-webhook-test`): Send a signed `monitor.test` event to the monitor's webhook and report what it answered (`delivered`, `status_code`, `error`, `duration_ms`); it does not change `webhook.last_delivery`. Argument: `monitor_id` (required). Free.
-   **Track Mentions: Rotate Webhook Secret** (`monitor-webhook-rotate-secret`): Replace the signing secret and return the new `webhook_secret` once. Argument: `monitor_id` (required). Free.
-   **Get Balance** (`balance`): What the Desearch account behind your API key can still spend: `{ balance_usd, currency }`. No arguments. Free, and not counted as usage. It already subtracts charges from the last minute and shows top-ups (card, TAO, Gamma) as soon as they are credited. A paid tool the balance cannot cover fails with `HTTP 402: Insufficient balance`. To keep an account funded automatically, read it on a schedule and top up below a threshold.

### Cost of each call

Every tool result from a billed Desearch API call carries that call's cost in the result's `_meta`: `cost_usd` (USD) and `usage_count` (billed units), from the API's `X-Desearch-Cost-Usd` and `X-Desearch-Usage-Count` response headers. This holds for every result shape, including tools whose result is a list or plain text (`x-search`, `x-posts-by-user`, `extract`). Because some clients never show `_meta` to the model, a successful call whose result carries a `_meta` cost also gets one more text block at the end of `content`: `Cost of this call: $<cost> from the Desearch balance.` (for `people-search`, `company-search` and `company-enrich` with a cost above zero: `Cost of this call: $<cost> held from the Desearch balance; the person pays only for what it delivers, and the rest comes back when it ends.`). The other content blocks are unchanged. `structuredContent` is unchanged, except that a `structuredContent.metadata` whose values are all strings (as on `fetch`) also gets `cost`, for example `"$0.0005 from the Desearch balance"`. A free call reports `cost_usd: 0`; a failed call and a call with no cost headers carry no `_meta` cost and no cost block. Example `tools/call` result:

```json
{
  "content": [
    { "type": "text", "text": "[ ... posts ... ]" },
    { "type": "text", "text": "Cost of this call: $0.0015 from the Desearch balance." }
  ],
  "_meta": { "cost_usd": 0.0015, "usage_count": 10 }
}
```

The full SDK method → endpoint → MCP tool map is in [docs/API_MCP_PARITY.md](docs/API_MCP_PARITY.md). Every public `desearch-js` 1.5 method is a tool. `latestTweets` was removed from the SDK (`GET /twitter/latest` in 1.0.1) and is not exposed. People Search, Company Search, Monitors, the TikTok, Facebook, Instagram, YouTube, Reddit, and Threads routes, and `POST /search` are not in `desearch-js` 1.5; those tools call the routes directly (`/desearch/people/*`, `/desearch/companies/*`, `/desearch/monitors/*`, and the rest), and the parity doc lists them too. The network stats routes (`/network/stats`) are not MCP tools.

### TikTok, Facebook, and Instagram

These are [legacy tools](#legacy-tools-self-hosted-with-desearch_mcp_legacy_tools1-or-npm-0150): hosted `/mcp` does not list them. On the hosted server they are on `/mcp/social` or `/mcp/full`.

`tiktok`, `facebook`, and `instagram` each take an `action` that picks one public route, plus that route's arguments. A missing argument, or one the action does not take, is refused before any request, with a message that lists what the action takes:

```text
TikTok error: tiktok action "comments" needs video_id. comments takes: video_id (required), count, cursor. No request was sent.
```

`post`, `profile`, and `media` return the item as the API sends it. List actions return `{ "results": [...], "next_cursor": ..., "next": ... }`. `next_cursor` is the API's `x-desearch-next-cursor` header; it is `null` on the last page. `count` (1–100) is a maximum: one page may hold fewer.

Prompt: show me the latest TikTok videos tagged #ai, then the next page.

```json
{ "name": "tiktok", "arguments": { "action": "hashtag", "tag": "ai", "count": 2 } }
```

```json
{
    "results": [
        { "id": "7620891413932166433", "url": "https://www.tiktok.com/@tiktok/video/7620891413932166433", "text": "caption text", "hashtags": ["ai"] }
    ],
    "next_cursor": "eyJ2IjoxLCJyb3V0ZSI6...",
    "next": "More results: call tiktok again with action \"hashtag\", the same tag, and cursor set to next_cursor, unchanged. A cursor works for 24 hours."
}
```

```json
{ "name": "tiktok", "arguments": { "action": "hashtag", "tag": "ai", "count": 2, "cursor": "eyJ2IjoxLCJyb3V0ZSI6..." } }
```

The cursor is opaque: send it back unchanged, on the same action with the same target (`query`, `username`, `profile_id`, `video_id`, `post_id`, `shortcode`, or `tag`), within 24 hours. Any other value returns HTTP 422 and is not charged. TikTok `trending` and Instagram `search` return one page and take no cursor. Facebook `search` and `hashtag` read the Meta Ad Library (ads), not organic posts; `search` takes `sort`: `impressions` (the API default, most seen first) or `recent` (Meta's monthly relevance grouping, which puts recently started ads first). Instagram `comments` takes the post shortcode (`DeuOR-CjKE9` in `https://www.instagram.com/p/DeuOR-CjKE9/`); a numeric media ID returns 404. A leading `@` on a username and `#` on a tag are removed.

### YouTube, Reddit, and Threads

These are [legacy tools](#legacy-tools-self-hosted-with-desearch_mcp_legacy_tools1-or-npm-0150): hosted `/mcp` does not list them. On the hosted server they are on `/mcp/social` or `/mcp/full`.

`youtube`, `reddit`, and `threads` work the same way: `action` picks one public route, and the action's arguments are checked before any request. Each call is billed per request, including an empty page (prices at https://desearch.ai/pricing). A 422 is not charged. A 404 or a 5xx is not charged unless the data source already charged for the read; `provider_unavailable` is never charged. An unknown YouTube channel is a 404 billed one request, or two on `channel_videos`, where a channel with no videos is also billed two.

| Tool | Actions that page (take `cursor`) | Single items | One page, no cursor |
| --- | --- | --- | --- |
| `youtube` | `search`, `comments`, `channel_videos` | `video`, `transcript`, `channel` | — |
| `reddit` | `search`, `subreddit_posts`, `comments` | `subreddit`, `post` | — |
| `threads` | — | `profile`, `post` | `search`, `search_users`, `profile_posts` (the latest posts only) |

Paging is the same as on TikTok: a list action returns `{ "results": [...], "next_cursor": ..., "next": ... }`, where `next_cursor` is the `x-desearch-next-cursor` response header. Send it back unchanged as `cursor`, on the same action with the same target, within 24 hours.

Prompt: find recent YouTube videos about bittensor, then read the transcript of the first one.

```json
{ "name": "youtube", "arguments": { "action": "search", "query": "bittensor", "type": "videos", "upload_date": "this_month" } }
```

```json
{ "name": "youtube", "arguments": { "action": "transcript", "video_id": "dQw4w9WgXcQ", "language": "en" } }
```

The transcript comes back as `{ "videoId", "language", "text", "segments": [{ "text", "startMs", "endMs", "startText" }] }`; a video without captions returns 404 (not charged unless the data source already charged for the read). `video`, `transcript`, and `comments` take a video ID or a full YouTube URL; `reddit` `post` and `comments` take a post ID (with or without `t3_`) or URL; `threads` `post` takes a post URL or shortcode. Reddit subreddit names are case-sensitive (`AskReddit`); a leading `r/` is removed. Reddit `sort` values depend on the action: `relevance`, `new`, `top`, or `comment_count` for `search`, and `best`, `hot`, `new`, `top`, or `rising` for `subreddit_posts` (`timeframe` applies to `top` there). `reddit` `comments` returns a tree: top-level comments with the `replies` Reddit loaded and `hasMoreReplies` when there are more.

### People Search

People Search finds X profiles, YouTube creators, LinkedIn members, or TikTok creators who match a plain-language description. Each person comes back with a fit score, one line on why they matched, their audience (followers, or subscribers on YouTube), location, and the public contacts and links the search found.

A search is a background task:

1. `people-search` starts a paid job billed to the user's Desearch balance and returns a `task_id` at once. It is the only billed People Search call. It reserves `count` people at the platform's per-person price (`reserved_cost_usd`). When the search ends you pay only for the people it delivered (a per-search minimum applies when it finds anyone; a search that finds no one is free), and the rest of the reservation is returned. Send the same `idempotency_key` to retry a call without starting, or paying for, a second search.
2. The search usually runs for 1 to 5 minutes. `people-search-status` returns its status, progress, cost, and the people found so far. People arrive while it runs: pass `next_cursor` back as `cursor` to get only the new ones. When `done` is `true` and `has_more` is `false`, you have everyone it found.
3. `people-search-pause`, `people-search-resume`, and `people-search-cancel` pause, resume, or cancel it. A cancelled search bills only the people it already delivered.

People found stay readable for 30 days after a search ends. `people-profiles` lists them per platform across all your searches, with filters such as `has: ["email"]`.

Search filters depend on the platform. A filter that does not apply is rejected before the billed call.

| Platform | Filters |
| --- | --- |
| `x` | `min_followers`, `max_followers`, `verified_only`, `active_within_days`, `countries`, `keywords`, `exclude_keywords` |
| `youtube` | `min_subscribers`, `max_subscribers`, `countries`, `require_contact`, `keywords`, `exclude_keywords` |
| `linkedin` | `min_followers`, `max_followers`, `countries`, `keywords`, `exclude_keywords` |
| `tiktok` | `min_followers`, `max_followers`, `require_contact`, `countries`, `min_engagement_rate`, `keywords`, `exclude_keywords` |

`require_contact` keeps only creators with a public email (on TikTok, in the bio). `keywords` and `exclude_keywords` take up to 20 words each. `active_within_days` (1–365) keeps people who posted on X within that many days; each X person shows `last_post_at`. `min_engagement_rate` (0–1, a fraction: 0.02 is 2%) keeps TikTok creators whose average likes, comments, and shares per recent post divided by followers is at least that; each person shows `engagement_rate`.

`metadata` labels a search with your own keys, for example `{"campaign": "q4-outbound", "workspace_id": "ws_42"}`. A search takes up to 10 keys; keys are 1–40 characters of `a-z`, `0-9`, `_`, `.` or `-`, and values are strings of up to 200 characters. A bad label is rejected before the billed call. The labels come back as `metadata` on the task, and `people-search-tasks` with `metadata: {"campaign": "q4-outbound"}` lists only the searches that carry them (up to 3 pairs, exact match). The search itself does not use them.

Prompt: find 10 TikTok skincare creators with a public email.

```json
{
    "name": "people-search",
    "arguments": {
        "platform": "tiktok",
        "query": "Skincare creators who review skincare products",
        "count": 10,
        "require_contact": true
    }
}
```

Example output:

```json
{
    "task_id": "3f1c2b9e-8d4a-4c1e-9b7a-2e5f6a7b8c9d",
    "platform": "tiktok",
    "status": "queued",
    "done": false,
    "query": "Skincare creators who review skincare products",
    "count": 10,
    "result_count": 0,
    "reserved_cost_usd": 0.5,
    "created_at": "2026-10-17T10:00:00Z",
    "cost_usd": 0.5,
    "currency": "USD",
    "next": "Searches usually take 1 to 5 minutes. Poll people-search-status with this task_id every 15 to 30 seconds; people appear while it runs."
}
```

Then poll with `{"task_id": "3f1c2b9e-8d4a-4c1e-9b7a-2e5f6a7b8c9d"}` on `people-search-status`:

```json
{
    "task_id": "3f1c2b9e-8d4a-4c1e-9b7a-2e5f6a7b8c9d",
    "platform": "tiktok",
    "status": "running",
    "stage": "processing",
    "done": false,
    "query": "Skincare creators who review skincare products",
    "count": 10,
    "result_count": 4,
    "progress": { "round": 1, "candidates_processed": 40, "qualified": 4 },
    "reserved_cost_usd": 0.5,
    "created_at": "2026-10-17T10:00:00Z",
    "people": [
        {
            "id": "tiktok:example_creator",
            "platform": "tiktok",
            "handle": "example_creator",
            "name": "Example Creator",
            "url": "https://www.tiktok.com/@example_creator",
            "audience": 48200,
            "location": "United States",
            "score": 88,
            "why": "Reviews sunscreens and moisturizers every week.",
            "contacts": [{ "type": "email", "value": "creator@example.com" }],
            "links": [{ "type": "instagram", "url": "https://instagram.com/example_creator" }],
            "evidence_url": "https://www.tiktok.com/@example_creator/video/1"
        }
    ],
    "next_cursor": "4",
    "has_more": false,
    "next": "Still searching. Wait 15 to 30 seconds, then call people-search-status again with cursor \"4\" to get only the people found since this call."
}
```

The output above is shortened to one person. `people-search-export` returns the same people as CSV or JSON Lines text (`GET /desearch/people/tasks/{task_id}/export`), cut to `max_rows` rows (default 100) and 50,000 characters, with a note first that says how many rows were cut:

```text
CSV export of task 3f1c2b9e-8d4a-4c1e-9b7a-2e5f6a7b8c9d: 250 rows. Showing the first 100 rows; 150 rows were cut by max_rows 100. For the whole file, call GET https://api.desearch.ai/desearch/people/tasks/3f1c2b9e-8d4a-4c1e-9b7a-2e5f6a7b8c9d/export?format=csv (plus the same filters) with your API key, or page through people with people-search-status or people-profiles.
```

When the search has ended, the task also says why and how complete it is, and each person says what their own profile confirms (0.3.2 and later):

```json
{
    "status": "completed",
    "done": true,
    "completion_reason": "cost_limit",
    "coverage_limited": true,
    "warnings": [
        { "code": "partial_enrichment", "platform": "linkedin", "attempted": 20, "failed": 7, "by_reason": { "not_found": 7 } }
    ],
    "people": [
        {
            "handle": "example_engineer",
            "score": 74,
            "fully_verified": false,
            "unverified_criteria": ["Profile fit: Software Engineer based in Georgia (unknown)"],
            "enrichment": "failed",
            "enrichment_error": "not_found"
        }
    ],
    "next": "Finished early: a budget stopped it (cost_limit) before it found 10 people, so more people may match. You have every person it found."
}
```

-   `completion_reason` is one of `count_reached`, `rounds_exhausted`, `no_candidates`, `zero_qualified`, `candidate_budget`, `cost_limit`, `time_limit`, `cancelled`, or `failed`. It is left out while the search runs.
-   `coverage_limited` appears (as `true`) only when a budget stopped the search before it found `count` people. The status is still `completed`.
-   `warnings` lists what made part of the search less reliable. `partial_enrichment`: `failed` of `attempted` profiles could not be read after search, so those people were scored on the search hit and show `enrichment: "failed"` with `enrichment_error`.
-   `fully_verified` is `true` when every criterion is confirmed by the person's own profile or posts. `unverified_criteria` lists up to five that are not: `(unknown)`, `(not met)`, or a disqualifier that `(applies)`. Both are information only: the person still qualified. Results scored before 2026-10-20 have neither.

### Company Search

Company Search finds companies on the web that match a plain-language description. Company Enrich starts from domains you send. Both collect each company's public contact data: emails, phones, social profiles, and its leaders (`roles`: CEO, founders, CTO, and CFO by default) with their LinkedIn profiles and emails. Every contact keeps the page it came from (`source_url`). Company Search also scores how well each company fits (0–100); Company Enrich has no score (`score: null`).

A task runs in the background, like a People Search:

1. `company-search` or `company-enrich` starts a paid job billed to the user's Desearch balance and returns a `task_id` at once. Company Search reserves `count` companies at its per-company price, Company Enrich one company per domain sent at its own price (prices at https://desearch.ai/pricing). When the task ends you pay only for the companies it delivered (a minimum of 1 when it delivers any; a task that delivers none is free), and the rest of the reservation is returned. A company left out by `min_score` or `require` is not billed. Send the same `idempotency_key` to retry a call without starting, or paying for, a second task.
2. `company-search-status` returns the task's status, progress, cost, and a page of companies. Each company goes through stages: `profile` (its homepage, and the fit score), `contacts` (its contact, about, team, and imprint pages), `people` (its leaders), `email_patterns` (inferred leader emails), and `email_check` (every email checked: `valid`, `invalid`, `risky`, or `unknown`). A company is delivered as soon as the stages the request needs have run, with `enrichment.status: "partial"`, and later stages fill it in until it is `complete`. Pass `next_cursor` back as `cursor` to get only new companies; call without `cursor` to read every company in its latest version. `stage: "enriching"` means every company is delivered and only later stages are left. The `next` hint says which to do, and reminds you to read once more without `cursor` after the task ends if you read companies while it ran.
3. `company-search-pause`, `company-search-resume`, and `company-search-cancel` pause, resume, or cancel it. `company-search-tasks` lists your tasks, filtered by `type` (`search` or `enrich`), `status`, or `metadata`.

A People Search `task_id` is a 404 on the company tools, and a company `task_id` is a 404 on the People Search tools. Companies stay readable for 30 days after a task ends.

Without a budget, a Company Search stops once it costs more than the companies it found pay for (`completion_reason: "cost_limit"`, `coverage_limited: true`). `max_cost_usd` is the user's search budget in USD (more than 0, up to 100, and at least what `count` reserves; less is an HTTP 422 that gives the minimum). The whole budget is reserved, the search goes on until it delivers `count` or spends the budget, and its search effort is billed where the companies delivered do not cover it, up to the budget, even when it finds few companies or none. The unused part is returned. Agents must set it only when the user agreed to that amount. The task then shows `max_cost_usd`, and `progress.effort_units` once it ended.

`continue_from` takes the `task_id` of an ended Company Search: the new search leaves out every company that one delivered, held for review, or was told to exclude, so it finds only new ones. Send the same query and filters with the count still wanted. The API answers 409 while that task has not ended and 404 when it is not your Company Search. When a limit stopped a search before `count`, the `next` hint says how to continue it.

A query that names the only companies wanted, with their websites ("Restrict this search to Acme (acme.com.au) and Beta (beta.co.uk). Return only those."), checks only those domains against the rest of the description, with no web search: the task lists them as `only_domains` and ends with `completion_reason: "all_domains_processed"`. Companies named without their websites do not restrict the search, and the task has warning `scope_not_applied`.

`require` keeps only companies that have all of the listed contacts: `email`, `phone`, `linkedin` (the company's LinkedIn page), `leader` (one of `roles`), `leader_email` (a leader with an email). A company that does not have them once the stage that can show them has run is not delivered and not billed. `roles` takes any of `ceo`, `founder`, `cto`, `cfo`, `coo`, `cmo`, `president`, `owner`, `managing_director`; a managing director (Geschäftsführer) counts as `ceo` when `ceo` is asked for. `infer_emails: false` skips the inferred leader emails and `verify_emails: false` skips the email checks.

Prompt: find 25 Series A fintech startups in Berlin with a leader's email.

```json
{
    "name": "company-search",
    "arguments": {
        "query": "Series A fintech startups in Berlin building payment infrastructure",
        "count": 25,
        "countries": ["DE"],
        "require": ["leader_email"]
    }
}
```

Then poll with `{"task_id": "5b33f3ee-168b-4780-9c8e-63a626781872"}` on `company-search-status`:

```json
{
    "task_id": "5b33f3ee-168b-4780-9c8e-63a626781872",
    "search_type": "company_search",
    "status": "running",
    "stage": "processing",
    "done": false,
    "query": "Series A fintech startups in Berlin building payment infrastructure",
    "count": 25,
    "result_count": 3,
    "progress": {
        "candidates_found": 140,
        "candidates_processed": 60,
        "qualified": 3,
        "filtered": { "not_a_company": 9, "below_min_score": 3 },
        "enrichment": { "published": 3, "complete": 1, "pending": 2, "failed": 0 },
        "email_checks": { "checked": 6, "valid": 3, "invalid": 1, "risky": 1, "unknown": 1 }
    },
    "reserved_cost_usd": 2.25,
    "created_at": "2026-10-28T10:00:00Z",
    "companies": [
        {
            "domain": "example.com",
            "name": "Example Payments",
            "url": "https://example.com/",
            "industry": "Fintech",
            "location": { "country": "DE", "city": "Berlin" },
            "description": "Payment infrastructure for marketplaces.",
            "score": 86,
            "why": "Berlin payments infrastructure startup, Series A in 2025.",
            "reasons": ["Payments infrastructure for marketplaces", "Based in Berlin"],
            "fully_verified": false,
            "unverified_criteria": ["Stage: Series A (unknown)"],
            "primary_email": {
                "value": "anna.schmidt@example.com",
                "type": "personal",
                "source": "inferred",
                "person": "Anna Schmidt",
                "confidence": "high",
                "pattern": "first.last",
                "verification": "valid"
            },
            "primary_contact": {
                "name": "Anna Schmidt",
                "title": "Co-founder & CEO",
                "email": "anna.schmidt@example.com",
                "linkedin_url": "https://www.linkedin.com/in/example-anna",
                "reason": "CEO, email inferred from the company's pattern and verified"
            },
            "contact_coverage": { "email": true, "phone": true, "linkedin": true, "leader": true, "leader_email": true },
            "emails": [
                {
                    "value": "hello@example.com",
                    "type": "general",
                    "source": "website",
                    "source_url": "https://example.com/impressum",
                    "verification": "valid"
                }
            ],
            "phones": [{ "value": "+493012345678", "type": "main", "source_url": "https://example.com/impressum" }],
            "socials": [
                {
                    "type": "linkedin",
                    "url": "https://www.linkedin.com/company/example-payments",
                    "source_url": "https://example.com/"
                }
            ],
            "leaders": [
                {
                    "name": "Anna Schmidt",
                    "title": "Co-founder & CEO",
                    "roles": ["ceo", "founder"],
                    "verified": true,
                    "linkedin_url": "https://www.linkedin.com/in/example-anna",
                    "emails": [
                        {
                            "value": "anna.schmidt@example.com",
                            "type": "personal",
                            "source": "inferred",
                            "confidence": "high",
                            "pattern": "first.last",
                            "verification": "valid"
                        }
                    ],
                    "evidence_url": "https://example.com/impressum"
                }
            ],
            "enrichment": {
                "status": "complete",
                "stages": { "profile": "done", "contacts": "done", "people": "done", "email_patterns": "done", "email_check": "done" }
            }
        }
    ],
    "next_cursor": "3",
    "has_more": false,
    "next": "Still running. Wait 15 to 30 seconds, then call company-search-status again with cursor \"3\" to get only the companies delivered since this call. Companies with enrichment status \"partial\" are still being filled in; when the task is done, call company-search-status without cursor to read every company in its latest version."
}
```

The output above is shortened to one company.

-   `score` is the fit score (0–100) for Company Search and `null` for Company Enrich. `why` and up to three `reasons` say why it matched; `fully_verified` and `unverified_criteria` say what the company's own pages confirm (information only: the company still qualified).
-   Each email has `type` (`personal`, `leadership`, `sales`, `general`, `press`, `support`, `careers`, `legal`, `other`), `source` (`website`, `search`, `linkedin`, `inferred`), `source_url` (none for inferred ones), and `verification` (`valid`, `invalid`, `risky`, `unknown`; left out until the email checks ran). Inferred emails carry `confidence` (`high`: the pattern was learned from this company's own addresses; `low`: a common pattern) and `pattern`.
-   `primary_email` is never a `support`, `legal`, `careers`, `press`, or `other` address, and an inferred one only when `valid`. `primary_contact` is the leader to reach first, with why.
-   Each leader has `roles` (from the request's `roles`), `verified` (a quote on the company's own site or their current LinkedIn position shows the role), and `evidence_url` (the page that shows it).
-   `completion_reason` adds `all_domains_processed` (Company Enrich, or a search restricted to the domains its query names, read every domain) to People Search's values. `warnings` keep their `code` and `message`, for example `enrichment_time_limit` when some companies were not fully enriched before the task's time limit.

CSV and JSON Lines downloads (`GET /desearch/companies/tasks/{task_id}/export`) are not MCP tools; call the API directly for a file.

### Track mentions (Monitors API)

These are [legacy tools](#legacy-tools-self-hosted-with-desearch_mcp_legacy_tools1-or-npm-0150): hosted `/mcp` does not list them. On the hosted server they are on `/mcp/full`.

Track mentions is the console's name for the Monitors API; the tools, their arguments, and the `/desearch/monitors` routes keep the monitor name. Use it to follow mentions of a brand, a competitor, or a topic. A monitor is a search that reruns on a schedule and returns only what is new since its last run. Each run searches its `sources` (`web`, `x`, `reddit`, `youtube`, `threads`, `tiktok`, `instagram`, `facebook`, `meta_ads`) inside a window that starts where the previous run ended, drops every item the monitor has already seen, and screens the new ones with an AI classifier: `relevant` (the item is about what the monitor watches), `new_info` (it reports something new rather than an evergreen page), and one yes/no question per `criteria` entry. `score` is the lowest of `relevant` and the criteria, times 100; an item is kept at `min_score` (default 60). Kept items are readable with `monitor-items` and `monitor-run`, and, with a webhook, POSTed to it.

**Watched accounts.** Instead of searching by keyword, a source can watch up to 10 accounts: `x_accounts` (X usernames: `OpenAI`, `@OpenAI`, or an x.com URL), `reddit_subreddits` (`LocalLLaMA`, `r/LocalLLaMA`, or a URL), `youtube_channels` (an `@handle`, a `UC...` channel ID, or a channel URL), `tiktok_accounts` (TikTok usernames), `threads_accounts` (`zuck`, `@zuck`, or a profile URL), `instagram_accounts` (`openai`, `@openai`, or a profile URL), and `facebook_pages` (a page name, a numeric page ID, or a page URL; `profile.php?id=…` and `/pages/Name/123…` URLs are read as the ID). Each run then reads every account's newest posts, and the query and criteria still decide what is kept; `min_score: 0` keeps every new post. With `x_accounts`, `x_count` is not used (a timeline page is 20 posts) and `x_lang` and `x_min_likes` still filter. `tiktok_count` (10, 20, or 30) is per account with `tiktok_accounts`. Names are sent as given; the API returns them cleaned (`OpenAI`, `LocalLLaMA`, `@OpenAI` or `UC...`, `openai`, `NASA` or `100044561550831`) and answers 422 for a name it cannot read (an X username has 1–15 characters). An item read from a watched account has `data.account`, the name it was watched as. A run lists accounts it could not read (unknown or private) in `stats.sources.<source>.accounts_failed`; the source fails only when all of its accounts do.

**Watched hashtags.** TikTok and Instagram can also watch up to 10 hashtags each: `tiktok_hashtags` and `instagram_hashtags`, in any script (`skincare`, `#სილამაზე`, or a tag URL such as `https://www.tiktok.com/tag/skincare` or `https://www.instagram.com/explore/tags/skincare/`), sent as `options.tiktok.hashtags` and `options.instagram.hashtags`. A hashtag feed lists popular posts before recent ones from any account, so a monitor finds posts outside the accounts it watches, and since a new post can reach it days late, a run keeps the hashtag posts from the last 7 days that the monitor has not seen; with accounts or hashtags, a source reads those feeds instead of searching by keyword. Each run reads `tiktok_count` posts per TikTok hashtag and up to 12 per Instagram hashtag. The API returns hashtags without `#` (a tag URL becomes its tag) and answers 422 for one it cannot read. An item read from a hashtag has `data.hashtag`, and a run lists hashtags it could not read in `stats.sources.<source>.hashtags_failed`. Facebook has no organic hashtag feed; for ads by keyword use `meta_ads`.

**Item data by source.** `data` holds X `likes`, `reposts`, `replies`, `views`; Reddit `subreddit`, `score`, `comments`; YouTube `channel`, `views`, `thumbnail`; TikTok `views`, `likes`, `comments`, `shares`, `saves`, `duration_s`; Threads `likes`; Instagram `likes`, `comments`, `views`, `media_type`; Facebook `reactions`, `comments`, `shares`, `views`; Meta ads `page`, `active`, `cta`, `link` (the ad's landing page), `platforms`, `thumbnail`, with the ad headline as the item's `title` and `url` the Ad Library record; web `highlights`, `domain`. TikTok, Instagram, and Facebook items also have `post_id` (the ID the API's `GET /desearch/social/post` gives the same post; an Instagram shortcode), `type` (`video`, `image`, `carousel`, `reel`, …), `hashtags`, `mentions` (TikTok and Instagram), `media` (links to the post's videos and pictures), and `thumbnail`; media and thumbnail links expire after a few days. The metrics are the post's when the run found it; `GET /desearch/social/post?url=<link>` reads them again (`author=true` adds the author's followers). `signals` has `relevant` and `new_info`, plus `criteria` (the lowest answer across the criteria) when the monitor has criteria; Meta ads have no `new_info`.

TikTok search has no working date filter and ranks by relevance, so a TikTok keyword monitor finds a new video only when it reaches TikTok's top results; to follow creators or a tag, watch their accounts (`tiktok_accounts`) or the hashtag (`tiktok_hashtags`). Threads keyword search returns loosely matched posts, so `threads_accounts` works better there too.

**Instagram, Facebook, and Meta ads.** `instagram` and `facebook` have no keyword search: they read only watched feeds, so a monitor with `instagram` needs `instagram_accounts` or `instagram_hashtags` and one with `facebook` needs `facebook_pages`. The API answers 422 without them, on `monitor-create` and on a `monitor-update` that would leave either source without them (new `sources` with the current options, or new options with the current sources); `monitor-estimate` does not check. `meta_ads` searches the Meta Ad Library with the query, so the query should be keywords (a brand, product, or short phrase such as `ChatGPT`); a sentence finds nothing. `meta_ads_count` (10, 20, or 30) is how many ads a run reads. An ad counts as new the first time a run sees it if it started within the last 30 days, and ads are screened with their own relevance question and no `new_info`. For ads by keyword use `meta_ads`; for a page's own posts use `facebook_pages`.

Creating, reading, changing, and deleting monitors is free. Each run is billed when it ends: its searches at their list price, AI screening at $0.05 per 1,000 new items screened, and, with `summary`, the summary's LLM usage plus 50%. TikTok, Instagram, Facebook, and Meta ads are billed per read, $3.00 per 1,000 reads ($0.003 a read), whatever the number of posts a read returns: one read per watched account, hashtag, or Facebook page, one per TikTok keyword search, and one per Ad Library search (`meta_ads`, whatever `meta_ads_count`). A read that returns nothing is free, except an empty or private TikTok account, which takes two reads, so a run's hold counts two reads per TikTok account. The other sources pay their feed's list price: an X timeline (20 posts) about $0.003, and a subreddit, YouTube channel, or Threads account $0.00207. Ten watched accounts cost about ten searches. A run with no new items still pays for its searches. While a run is queued or running, its most (`max_run_cost_usd`, also on `monitor-estimate`) is held on the balance; it is billed what it used and the rest is released. A run that cannot be held fails with `insufficient_credits` and pauses the monitor (`paused_reason: "insufficient_credits"`) until you set `status: "active"` again. An account has at most 25 monitors.

**Monthly spend limit.** `monthly_limit_usd` ($1 to $10,000, none by default) caps what a monitor may spend in a calendar month (UTC); `monitor-get` and `monitor-list` show it with `spent_this_month_usd` (what this month's runs were billed, plus what a run in progress still holds) and `items_this_month`. A run that could take this month's spend past the limit does not start: it is recorded as failed with `fail_reason: "monthly_limit_reached"`, nothing is held or charged, `monitor.run.failed` goes to the webhook, and the monitor pauses (`paused_reason: "monthly_limit"`) until the 1st (UTC), when it starts again by itself. `monitor-trigger` then answers 409 `monthly_limit_reached`. Raising or removing the limit (`remove_monthly_limit` on `monitor-update`) starts it again at once; a limit below `max_run_cost_usd` is refused with 422 `monthly_limit_below_run`.

1. `monitor-estimate` prices a configuration; `monitor-create` sets one up. With `run_now` (the default) its first run is queued at once.
2. `monitor-runs` lists runs with what each source returned (`fetched`, `in_window`, `new`, `passed`) and the cost; `monitor-run` reads one run with the items it kept; `monitor-items` pages through everything kept, newest first, optionally by `source`.
3. `monitor-update` changes settings, pauses (`status: "paused"`) or resumes it; `monitor-trigger` runs it once now; `monitor-delete` removes it.

Prompt: watch X, Reddit, and the web for new Bittensor subnet launches every 6 hours, and send them to my webhook.

```json
{
    "name": "monitor-create",
    "arguments": {
        "query": "Bittensor subnet launches and updates",
        "criteria": ["Announces a new subnet, release or partnership"],
        "sources": ["web", "x", "reddit"],
        "interval": "6h",
        "x_count": 50,
        "webhook_url": "https://example.com/hooks/desearch"
    }
}
```

The reply is the monitor with its `monitor_id`, `max_run_cost_usd`, `next_run_at`, and, because `webhook_url` is set, `webhook_secret` (shown only on create, when the webhook URL changes, and by `monitor-webhook-rotate-secret`).

**Webhooks.** Events are `monitor.items.found` (a run kept at least one item; default), `monitor.run.completed` (every completed run), and `monitor.run.failed` (default). Each delivery is a JSON POST with `Desearch-Event`, `Desearch-Delivery`, and `Desearch-Signature: t=<unix>,v1=<hex>` headers, where `v1` is the HMAC-SHA256 of `"<t>.<raw body>"` keyed with `webhook_secret`. Reject a timestamp older than 5 minutes and compare in constant time. The URL must be HTTPS on a public address and redirects are not followed. A delivery without a 2xx within 10 seconds is retried after 1, 5, 30, 120, and 360 minutes; after 5 deliveries in a row fail, the monitor pauses with `paused_reason: "webhook_failing"`. `monitor-get` and `monitor-list` show the newest delivery as `webhook.last_delivery` (`null` before the first): `event`, `status` (`pending` while it waits for its first or next attempt at `next_attempt_at`, with the last answer in `status_code` and `error`; `delivered`; or `failed` after every retry), `attempts`, `status_code`, `error`, `created_at`, `next_attempt_at`, and `delivered_at`. `monitor-webhook-test` sends a signed `monitor.test` event at any time; it does not change `last_delivery`.

### Agent tools

These 43 tools are listed on the hosted server once you connect with a key or sign in, and on a self-hosted server only with the agents env set (see the env table). Every tool that sends a message, spends from the balance or deletes something takes `person_said_yes`, true only after the person saw what will happen (the exact text, who gets it, the price or the most it can cost) and said yes. One exception: `agent-signals` is charged per search and has no such field, so the assistant first tells the person how many searches it makes and the most they cost; for a saved list it can call the tool with `dry_run` true (free) to count them.

| Tool | What it does |
|---|---|
| `agent-start` | Start here for customers, leads, outreach, answers to messages or backlinks: picks the agent type and returns its playbook with the person's current state. |
| `agent-brief` | Save or update the company brief (what the company sells, who buys it, how messages should sound) that every agent reads. |
| `agent-status` | Where the person stands: connected accounts, running campaigns, replies waiting, saved lists, the next step, and prices. |
| `agent-lead-propose` | First step of a new lead agent; read-only, creates nothing and costs nothing. |
| `agent-lead-create` | Create a lead agent that finds people who match the person's ideal customer. |
| `agent-lead-agents` | The person's lead agents, or one in full: what it looks for, people found, schedule, spend this month, last run. |
| `agent-leads` | The people a lead agent found, best match first, as a table. |
| `agent-keep-finding` | Turn a lead agent that looked once into one that keeps finding new people every week (or day), within a monthly limit. |
| `agent-signals` | Buying signals for 1 to 20 accounts or a saved list: raised money, hiring, a new leader. |
| `agent-lead-run` | Run a lead agent now, outside its schedule, to find new people. |
| `agent-lead-update` | Change, pause or resume a lead agent: schedule, people per run, monthly limit, what it looks for. |
| `agent-campaigns` | Every campaign, newest first: channel, state, people, messages sent, answered, waiting. |
| `agent-campaign-report` | How one campaign is doing, as tables. |
| `agent-campaign-pause` | Pause a running campaign; nothing more is sent until it is started again. |
| `agent-campaign-retry` | Send a campaign's failed messages again, after showing how many and the most it can cost. |
| `agent-import-link` | Link to the Desearch page where the person uploads or pastes their own list of people. |
| `agent-save-list` | Save people or companies' contacts as a named list (up to 200 contacts a call). |
| `agent-contacts` | The people saved in the person's Desearch Contacts, one list or all, as a table. |
| `agent-board` | The CRM board: its columns, how many people each has, and who. |
| `agent-contact-timeline` | One saved person's comments and stage moves, newest first. |
| `agent-contact-update` | Change one saved person: stage, comment, notes, tags, status, phone or list. |
| `agent-contacts-delete` | Delete saved people from Contacts; cannot be undone. |
| `agent-group-update` | Rename a list, or mark it a test list (or not). |
| `agent-group-delete` | Delete a list and the people in it; cannot be undone, and a list in use is not deleted. |
| `agent-channel-check` | Before any campaign: which channel to write from and whether the person's account on it can send. |
| `agent-connect-link` | A link the person opens to connect one of their own accounts for sending. |
| `agent-account-disconnect` | Disconnect one of the person's sending accounts (LinkedIn, X, Telegram, WhatsApp, Instagram or a mailbox). |
| `agent-account-settings` | See or change how a connected account sends. |
| `agent-draft-campaign` | Create a campaign as a draft (a first message and up to three follow-ups to a saved list); nothing is sent. |
| `agent-launch` | Preview a draft campaign and get an approval token, or with the token and the person's yes, start sending. |
| `agent-replies` | People who answered and are waiting for a reply, most recent first. |
| `agent-reply-suggest` | Have Desearch write a suggested reply to one answer now; nothing is sent. |
| `agent-reply` | Send one reply from the person's own account, after they saw the exact text and said yes. |
| `agent-message` | Write one message to one saved contact, or the same message to up to 20, without a campaign. |
| `agent-reply-mode` | See or set how Desearch handles answers on each connected account. |
| `agent-spend` | What the person spent this month (or another month), by kind, with the total. |
| `agent-domains-search` | Find a domain to buy for sending email, with its price. |
| `agent-domains` | The domains bought in Desearch and their mailboxes, with state and paid-until date. |
| `agent-domain-buy` | Buy a domain with up to 5 mailboxes, paid from the Desearch balance. |
| `agent-domain-mailboxes-add` | Add 1 to 5 mailboxes to a domain already bought, up to 5 on the domain in all. |
| `agent-domain-mailbox-cancel` | Cancel one mailbox of a domain bought in Desearch. |
| `agent-reply-instructions` | Read or replace what every suggested or automatic answer follows (booking link, product facts, what never to promise). |
| `agent-digest` | See or change the daily email with who answered, new people found and how messages are doing. |

## Prerequisites 📋

-   An [Desearch API Key](https://console.desearch.ai/api-keys)
-   [Node.js](https://nodejs.org/) (v20.18.1 or higher; Node 22 is supported. Node 18 is not.)
-   [Claude Desktop](https://claude.ai/download) installed
-   [Cursor IDE](https://www.cursor.com/)

## Installation 🛠️

### NPM Installation

The package name is `desearch-mcp-server`. The current version is on [npm](https://www.npmjs.com/package/desearch-mcp-server). See [CHANGELOG.md](CHANGELOG.md) for release notes. The stdio entry is the `desearch-mcp-server` bin (`build/index.js`), which requires `DESEARCH_API_KEY`.

```bash
npm install -g desearch-mcp-server
```

Or run it without a global install:

```bash
npx -y desearch-mcp-server@latest
```

Cursor or Claude can start that bin directly:

```json
{
    "mcpServers": {
        "desearch": {
            "command": "npx",
            "args": ["-y", "desearch-mcp-server@latest"],
            "env": {
                "DESEARCH_API_KEY": "your-api-key"
            }
        }
    }
}
```

`command: "desearch-mcp-server"` (no `args`) is the same entry after the global install above.

### Gemini CLI

Install the extension from this repository. Gemini CLI asks for your Desearch API key (stored as a sensitive setting) and connects to the hosted server `https://mcp.desearch.ai/mcp`:

```bash
gemini extensions install https://github.com/Desearch-ai/mcp-desearch
```

To change the key later, run `gemini extensions config desearch`. AI agents such as Cline can follow [llms-install.md](llms-install.md) to set up the server.

### Windsurf

Windsurf's Cascade agent reads MCP servers from `mcp_config.json` under the `mcpServers` key. Open it from the Cascade panel: click the `...` (Actions) menu, then `Open MCP config file`. Windsurf builds use `~/.codeium/windsurf/mcp_config.json` (on Windows, `%USERPROFILE%\.codeium\windsurf\mcp_config.json`). Newer builds may open `~/.config/devin/mcp_config.json` instead (Windows: `%APPDATA%\devin\mcp_config.json`); edit whichever file that action opens.

Hosted server (no local install). Remote servers use `serverUrl` with `headers`:

```json
{
    "mcpServers": {
        "desearch": {
            "serverUrl": "https://mcp.desearch.ai/mcp",
            "headers": {
                "Authorization": "Bearer your-api-key"
            }
        }
    }
}
```

To keep the key out of the file, Windsurf can interpolate an environment variable: `"Authorization": "Bearer ${env:DESEARCH_API_KEY}"`.

Local stdio alternative:

```json
{
    "mcpServers": {
        "desearch": {
            "command": "npx",
            "args": ["-y", "desearch-mcp-server@latest"],
            "env": {
                "DESEARCH_API_KEY": "your-api-key"
            }
        }
    }
}
```

Save the file, then refresh the MCP servers list in Cascade.

### Zed

Zed calls MCP servers context servers. Open your settings file with the `zed: open settings file` action (or use Settings → AI → MCP Servers → `Add Server`) and add a `context_servers` entry.

Hosted server:

```json
{
    "context_servers": {
        "desearch": {
            "url": "https://mcp.desearch.ai/mcp",
            "headers": {
                "Authorization": "Bearer your-api-key"
            }
        }
    }
}
```

Local stdio alternative:

```json
{
    "context_servers": {
        "desearch": {
            "command": "npx",
            "args": ["-y", "desearch-mcp-server@latest"],
            "env": {
                "DESEARCH_API_KEY": "your-api-key"
            }
        }
    }
}
```

The server is ready when the dot next to `desearch` in Settings → AI → MCP Servers turns green ("Server is active").

## Configuration ⚙️

Before updating a hosted or self-hosted MCP server, make sure its configured
Desearch API supports the per-key retention policy check. MCP verifies the
credential's current policy before invoking a tool. When that check is
unavailable, the tool call returns an error without contacting a provider.
For opted-in zero-retention keys, the baseline permits `balance` and, where
the API has enabled its verified serving index, `search-api` with `summary`
omitted or false. The REST API still determines route admission.

### 1. Configure Cursor IDE to run the Desearch MCP server

Open Cursor IDE, access command palette `Cmd+Shift+P` or `Ctrl+Shift+P`, and search for `Open MCP Settings`. Click on `Add new global MCP server` to open the `mcp.json` file.

### 2. Add the Desearch server configuration:

```json
{
    "mcpServers": {
        "desearch": {
            "command": "desearch-mcp-server",
            "env": {
                "DESEARCH_API_KEY": "your-api-key"
            }
        }
    }
}
```

Replace `your-api-key` with your actual Desearch API key from [console.desearch.ai/api-keys](https://console.desearch.ai/api-keys).

### 3. Restart Cursor IDE

For the changes to take effect:

1. Completely quit Cursor IDE
2. Start Cursor IDE again

### 1. Configure Claude Desktop to run the Desearch MCP server

Open the Claude Desktop app and enable Developer Mode from the top-left menu bar.

Once enabled, open Settings (also from the top-left menu bar) and navigate to the Developer Option, where you'll find the Edit Config button. Clicking it will open the `claude_desktop_config.json` file, allowing you to make the necessary edits.

OR (if you want to open `claude_desktop_config.json` from terminal)

#### For macOS:

1. Open your Claude Desktop config:

```bash
code ~/Library/Application\ Support/Claude/claude_desktop_config.json
```

#### For Windows:

1. Open your Claude Desktop configuration:

```powershell
code %APPDATA%\Claude\claude_desktop_config.json
```

### 2. Add the Desearch server configuration:

```json
{
    "mcpServers": {
        "desearch": {
            "command": "desearch-mcp-server",
            "env": {
                "DESEARCH_API_KEY": "your-api-key"
            }
        }
    }
}
```

Replace `your-api-key` with your actual Desearch API key from [console.desearch.ai/api-keys](https://console.desearch.ai/api-keys).

### 3. Restart Claude Desktop

For the changes to take effect:

1. Completely quit Claude Desktop
2. Start Claude Desktop again
3. You can verify the server by checking status in Settings > Developer > desearch

## Remote Streamable HTTP

The same server can run over MCP Streamable HTTP for a remote client. Local stdio (`desearch-mcp-server`) is unchanged and still reads `DESEARCH_API_KEY` from the environment.

Remote requests do not use that environment variable. Discovery does not need a key: `initialize`, `notifications/initialized`, `ping`, `tools/list`, `prompts/list`, `resources/list`, and `resources/templates/list` return 200 so a marketplace scanner can read the tool list. `tools/call` and every other method still require the caller's own Desearch API key, the same key from [console.desearch.ai/api-keys](https://console.desearch.ai/api-keys):

- `Authorization: Bearer <DESEARCH_API_KEY>` (preferred)
- `x-api-key: <DESEARCH_API_KEY>` (also accepted)
- `Authorization: Bearer <oauth access token>` after the OAuth sign-in below

A bare `Authorization: <DESEARCH_API_KEY>` value is also accepted. The key is not read from the query string. There is no shared server secret. A protected call with no key or access token returns HTTP 401 with a `WWW-Authenticate` header pointing at `/.well-known/oauth-protected-resource/mcp`; the JSON-RPC body is a tool result with `isError: true`. A raw API key that the Desearch API rejects is a different case: `tools/call` returns HTTP 200 with no `WWW-Authenticate` header, and the tool result has `isError: true` and the text `Desearch: HTTP 401: Credential rejected`. The hosted process forwards the per-request Desearch API key to the Desearch API only when a call needs it. An OAuth access token is opaque: the server looks up the key stored for that token and does not put the raw key in the token.

The MCP endpoint is `POST /mcp`. Responses are JSON (stateless Streamable HTTP). `GET` and `DELETE` on `/mcp` return `405` because the server does not keep a session or push server-to-client messages. `GET /`, `GET /health`, and `GET /api/health` are unauthenticated health checks.

## Hosted endpoint

The public Streamable HTTP endpoint is `https://mcp.desearch.ai/mcp`. Listing the tools does not need a key. Send your Desearch API key on each `tools/call` using `Authorization: Bearer <DESEARCH_API_KEY>` (preferred). The `x-api-key` header is also accepted. Use the key from [console.desearch.ai/api-keys](https://console.desearch.ai/api-keys). The server does not read a key from the query string. Remote requests do not use a process-level `DESEARCH_API_KEY`.

Cursor, or any remote MCP client:

```json
{
    "mcpServers": {
        "desearch": {
            "url": "https://mcp.desearch.ai/mcp",
            "headers": {
                "Authorization": "Bearer your-api-key"
            }
        }
    }
}
```

### Tools on the hosted endpoint

`https://mcp.desearch.ai/mcp` offers Web Search (`search-api`, `search`), Extract (`extract`, `fetch`), People Search (`people-search`, `people-search-status`, `people-search-pause`, `people-search-resume`, `people-search-cancel`, `people-search-tasks`, `people-profiles`, `people-search-export`), Company Search (`company-search`, `company-enrich`, `company-search-status`, `company-search-pause`, `company-search-resume`, `company-search-cancel`, `company-search-tasks`) and, for signed-in users, the Desearch Agents tools (`agent-*`). Web Search and Extract do not search or read X or social network pages. Other tools are not listed and are refused when called by name. The REST API is unchanged.

`https://mcp.desearch.ai/mcp/search` is the same server, sign-in and key with the four products and without the Agents tools (19 tools).

`https://mcp.desearch.ai/mcp/web` is the same server, sign-in and key with Web Search and Extract only (`search-api`, `search`, `fetch`, `extract`). Its manifest, README and `.mcp.json` are in [plugin/claude-directory](plugin/claude-directory).

`https://mcp.desearch.ai/mcp/x` is the same server, sign-in and key with everything `/mcp` lists plus the 10 X read tools: `x-search`, `x-links-search`, `x-posts-by-urls`, `x-post-by-id`, `x-posts-by-user`, `x-post-retweeters`, `x-user-posts`, `x-user-replies`, `x-post-replies`, `x-trends` (29 tools, plus the Agents tools after sign-in or with a key).

`https://mcp.desearch.ai/mcp/social` is the same server, sign-in and key with X and social reads only (15 tools): the X read tools above except `x-links-search`, and `tiktok`, `facebook`, `instagram`, `youtube`, `reddit`, `threads`. It never lists the Agents tools.

`https://mcp.desearch.ai/mcp/full` is the same server, sign-in and key with everything `/mcp` lists plus the 9 X read tools of `/mcp/social`, the six social tools, the 12 `monitor-*` tools, `balance` and `web-search` (48 tools, plus the 43 Agents tools after sign-in or with a key). It does not list `ai-search`, `web-links-search`, `x-links-search` or `web-crawl`. Web Search and Extract on `/mcp/full` do not refuse or drop X and social pages.

### Kiro IDE

1. Create an API key in the [Desearch Console](https://console.desearch.ai/api-keys) and set `DESEARCH_API_KEY` in the environment that launches Kiro.
2. Open [Add to Kiro](https://kiro.dev/launch/mcp/add?name=desearch&config=%7B%22url%22%3A%22https%3A%2F%2Fmcp.desearch.ai%2Fmcp%22%2C%22headers%22%3A%7B%22Authorization%22%3A%22Bearer%20%24%7BDESEARCH_API_KEY%7D%22%7D%7D) and confirm the server configuration in the IDE. Approve `DESEARCH_API_KEY` for expansion if Kiro prompts you.
3. Check that `desearch` is connected in Kiro's MCP panel. Ask Kiro to use the `search-api` tool to search for “Desearch MCP”.

To configure the server manually, add this entry to your user MCP configuration:

```json
{
  "mcpServers": {
    "desearch": {
      "url": "https://mcp.desearch.ai/mcp",
      "headers": {
        "Authorization": "Bearer ${DESEARCH_API_KEY}"
      }
    }
  }
}
```

[Desearch Privacy Policy](https://www.desearch.ai/privacy) · [Desearch support](mailto:support@desearch.ai)

### OAuth sign-in

Clients that follow the MCP authorization spec (2025-06-18) can sign in instead of sending a key on every request. Discovery documents:

- `GET /.well-known/oauth-protected-resource`
- `GET /.well-known/oauth-protected-resource/mcp`
- `GET /.well-known/oauth-authorization-server`
- `GET /.well-known/openid-configuration` (same authorization server document)

`POST /register` is dynamic client registration. `GET /authorize` is the Desearch page where the user pastes an API key. `POST /token` exchanges the authorization code and rotates refresh tokens. PKCE S256 is required. Public clients use `token_endpoint_auth_method` `none`. `POST /revoke` (RFC 7009, advertised as `revocation_endpoint`) signs a client out: send `token` (an access or refresh token), `client_id` and optionally `token_type_hint`, as `application/x-www-form-urlencoded`. Either token ends the whole sign-in, so both tokens stop working at once (`/mcp` answers 401, the refresh grant `invalid_grant`). A token of another client is left alone. The answer is an empty 200 for every token, known or not; a missing `token` or `client_id` is 400 `invalid_request`. Requests are limited per address (`OAUTH_REVOKE_RATE_LIMIT`, default 60, per `OAUTH_REVOKE_RATE_WINDOW_SEC`, default 60).

Allowed callback URLs:

- `https://claude.ai/api/mcp/auth_callback`
- `https://claude.com/api/mcp/auth_callback`
- `https://chatgpt.com/connector_platform_oauth_redirect`
- `https://chatgpt.com/connector/oauth/{callback_id}`
- `https://script.google.com/macros/d/1q3nQZY0VanjPTREexH3qUWIKQd4Ghd7_yFb5ElZ8YXiWolagOSlk2j-1/usercallback` (Desearch Google Workspace add-on; this script ID only)
- `https://api.mcpbundles.com/oauth/callback/desearch-{id}` (MCPBundles Connect; `{id}` is MCPBundles' 8-character lower-case hex server id, for example `desearch-60432bc8`. Exactly this host and path: no port, query, fragment or extra path segment, and nothing else on that host)
- `https://api.mcpbundles.com/oauth/callback/mcp-desearch-mcp-32e439677b` (the official Desearch listing bundle on MCPBundles; this exact URL only, same host and path rules as above)
- `https://vscode.dev/redirect` and `https://insiders.vscode.dev/redirect` (VS Code registers both, with its loopback callbacks, in one request; these exact URLs only). On the sign-in page for these callbacks, `form-action` also allows `vscode:` and `vscode-insiders:`, because the redirect page sends the browser on to the editor
- `cursor://anysphere.cursor-mcp/oauth/callback` (Cursor's own URL scheme; this exact string only, compared without any normalisation: no other host, path, query, fragment or scheme). PKCE S256 is required, as for every client. On the sign-in page for this callback, `form-action` also allows `cursor:`
- Loopback `http://localhost`, `http://127.0.0.1`, and `http://[::1]` on any port (host and path must match the registered callback)

The callback sent to `/authorize` and `/token` must equal the one the client registered (only loopback ports may differ). When `/register` or `/authorize` rejects a callback, the server logs one JSON line, `{"event":"oauth_redirect_rejected","stage":"register|authorize","reason":"not_allowed|not_registered|missing|too_many","rejected":[...]}`, with at most 10 entries, each the origin and path of a rejected callback only (no query, fragment, user info, state or client id). A value that is not an HTTP(S) URL is logged as a fixed marker (`<not a string>`, `<unparsable>`, `<unsupported scheme>`), and `<none>` when no callback was sent.

The connector URL is `https://mcp.desearch.ai/mcp`. On the sign-in page, paste a key from [console.desearch.ai/api-keys](https://console.desearch.ai/api-keys). Leave a client id blank when the client can register itself.

Sign-in through the Desearch console (when `DESEARCH_CONNECT_SECRET` and `DESEARCH_CONSOLE_URL` are both set): the sign-in page leads with "Continue with Desearch" and keeps the API key form as the second choice. The browser goes to the console, where the person signs in or signs up and allows the connection. The console makes an API key on its server and sends it to `POST /connect/complete` with the shared secret; the key never appears in a URL. The answer carries a one-time return token that the console gives only to the browser that pressed Allow. That browser returns to `GET /connect/return`. The authorization code is issued only to a browser that holds both the cookie set when the sign-in started and that token, so the person who starts a sign-in must be the person who allows it. `POST /connect/info` tells the console which client is asking. A sign-in is single use.

Agents (when `DESEARCH_AGENTS_LINK_URL` and `DESEARCH_AGENTS_API_BASE` are set, and the request carries a key): 43 more tools, all named `agent-*`, let an assistant run a job for a person instead of a single search. `agent-start` lists the agent types and returns the chosen agent's playbook with the person's current state. The full list is under [Agent tools](#agent-tools). A playbook is text on the server (`agents/`), so changing how an agent works is a deploy, not a new release in any client. A campaign starts sending only with an approval token that only a preview returns and the assistant's statement that the person said yes. A single reply (`agent-reply`), a direct message (`agent-message`) and a resend of failed campaign messages (`agent-campaign-retry`) need no token: they act on `person_said_yes`, after the person saw the exact text, or the count and the most it can cost. Prices come from the agents service, never from this server: when the service turns something off for now (its price in `prices` is null, as for messages written by AI and suggested replies), the tools stop offering it, say so in plain words and list it in `off_for_now`, and it comes back by itself once the service sends a price again. A domain bought in Desearch is paid once, for one year, and does not renew.

Environment variables for the host:

| Variable | Required | Purpose |
| --- | --- | --- |
| `OAUTH_ISSUER` | Production | Canonical origin with no trailing slash, for example `https://mcp.desearch.ai`. Required when `NODE_ENV=production` or `VERCEL` is set. The process refuses OAuth and bearer challenges if it is unset. The issuer is never taken from `X-Forwarded-Host`. Locally, the request URL is used. |
| `OAUTH_RESOURCE` | No | Canonical MCP URL. Default is `{OAUTH_ISSUER}/mcp`. Access tokens are rejected when their stored audience does not match this resource. |
| `OAUTH_STORE` | Production | `memory` (local default) or `redis`. Production (`NODE_ENV=production` or `VERCEL`) refuses to start unless this is `redis`. |
| `REDIS_URL` | When `OAUTH_STORE=redis` | Redis connection string (`redis://` or `rediss://`). |
| `OAUTH_ENCRYPTION_KEY` | When `OAUTH_STORE=redis` | 32-byte key, base64 or hex. Generate with `openssl rand -base64 32`. Encrypts stored API keys. |
| `OAUTH_ACCESS_TTL_SEC` | No | Access token lifetime. Default 3600. Range 60 to 86400. |
| `OAUTH_REFRESH_TTL_SEC` | No | Refresh token lifetime. Default 30 days. Range 300 to 90 days. |
| `OAUTH_CODE_TTL_SEC` | No | Authorization code lifetime. Default 300. Range 30 to 600. |
| `OAUTH_CLIENT_TTL_SEC` | No | Dynamic client lifetime. Default 90 days. Range 3600 to 5 years. |
| `OAUTH_REGISTER_RATE_LIMIT` | No | Registration attempts per IP per window. Default 10. Range 1 to 10000. |
| `OAUTH_REGISTER_RATE_WINDOW_SEC` | No | Registration rate-limit window in seconds. Default 3600 (1 hour). Range 1 to 86400. |
| `OAUTH_AUTHORIZE_RATE_LIMIT` | No | Sign-in key checks per IP per window. Default 20. Range 1 to 10000. |
| `OAUTH_AUTHORIZE_RATE_WINDOW_SEC` | No | Sign-in key-check window in seconds. Default 600 (10 minutes). Range 1 to 86400. |
| `DESEARCH_CONNECT_SECRET` | No | Turns on sign-in through the Desearch console, together with `DESEARCH_CONSOLE_URL`. A random string of at least 32 characters, shared with the console. Use a different value in each environment. Unset: the sign-in page offers only the API key form. |
| `DESEARCH_CONSOLE_URL` | With the secret | Console origin the sign-in page sends the browser to, for example `https://console.desearch.ai`. Must be `https`. There is no default, so one environment cannot send people to another's console. |
| `OAUTH_CONNECT_TTL_SEC` | No | How long a console sign-in may take. Default 600. Range 60 to 1800. |
| `DESEARCH_AGENTS_LINK_URL` | No | Turns on the agent tools, together with `DESEARCH_AGENTS_API_BASE`. The Desearch console function that links an account to its agents workspace. Must be `https`. |
| `DESEARCH_AGENTS_API_BASE` | With the link URL | Base URL of the agents service API, including `/v1`. Must be `https`. Without both, the server registers no agent tools: `/mcp` and stdio list 19 tools (52 with `DESEARCH_MCP_LEGACY_TOOLS=1`, or on npm 0.15.0). |
| `DESEARCH_AGENTS_CONNECT_PAGE_URL` | No | The Desearch console page that opens an account-connect link, for example `https://console.desearch.ai/accounts/connect`. Set: `agent-connect-link` returns a link to that page, which checks the link against the signed-in person's own workspace. Unset: LinkedIn, email, X and Telegram cannot be connected from the chat (the tool says so and gives no link); the agents service's own link is never handed out. |
| `DESEARCH_MCP_LEGACY_TOOLS` | No | `1` or `true` brings back the old tool list on `/mcp` and stdio: the 52 tools of npm 0.15.0, including `ai-search`, `web-search`, the X, social and Monitors tools and `balance` (see [Legacy tools](#legacy-tools-self-hosted-with-desearch_mcp_legacy_tools1-or-npm-0150)). Off by default; the hosted server does not set it. `/mcp/search`, `/mcp/web`, `/mcp/x`, `/mcp/social` and `/mcp/full` do not follow it. |
| `DESEARCH_API_BASE` | No | Desearch API host. Default `https://api.desearch.ai`. Used by the key check and by every tool, both the routes the server calls directly (People Search, Company Search, Monitors, `search-api`, `people-search-export`, `balance`, and the social tools) and the tools built on `desearch-js` (`ai-search`, the X tools, `web-search`, the links searches, `search`, `fetch`, `extract`, and `web-crawl`), for example to test against a staging API. |
| `OAUTH_REQUIRE_AUTH_ON_INITIALIZE` | No | Set to `true` to require a key or access token on `initialize`. Default is off, so keyless `initialize` stays public, except from Cursor and VS Code, which always get the 401 so they sign in before connecting. `tools/list` stays public either way. |

The key check calls `GET /twitter/trends?woeid=1&count=1`. A real key is authenticated and then rejected as invalid input (HTTP 422), so the check does not run a full trends query. Only 422 counts as a valid key. `401` and `403` reject the key. Any other status, including a 2xx, is a verification error and is not treated as valid.

`POST /register` allows 10 requests an hour per IP. The sign-in key check allows 20 requests every 10 minutes per IP. A request past the limit returns 429 with `Retry-After`. On Vercel the address is the first `X-Forwarded-For` hop. The sign-in page uses `Referrer-Policy: same-origin` and posts `response_type=code` with the other authorize fields. The form accepts a same-origin `Origin` or `Referer`, and accepts `Sec-Fetch-Site: same-origin` when `Origin` is missing or `null`. It rejects `Sec-Fetch-Site` `cross-site` and `same-site`, a foreign `Origin`, and a POST that has no origin signal.

### Use with Claude (custom connector)

Desearch is not in the Claude Connectors Directory yet. You can add the hosted server as a custom connector with your Desearch API key, or with OAuth sign-in.

Sources: [Custom remote MCP connectors](https://claude.com/docs/connectors/custom/remote-mcp) and [connector authentication](https://claude.com/docs/connectors/building/authentication). Request-header authentication is a beta feature in Claude.

**Claude.ai / Claude Desktop (organization admin)**

1. Open **Organization settings > Connectors**.
2. Select **Add**, then **Custom**. If asked for the connector type, choose **Web**.
3. Server URL: `https://mcp.desearch.ai/mcp`
4. Sign-in option: **No sign-in**.
5. Under **Request headers**, add `Authorization` with `Bearer <DESEARCH_API_KEY>` as the value, replacing `<DESEARCH_API_KEY>` with your Desearch API key.
6. Select **Add**.

The header value is stored once and shared by everyone in the organization who uses the connector.

OAuth alternative: choose sign-in instead of a request header, leave the OAuth client id empty so the client can register itself, and paste a Desearch API key on the Desearch page. The callback URL for hosted Claude apps is `https://claude.ai/api/mcp/auth_callback`. Claude Code uses a loopback callback, which this server accepts on any port.

**Claude Code**

```bash
claude mcp add --transport http desearch https://mcp.desearch.ai/mcp \
  --header "Authorization: Bearer your-api-key"
```

### Run locally

```bash
npm install
npm run build
npm run start:http
```

This listens on `127.0.0.1:3000`, so only this machine can reach it. `PORT` and `HOST` override that; set `HOST=0.0.0.0` to accept connections from other machines. `MCP_TRANSPORT=http` is the same as `--http`.

```bash
curl -sS http://127.0.0.1:3000/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'Authorization: Bearer your-api-key' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"smoke","version":"0.0.1"}}}'
```

Cursor (or any remote MCP client):

```json
{
    "mcpServers": {
        "desearch": {
            "url": "http://127.0.0.1:3000/mcp",
            "headers": {
                "Authorization": "Bearer your-api-key"
            }
        }
    }
}
```

The image default is stdio MCP (`node build/index.js`). Registries such as Glama start the container and speak MCP on stdin/stdout, so the image does not pass `--http` unless you override it. Stdio requires `DESEARCH_API_KEY`.

Streamable HTTP is an override. Replace the command with `--http`, or set `MCP_TRANSPORT=http` and keep the default command. The image still exposes port 3000 for that mode and sets `HOST=0.0.0.0`, so the published port answers from outside the container.

```bash
docker build -t desearch-mcp .
# stdio (image default)
docker run --rm -e DESEARCH_API_KEY=your-api-key -i desearch-mcp
# Streamable HTTP
docker run --rm -p 3000:3000 desearch-mcp node build/index.js --http
# same HTTP mode via env, without replacing the command
docker run --rm -e MCP_TRANSPORT=http -p 3000:3000 desearch-mcp
```

### Deploy on Vercel

Vercel fits the MCP handler because each JSON-RPC call is one response. `vercel.json` builds the project, serves `POST /mcp`, and sets the function duration to 60 seconds. The same file rewrites the public OAuth paths to `/api/*`. The server accepts those rewritten paths and the public paths, and the metadata documents still advertise the public paths. Hobby plans cap function duration lower than that, so AI Search tool calls need a plan that allows at least 60 seconds. `initialize` and `tools/list` are short either way.

OAuth codes and tokens need shared storage. On Vercel set `OAUTH_STORE=redis`, `REDIS_URL`, `OAUTH_ENCRYPTION_KEY`, and `OAUTH_ISSUER=https://mcp.desearch.ai`. The server refuses OAuth when `OAUTH_ISSUER` is unset or `OAUTH_STORE` is not `redis`, because Vercel sets `VERCEL` on every function. `OAUTH_REQUIRE_AUTH_ON_INITIALIZE=true` is optional. Leave it unset unless a client treats public `initialize` as a reason to skip sign-in.

No server-side Desearch API key is required in the Vercel project. After deploy, the endpoint is:

`https://<project>.vercel.app/mcp`

`https://mcp.desearch.ai/mcp` is the public hostname. This repo does not create DNS records. Clients send `Authorization: Bearer <DESEARCH_API_KEY>` (preferred). The `x-api-key` header is also accepted.

The same `node build/index.js --http` process is the fallback if you would rather run a long-lived Node host instead of Vercel. Outside Docker it listens on `127.0.0.1` unless you set `HOST` (for example `HOST=0.0.0.0`). The Docker image defaults to stdio; pass `--http` or set `MCP_TRANSPORT=http` to serve Streamable HTTP from it.

### OpenAI Apps domain verification

`GET https://mcp.desearch.ai/.well-known/openai-apps-challenge` serves the exact domain verification token as plain text, with no trailing newline and `Cache-Control: no-store`. It requires no authentication. `HEAD` returns the same headers with no body.

The public token from the OpenAI Apps portal (Verify Domain) is set in the `OPENAI_APPS_CHALLENGE_TOKEN` constant in `openai-apps-challenge.ts`. Set the `OPENAI_APPS_CHALLENGE_TOKEN` environment variable in Vercel and redeploy to override it. Environment values are trimmed; unset, empty, whitespace-only or `REPLACE_WITH_OPENAI_APPS_CHALLENGE_TOKEN` values fall back to the source token.

## Troubleshooting 🔧

### Common Issues

1. **Server Not Found**

    - Check Claude or Cursor Desktop configuration syntax
    - Ensure Node.js is installed

2. **API Key Issues**

    - Confirm your `DESEARCH_API_KEY` is valid
    - Check the `DESEARCH_API_KEY` is correctly set in the Cursor or Claude Desktop config
    - Verify that there are no spaces around the API key
    - For the remote HTTP server, send `Authorization: Bearer <DESEARCH_API_KEY>` (preferred); `x-api-key` is also accepted. A hosted `DESEARCH_API_KEY` environment variable is not used for those requests.

3. **Connection Issues**

    - Restart Claude Desktop or Cursor IDE completely
    - Check Claude Desktop logs:

    ```bash
    # macOS
    tail -n 50 -f ~/Library/Logs/Claude/mcp*.log

    # Windows
    type "%APPDATA%\Claude\logs\mcp*.log"
    ```
