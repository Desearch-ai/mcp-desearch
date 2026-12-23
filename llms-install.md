# Installing the Desearch MCP server

These steps are for an AI agent (for example Cline) installing the Desearch MCP server for a user.

## 1. Get an API key

Ask the user for their Desearch API key. If they do not have one, they can create it at https://console.desearch.ai/api-keys. Never write the key into a file that is committed to a repository.

## 2. Option A: hosted server (recommended, no local install)

The hosted Streamable HTTP endpoint is `https://mcp.desearch.ai/mcp`. Send the key as `Authorization: Bearer <DESEARCH_API_KEY>`. The hosted server also accepts `x-api-key` as an alternative. A client that supports OAuth can sign in instead: the server asks for the same Desearch API key on its own page.

```json
{
  "mcpServers": {
    "desearch": {
      "url": "https://mcp.desearch.ai/mcp",
      "headers": {
        "Authorization": "Bearer <DESEARCH_API_KEY>"
      }
    }
  }
}
```

If the client asks for a transport type, choose Streamable HTTP.

## 3. Option B: local stdio server

Requires Node.js v20.18.1 or higher. The npm package is `desearch-mcp-server` and it reads the key from `DESEARCH_API_KEY`.

```json
{
  "mcpServers": {
    "desearch": {
      "command": "npx",
      "args": ["-y", "desearch-mcp-server@latest"],
      "env": {
        "DESEARCH_API_KEY": "YOUR_DESEARCH_API_KEY"
      }
    }
  }
}
```

## 4. Check the install

Hosted `https://mcp.desearch.ai/mcp` lists 19 tools: `search-api`, `search`, `fetch`, `extract`, `people-search`, `people-search-status`, `people-search-pause`, `people-search-resume`, `people-search-cancel`, `people-search-tasks`, `people-profiles`, `people-search-export`, `company-search`, `company-enrich`, `company-search-status`, `company-search-pause`, `company-search-resume`, `company-search-cancel`, `company-search-tasks`. With a key or after sign-in it also lists the 43 `agent-*` tools. `https://mcp.desearch.ai/mcp/search` lists the same 19 without the Agents tools, and `https://mcp.desearch.ai/mcp/web` lists 4: `search-api`, `search`, `fetch`, `extract`. The X, social and Monitors tools, `balance` and `web-search` are on the hosted addresses `/mcp/x`, `/mcp/social` and `/mcp/full` (see the README).

The local npm package `desearch-mcp-server@0.15.0` still lists the older 52 tools (the 19 above plus `ai-search`, `web-search`, `web-links-search`, `web-crawl`, the X tools, the social tools, the Monitors tools and `balance`) until the next release, which brings the 19-tool list to stdio.

Run one `search-api` call (for example `{"query": "desearch", "count": 10}`, billed $0.003) and confirm it returns `results`. What a missing or wrong key looks like depends on the transport:

- Hosted server (`https://mcp.desearch.ai/mcp`): listing tools works without a key, so a successful connection alone does not prove the key is set. A tool call without a key is refused with HTTP 401 and a `WWW-Authenticate` header (the client may offer an OAuth sign-in instead). A key that the Desearch API rejects gets HTTP 200 with no `WWW-Authenticate` header, and the tool result has `isError: true` and the text `Desearch: HTTP 401: Credential rejected`: the key is not valid.
- Local server (`npx -y desearch-mcp-server@latest`): without `DESEARCH_API_KEY` the server does not start (it exits with `DESEARCH_API_KEY environment variable is required`), so the client shows a failed or closed connection. If the tool returns an error that mentions HTTP 403, the key is not valid.

Do not use `people-search`, `company-search`, or `company-enrich` to check the install: each starts a paid job billed to the user's Desearch balance.

## 5. People Search

`people-search` starts a paid job billed to the user's Desearch balance. It finds people on X, YouTube, LinkedIn, or TikTok who match a plain-language description. It is asynchronous: it reserves `count` people at the platform's per-person price, returns a `task_id` at once, and bills only the people it delivers (a search that finds no one is free). The search usually runs for 1 to 5 minutes. Poll `people-search-status` with the `task_id` and pass `next_cursor` back as `cursor` to get only new people. `people-search-pause`, `people-search-resume`, and `people-search-cancel` pause, resume, or cancel a search. `people-search-tasks` and `people-profiles` list past searches and everyone they found, and `people-search-export` returns them as CSV or JSON Lines text (cut to `max_rows` rows, default 100). All of those are free.

Example prompt: "find 10 TikTok skincare creators with a public email". The agent calls `people-search` with `{"platform": "tiktok", "query": "Skincare creators who review skincare products", "count": 10, "require_contact": true}`, then `people-search-status` with the returned `task_id` until `done` is `true`.

## 6. Company Search

`company-search` finds companies on the web that match a plain-language description, and `company-enrich` reads the 1 to 200 domains you send. Each starts a paid job billed to the user's Desearch balance: it reserves `count` companies (Company Enrich: one per domain sent) at the route's per-company price, returns a `task_id` at once, and bills only the companies it delivers (a task that delivers none is free). A Company Search with `max_cost_usd` reserves that budget instead and also bills its search effort, even when it finds few companies or none, so an agent sets it only when the user agreed to the amount; `continue_from` continues an ended search with only new companies. Each company comes with its public emails, phones, and social profiles, and its leaders (CEO, founders, CTO, and CFO by default) with their LinkedIn profiles and emails (found on its pages or inferred from its address pattern, and each checked); every contact keeps the page it came from. Poll `company-search-status` with the `task_id`. Companies arrive with `enrichment` status `partial` and later stages fill them in: pass `next_cursor` back as `cursor` to get only new companies, and read again without `cursor` to get the latest version of the ones you have. `company-search-pause`, `company-search-resume`, and `company-search-cancel` pause, resume, or cancel a task, and `company-search-tasks` lists past tasks. All of those are free.

Track mentions (the Monitors API) follows mentions of a brand, a competitor, or a topic. `monitor-create` sets up a monitor: a search over `web`, `x`, `reddit`, `youtube`, `threads`, `tiktok`, and `meta_ads` (Meta Ad Library ads; the query is keywords) (or up to 10 watched accounts per source: `x_accounts`, `reddit_subreddits`, `youtube_channels`, `tiktok_accounts`, `threads_accounts`, and `instagram_accounts` and `facebook_pages`, which the `instagram` and `facebook` sources need; or up to 10 TikTok or Instagram hashtags with `tiktok_hashtags` and `instagram_hashtags`, which find posts from any account and are enough for `instagram`) that reruns every `interval` (1h to 7d) and keeps only new items that pass the screen (`relevant`, `new_info`, and one question per `criteria` entry; kept at `min_score`). Creating, reading, changing, and deleting monitors is free; each run is billed when it ends (its searches at list price, $0.05 per 1,000 items screened, and the summary's LLM usage plus 50%). `monitor-estimate` prices a configuration. `monitor-items` and `monitor-run` read what it kept, `monitor-runs` lists runs, `monitor-update` changes or pauses it, `monitor-trigger` runs it now (billed), and `monitor-delete` removes it. With `webhook_url`, kept items are POSTed to it, signed with the `webhook_secret` returned once by `monitor-create` and `monitor-webhook-rotate-secret`; `monitor-webhook-test` sends a test event.

Example prompt: "find 25 Series A fintech startups in Berlin with a leader's email". The agent calls `company-search` with `{"query": "Series A fintech startups in Berlin building payment infrastructure", "count": 25, "countries": ["DE"], "require": ["leader_email"]}`, then `company-search-status` with the returned `task_id` until `done` is `true`.

More details: [README.md](README.md).
