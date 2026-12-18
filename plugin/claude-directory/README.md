# Desearch Web Search

Web search and page reading for Claude, from Desearch.

Remote MCP server: `https://mcp.desearch.ai/mcp/web` (Streamable HTTP). Sign in with your Desearch account when Claude asks (OAuth), or send a Desearch API key in the `Authorization: Bearer <key>` header.

## Tools

| Tool | What it does |
| --- | --- |
| `search-api` | Web search on the Desearch index: ranked pages with the passage that best matches the query, and an optional short answer with numbered citations. |
| `search` | Web search that returns titles and links. |
| `web-links-search` | Web search that returns links (older route, kept for existing users). |
| `fetch` | Reads a public web page or PDF as text, in parts for long pages. |
| `extract` | Reads a public web page or PDF as text, markdown or HTML. |
| `web-crawl` | Reads a public web page as text or HTML (older route, kept for existing users). |
| `balance` | Shows what your Desearch account can still spend, in US dollars. Free. |

All tools are read only.

## What this server does not do

- It does not search, read or return X (Twitter) or social network pages (LinkedIn, Facebook, Instagram, TikTok, Threads, Reddit, YouTube, Pinterest, Snapchat). Page reading refuses those links and search leaves them out of results.
- It has no tools that look up people, companies or contact details, and none that post, send or change anything.

## Data and billing

Each search or page read is a paid call billed to your Desearch account balance; prices are on https://www.desearch.ai/pricing. Pages are read from the public web only when you ask for them.

- Privacy policy: https://www.desearch.ai/privacy-policy
- Terms: https://www.desearch.ai/terms-of-service
- Support: support@desearch.ai
- Source: https://github.com/Desearch-ai/mcp-desearch

## Files

This folder holds the three parts of the listing as separate files:

- `.claude-plugin/plugin.json`: the manifest
- `.mcp.json`: the connection to `https://mcp.desearch.ai/mcp/web`
- `README.md`: this file
