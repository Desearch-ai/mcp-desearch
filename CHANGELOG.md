# Changelog

## Unreleased

- `extract` and `web-crawl` name two more `error_code` values of the API (desearch-public-api #1018): `unreachable` (the site refused the connection, the connection to it timed out, or its DNS servers failed) and `site_error` (the site itself answered with a server error). Both are HTTP 422 and not charged. Tool behavior is unchanged; the tool text, README, skill and `lobechat/openapi.json` list them.
- `/mcp/full`: everything the server still offers, for customers who lost Monitors, `balance` and `web-search` when `/mcp` was trimmed. It registers everything `/mcp` lists (the Desearch Agents tools and prompts where the agents service is configured) plus the X and social read tools (`x-search`, `x-posts-by-urls`, `x-post-by-id`, `x-posts-by-user`, `x-post-retweeters`, `x-user-posts`, `x-user-replies`, `x-post-replies`, `x-trends`, `tiktok`, `instagram`, `facebook`, `youtube`, `reddit`, `threads`), the twelve `monitor-*` tools, `balance` and `web-search`: 48 tools, 91 with the 43 Agents tools. The deprecated `ai-search`, `web-links-search`, `x-links-search` and `web-crawl` are not registered and no tool text names them. Because it has the social tools, `extract`, `fetch`, `search` and `search-api` do not refuse or drop X and social pages here (as on the legacy tool set). Own server instructions. Same sign-in as `/mcp`, metadata at `/.well-known/oauth-protected-resource/mcp/full`, with and without the trailing slash, not tied to `DESEARCH_MCP_LEGACY_TOOLS`. The other addresses are unchanged.
- `/mcp/social`: reads only, for customers whose gateway lost the social tools when `/mcp` was trimmed. 15 tools: the X read tools (`x-search`, `x-posts-by-urls`, `x-post-by-id`, `x-posts-by-user`, `x-post-retweeters`, `x-user-posts`, `x-user-replies`, `x-post-replies`, `x-trends`) and `tiktok`, `instagram`, `facebook`, `youtube`, `reddit`, `threads`. No web search, page reading, `x-links-search`, People Search, Company Search, Monitors, `ai-search`, `balance`, Agents tools or prompts. Own server instructions. Same sign-in as `/mcp` (API key header, or OAuth on the `/mcp` resource, metadata at `/.well-known/oauth-protected-resource/mcp/social`), with and without the trailing slash, and not tied to `DESEARCH_MCP_LEGACY_TOOLS`. `/mcp`, `/mcp/search`, `/mcp/web` and `/mcp/x` are unchanged.
- `search` stays up when `GET /web` is down: on a 502, 503 or 504, a network error, or no answer in 20 s (server setting `DESEARCH_SEARCH_TIMEOUT_MS`), it asks `POST /search` once with the same query (10 results, social domains excluded) and returns the same `{ id, title, url }` results. `/web` stays first ($0.001); the fallback costs $0.003, and `_meta` shows only what was billed. Both down: one plain error. A caller error such as 401 or 402 is returned as before, with no fallback.
- `/mcp` (and stdio) offers Web Search (`search-api`, `search`), Extract (`extract`, `fetch`), People Search and Company Search with the tools that follow and stop their jobs (19 tools), and the Desearch Agents tools (`agent-*`) as before. X and social tools, `ai-search`, `web-search`, `web-links-search`, `x-links-search`, `web-crawl`, Monitors and `balance` are not registered, so they are neither listed nor callable by name. Web Search and Extract refuse and drop X and social network pages. The old tools stay in the code: the server setting `DESEARCH_MCP_LEGACY_TOOLS=1` brings every one of them back on `/mcp` (off by default). The REST API is unchanged.
- `/mcp/search` for stores: the same 19 tools without Agents. Same sign-in; `/.well-known/oauth-protected-resource/mcp/search` returns the `/mcp` metadata.
- `/mcp/web` drops `balance`: `search-api`, `search`, `fetch`, `extract`.
- Web only endpoint `/mcp/web` for connector directories: the same code, sign-in and key as `/mcp`, with only `search-api`, `search`, `fetch`, `extract` and `balance`. Other tools are not registered there, so they are neither listed nor callable by name. `fetch` and `extract` refuse X and social network pages; `search` and `search-api` drop links to them, and `search-api` adds their domains to `exclude_domains`. `/.well-known/oauth-protected-resource/mcp/web` returns the `/mcp` metadata (one OAuth resource). Separate manifest, README and `.mcp.json` in `plugin/claude-directory`. `/mcp` is unchanged.

## 0.15.0

Cursor and VS Code sign in before they connect, sign-out at the issuer, X paging and sort, People Search budget and filters, and an optional unsubscribe line for email campaigns. Tool names are unchanged (52 tools).

- Sign-out at the issuer: `POST /revoke` (RFC 7009, public clients) revokes an OAuth sign-in by its access or refresh token, and `/.well-known/oauth-authorization-server` lists it as `revocation_endpoint` with `revocation_endpoint_auth_methods_supported` `["none"]`. Either token ends the whole sign-in, so the other one stops working too; the token must belong to the `client_id` sent. Unknown, expired, already revoked and other clients' tokens all get an empty 200; a missing `token` or `client_id` is 400. `/mcp` now also refuses an access token whose sign-in was revoked even if the token record was written during the revoke.
- Cursor and VS Code sign in before they connect: a keyless `initialize` from them (`clientInfo.name` "cursor-vscode", "Cursor", "Visual Studio Code" or "Visual Studio Code - Insiders") now gets 401 with the `WWW-Authenticate` challenge. With a public `initialize`, Cursor showed "Error · Unauthorized" with no Authenticate button, and VS Code listed the 52 keyless tools before adding its sign-in, so the `agent-*` tools did not show. Every other keyless client, `tools/list`, and requests with a key or token are unchanged.
- X paging, as the API has it: `x-search`, `x-posts-by-user`, `x-user-replies`, and `x-post-replies` take `cursor`, and when there is another page the result has one more text part, `{ "next_cursor", "next" }` (the API's `x-desearch-next-cursor` header). The first text part, the posts, is unchanged. These four routes are called directly, because desearch-js 1.5 returns no headers; the query parameters are the same. A cursor takes up to 8,192 characters (a search cursor grows page by page).
- `x-search` takes `sort`: `Top` (default, as before) or `Latest`. Its `count` is now checked (1–100, whole number) before the call.
- `count` on `x-search` and `x-posts-by-user` says what the API does with it: the API reads whole pages of up to 20 posts and returns every post on them, each one billed, so `count` 5 can return up to 20 posts. The tools return them all and do not cut the list, since cut posts would still be billed. `x-user-replies` and `x-post-replies` return at most `count`, as before.
- `people-search` takes `max_cost_usd` (a search budget, only with the user's agreement), `active_within_days` (X: posted within that many days, 1–365), and on TikTok `countries` and `min_engagement_rate` (0–1). People show `last_post_at` (X) and `engagement_rate` when the API has them.
- `company-search-status` with `include_companies: false` no longer returns the companies held for review (`progress.review`); their count stays in `progress.filtered.needs_review`. Its find-more hint now states the option (a new `company-search` with `continue_from`) and that it is a new paid search to start only if the user asks, instead of telling the assistant to offer one.
- `agent-launch` takes `unsubscribe_link` (email campaigns only, off by default): `true` ends each email with a visible unsubscribe line, `false` or omitted ends it with the text as written. It is sent with the start (`POST /campaigns/{id}/run`) only when given, in the same write that starts the campaign, so the approval stays good; it is part of the launch's idempotency key. Turning it on for a campaign on another channel is refused before anything starts. The preview, the email draft (`agent-draft-campaign`) and the start say whether the line is on (`unsubscribe_link`). Recipients can unsubscribe from their mail app either way. The agents service accepts `unsubscribe_link` on `POST /campaigns/{id}/run` and returns it in the preview.

## 0.14.0

Sign-in without an API key, off by default. Tool names are unchanged (52 tools).

- With `DESEARCH_CONNECT_SECRET` and `DESEARCH_CONSOLE_URL` set, the hosted sign-in page leads with "Continue with Desearch": the person signs in or signs up on the Desearch console and allows the connection, and the console makes the API key on its server. Pasting a key stays as the second choice. Without them the page is unchanged.
- New routes for that sign-in: `POST /connect/info` and `POST /connect/complete` (console to server, shared secret) and `GET /connect/return` (the browser coming back). The authorization code goes only to a browser that both started the sign-in and allowed it, and a sign-in is single use.
- Agents, off by default: with `DESEARCH_AGENTS_LINK_URL` and `DESEARCH_AGENTS_API_BASE` set, the server adds ten tools (`agent-start`, `agent-brief`, `agent-status`, `agent-import-link`, `agent-save-list`, `agent-connect-link`, `agent-draft-campaign`, `agent-launch`, `agent-replies`, `agent-reply`) and one sentence to its instructions. `agent-start` returns a playbook (Sales or Backlinks) that tells the assistant which tools to use, in what order, and what needs the person's yes. Launching a campaign needs an approval token from a preview and `person_said_yes`; a reply goes only to someone who wrote first. Without those two variables the tool list is unchanged (52 tools). A connect link is handed out as a short link on this server (`/l/<code>`), which redirects to the console page.
- Lead agents: the Sales agent finds people the way the Desearch Agents app does. Five more agent tools (`agent-lead-create`, `agent-lead-agents`, `agent-leads`, `agent-lead-run`, `agent-lead-update`) create a lead agent from the ideal customer and one source (LinkedIn, X, Companies or YouTube, each on its Desearch search), follow it, report the people it found best first (score, why they fit, how to reach them) and run, pause or change it. Creating or running one needs `person_said_yes`; one that runs on its own needs a monthly spending limit. `agent-start` now shows the person's lead agents and where a lead agent can look with the price per person. The Sales playbook follows that path (what you need, ideal customer, where to look, lead agent, report, messages, answers), and two starters (`find-customers`, `check-answers`) are listed as prompts where the agent tools are on.
- Agent types and the rest of outreach: `agent-start` lists six agent types (`b2b-sales`, `local-business`, `creators`, `social-listening`, `competitor-crowd`, `partnerships`) beside Sales and Backlinks; each adds a section made from its template (`GET /agent-templates`, or the built-in copy in `agents/templates.ts`) with the starting drafts, and has its own prompt. TikTok is a lead agent source. Campaigns go out on Telegram and WhatsApp too, and WhatsApp connects on the console's QR page. Six more agent tools: `agent-reply-mode` (off, suggest or auto-reply per account; auto-reply needs `person_said_yes`), `agent-contacts`, `agent-contact-update`, `agent-contacts-delete`, `agent-group-update` and `agent-group-delete` (both deletes need `person_said_yes`). `agent-replies` shows the reply Desearch suggests. A contact saved with only an email is stored as an email contact, not an X profile.
- Spend, domains, the daily email and Instagram: five more agent tools. `agent-spend` shows a month's spend by kind and lead agent with the total and the billing page (`GET /usage`); `agent-start` and `agent-status` carry `spent_this_month_usd`. `agent-domains-search`, `agent-domains` and `agent-domain-buy` find, list and buy a separate domain with up to five mailboxes to send email from, paid from the Desearch balance (`/domains` routes); buying needs `person_said_yes` and the confirmed total, and a changed price is asked again. `agent-digest` reads or sets the daily email (`GET`/`PUT /digest`). Lead agents show their last run (found X of the Y asked for, and why a run found fewer, with what to offer). Instagram connects on the console's sign-in page and Instagram campaigns can be drafted; both playbooks forbid asking for or taking a password or login code in the chat. A lead's reason says "ideal customer", never ICP.
- Buying signals and a first line per person: `agent-signals` checks 1-20 accounts (names or websites, or the companies on a saved list) for funding, hiring and new-leader news, one Desearch web search (`POST /search`, the search-api search on the person's key) per account and kind, and answers with a counts line, an Account · Signal · Source · Date table (at most three per account, newest first, the search's own date or none) and the next steps; `dry_run` counts the searches first. `agent-draft-campaign` takes `openers` (one plain line per contact id, at most 300 characters, no braces, angle brackets or LinkedIn member ids, checked by the service's own rules before it is called) for `{{opener}}`, shows how each person's first message opens (Contact · First message opens with), says when openers were skipped or how many people still have none (`missing_opener`, also after a preview with `agent-launch`), and ends with "Nothing sends until you approve it." and the link to review the draft. Lead and contact tables add Source and Found when known, and `agent-save-list` keeps a `source_url`. A new agent type, `buying-signals`, has its own starter ("Find accounts with buying signals"), and the Sales playbook has a Buying signals way.
- The Outreach agent: `agent-start` with agent `outreach` writes to people the person already has (a list a lead agent, a search or a monitor saved, or their own list brought with `agent-import-link`) and finds nobody new. Its playbook picks the list with the person, writes each person's first line from their why or their company's news (`agent-signals`), drafts and launches after a yes, and handles the answers. A new starter, "Write to people I already have", follows the Sales starters.
- Two more agent types, `recruiting` (candidates on LinkedIn for a role the person is hiring for, written to on LinkedIn) and `investors` (angels and fund partners on LinkedIn and X who back the person's stage, field and region, written to by email), with built-in templates and starters ("Find candidates for a role", "Find investors for my round"). The agents service needs the same two rows in `agent_templates`.
- Disconnecting an account: a new agent tool, `agent-account-disconnect` (`account_id` from `agent-status`, and `person_said_yes`). It calls `DELETE /connected-accounts/{id}`: nothing more is sent from the account, running campaigns that send only from it are paused, an email campaign with another mailbox keeps going from that one, replies on it are no longer suggested or sent automatically, and its daily account fee stops after today; conversations and contacts stay. The result names the campaigns it paused and the day the fee stops; a repeat says it was already disconnected, and a mailbox that came with a domain bought in Desearch is refused in plain words. `agent-status` offers it once an account is connected.
- Domains after buying, and reply instructions: three more agent tools. `agent-domain-mailboxes-add` adds 1 to 5 mailboxes to a domain bought in Desearch (`POST /domains/{domain}/mailboxes`; `person_said_yes` and the confirmed total, the first month from the balance; a changed price is asked again). `agent-domain-mailbox-cancel` cancels one (`DELETE /domains/{domain}/mailboxes/{email}`, `person_said_yes`): it stops now, its campaigns pause or drop it, nothing more is charged for it, and the paid month is not refunded. `agent-reply-instructions` reads or sets what every suggested answer follows (`GET`/`PUT /inbox-automation/instructions`; setting needs `person_agreed` to the exact text). `agent-domains` shows the day each domain is paid until, and each mailbox's monthly price and paid-through date.
- The channel comes first: a new agent tool, `agent-channel-check`. Without `channel` it lists only the channels the account can send messages on (`GET /campaigns/setup`; if that cannot be read, LinkedIn, Email, X and Telegram plus any channel with an account that can send), each with the person's connected accounts and, with `list_id`, how many people on that list it reaches (`GET /contacts/facets`), the one that reaches most first as the recommendation. With `channel` it says "LinkedIn connected as <name>" and the account_id to draft with, or gives the connect link (the same link `agent-connect-link` makes) with three short steps for that channel, as the person sees them: the Desearch page and its button, the channel's own sign-in (Google or Microsoft for email, the LinkedIn app's approval, Telegram's and WhatsApp's QR code, Instagram's username and code), and "come back and tell me"; `person_said_done` makes it say what is still missing. The Sales playbook asks "Which should I write from?" with those choices, checks the account, confirms it by name and drafts only then; Backlinks checks its mailbox the same way. `agent-draft-campaign` now drafts only from an account that can send now, including one named by `account_id`, and otherwise says to call `agent-channel-check`.
- LinkedIn and Telegram connect on a Desearch page: `agent-channel-check` and `agent-connect-link` now tell the person they sign in to LinkedIn on the Desearch page itself (email and password, then any code or app approval LinkedIn asks for, on the same page) and scan Telegram's QR code there (and type a two-step password there when the account has one); they never go to another site for it. X and email keep X's, Google's and Microsoft's own sign-in.
- How an account sends: a new agent tool, `agent-account-settings` (`account_id`). Without changes it reads the account's settings and the allowed range of each number (`GET /connected-accounts`). With changes and `person_asked` it calls `PATCH /connected-accounts/{id}`: messages an hour and a day, new people a day, sending hours, days and time zone, and on LinkedIn the weekly connection requests, messages and profile visits; for a mailbox its emails a day and warm-up. A value out of range is refused with the range, and nothing changes.
- The campaign loop and one-to-one messages. `agent-draft-campaign` takes `new_people_per_day` (1-500, off unless the person asks): on a lead agent's list the campaign also writes to the new people the agent finds later, up to that many a day, at the same price per message and pace, until it is paused (sent as `follow_agent`; a list no lead agent fills is refused in plain words). The draft, `agent-launch`'s preview and its start say that part (`new_people`), and the launch's yes covers it. A new tool, `agent-campaign-retry`: without `person_said_yes` it checks (`GET /campaigns/{id}/retry`) how many failed sends would go again, which are kept because they may already have reached the person, the most it can cost and when they go out; with the yes and `max_total_usd` (the figure seen) it sends them again (`POST /campaigns/{id}/retry` with `confirmed_total_usd`); kept sends say why (may already have reached the person, or refused by X); a finished campaign is paused for a new start with `agent-launch`. `agent-reply` answers on X too, with `price_usd` (the price the person was told): the reply is queued and goes out within about a minute, at the X message price, charged when it goes out; `agent-replies` gives each answer's `reply_price_usd`. A new tool, `agent-message`, writes to one saved contact (or the same message to up to 20, with `{{first_name}}` and `{{name}}`) without a campaign, from the connected account that reaches the most of them: without `person_said_yes` it shows who, from which account and the price (`GET /contacts/{id}/message-options`); with the yes and `price_usd` (per message for one, the total for several) it sends (`POST /contacts/{id}/messages`, `POST /contacts/messages`) and links the conversation in the Inbox.
- Prices of 2 December 2026: the agent tools follow the agents service's `prices` instead of fixed words. A feature is off while its price is null, and comes back by itself once the service sends a price again. Messages written by AI (`ai_written_message_usd` null): no tool offers them, a draft or preview held by the blocker `ai_writing_off` says in plain words what to change (no `{{opener}}` for people a lead agent finds later, or no `new_people_per_day`), and a draft, launch or retry the service refuses with `ai_writing_off` says why. Suggested replies (`suggested_reply_usd` null): `agent-replies`, `agent-reply-mode`, `agent-reply-suggest` and `agent-reply-instructions` say they are turned off for now and offer none, and the service's `not_available` refusal is said plainly. `agent-start` and `agent-status` list what is off in `off_for_now`. `what_you_pay` puts a free email with the other channels that cost nothing per message, and says a daily fee covers them only when there is one. Domains are paid once, for one year, and do not renew: `agent-domains-search` drops its renewal column, `agent-domains` shows the day each domain is paid until, and `agent-domain-renewal` is removed.
- Agents is in beta, behind the console's Agents switch. The instructions open with "Desearch Agents (beta)", and the first `agent-status` answer says "Agents (beta): results and prices can change." once. When the console turns Agents off, `agents-link` answers 403 `agents_unavailable` (the agents service passes on the same code from `agents-fund`), and every agent tool says "Desearch Agents isn't available right now." word for word, does nothing and tells the assistant not to try again; it is no longer taken for a sign-in problem, and the service's own text is never shown. `agent-start`, `agent-import-link` and `agent-signals`, which need nothing else from the service, check it too. The link is kept for one minute instead of ten, so turning Agents off reaches the agent tools within a minute.
- Buying domains can be off: while the agents service's `/domains` routes answer `not_available`, `agent-start` and `agent-status` say so in `off_for_now` (and `domains_off`), `what_you_pay` leaves out the domain prices, `agent-channel-check` no longer offers a sending domain, the playbooks and the buying tools say never to offer one, and a domain tool asked anyway says plainly that buying a domain in Desearch isn't available yet.
- Streamable HTTP (`--http` or `MCP_TRANSPORT=http`) now listens on `127.0.0.1` unless `HOST` is set. It used to listen on every interface (`0.0.0.0`). The Docker image sets `HOST=0.0.0.0` itself, so `docker run -p 3000:3000 <image> node build/index.js --http` works as before. A long-lived Node host that serves other machines has to set `HOST=0.0.0.0` (or the interface to listen on). Stdio and the Vercel deployment are not affected.
- Smithery: the README link, the `@smithery/cli` install commands, and `smithery.yaml` are removed. Smithery closed its hosted proxy, accounts, and CLI on 2026-10-31, so the old listing and those commands no longer work.
- Dependencies: the lockfile moves `@modelcontextprotocol/sdk` to 1.32.2, `undici` to 7.30.5, and nine transitive packages to patched releases, and `package.json` no longer allows the affected `@modelcontextprotocol/sdk` (below 1.31.1) and `undici` (below 7.30.1) versions. That clears ten of the eleven `npm audit` advisories. The remaining one (`zod`, GHSA-mrhx-c7xc-m3w5) is fixed only in zod 4 and is left for a separate change.

Monitors: a monthly spend limit (desearch-public-api #779, `docs/monitors.md` "Monthly spend limit"). No new tools (52 in total).

- `monitor-create` and `monitor-update` take `monthly_limit_usd`: the most a monitor may spend in a calendar month (UTC), 1 to 10,000 USD with at most 2 decimals. It is checked before the request (the 2-decimal rule as a refinement, not an advertised `multipleOf`) and sent only when the caller sets it, so API defaults apply and a monitor without it has no limit.
- `monitor-update` removes the limit with `remove_monthly_limit: true`, which sends `monthly_limit_usd: null`. A null tool argument means "omitted" on this server (some clients send every omitted argument as null), so a null `monthly_limit_usd` keeps the limit, as `remove_webhook` does for the webhook. Sending both is refused before the request.
- The create, update, trigger, get, and list descriptions explain the rule: a run that could take this month's spend past the limit does not start, is recorded as failed with `fail_reason: monthly_limit_reached`, holds and charges nothing, sends `monitor.run.failed` to the webhook, and pauses the monitor (`paused_reason: monthly_limit`) until the 1st (UTC), when it starts again by itself. Raising or removing the limit starts it at once. The monitor view's `monthly_limit_usd`, `spent_this_month_usd`, and `items_this_month` pass through.
- API errors now end with ` (error_code: <code>)` when the API sends one, so `monitor-trigger` reports 409 `monthly_limit_reached` and `monitor-create` and `monitor-update` report 422 `monthly_limit_below_run` (a limit below `max_run_cost_usd`). Other routes that send `error_code` gain the same suffix.
- The `next` hint of a monitor paused at its limit says it starts again on the 1st, and a run refused at the limit says nothing was held or charged (other failed runs keep "billed only for what it used").
- Every version (package, `server.json`, the Gemini extension, the plugin manifests, and `SERVER_VERSION`) is 0.14.0.
- Track mentions: people-facing words use the console's name for Monitors. The server instructions, the `monitor-create` description, the monitor tool titles (such as `Track Mentions: Create Monitor`), the docs, the plugin skill, and the manifest descriptions say Track mentions (posts, articles, videos, and ads that mention a brand, a competitor, or a topic); tool ids, arguments, error prefixes, the `/desearch/monitors` routes, and the Monitors API name are unchanged.
- `search-api` is the main web search: the server instructions list it first, and they and the `ai-search` description call `ai-search` the older route, kept for existing users (prefer `search-api`, and `x-search` for X posts). `ai-search` keeps its name and arguments.
- `DESEARCH_API_BASE` now also sets the host for the tools built on `desearch-js` (`ai-search`, the X tools, `web-search`, the links searches, `search`, `fetch`, `extract`, and `web-crawl`). Before, they always called `https://api.desearch.ai`, so with a staging host and a staging key every other tool worked and these failed with 401 `Invalid API key`. With the variable unset nothing changes.
- Merge and publish only after #779 is live on `api.desearch.ai`: until then the API's monitor models refuse `monthly_limit_usd` with a 422.

## 0.13.0

Balance: one new tool (52 in total) for `GET /desearch/balance` (desearch-public-api `docs/balance.md`).

| Tool | Route | Billed |
| --- | --- | --- |
| `balance` | `GET /desearch/balance` | Free. |

- `balance` takes no arguments (unknown ones are refused) and returns `{ balance_usd, currency }` as the API sent it: what the account behind the key can still spend, with charges from about the last minute already subtracted and top-ups (card, TAO, Gamma) shown as soon as they are credited. It is a read-only lookup (`readOnlyHint: true`, `destructiveHint: false`).
- The route is not in `desearch-js` 1.5, so the tool calls it directly through `desearch-api.ts`, like Monitors. API errors read `Get Balance error: HTTP <status>: <detail>` (503 when the API cannot read the balance).
- Every version (package, `server.json`, the Gemini extension, the plugin manifests, and `SERVER_VERSION`) is 0.13.0, and the docs and manifest descriptions say the server exposes 52 tools.
- Publish after `GET /desearch/balance` is live on `api.desearch.ai`.

## 0.12.0

Monitors: twelve new tools (51 in total) for the `/desearch/monitors` routes (desearch-public-api `docs/monitors.md`). A monitor reruns a search over `web`, `x`, `reddit`, `youtube`, and `threads` on a schedule (`1h` to `7d`), drops everything it has already seen, screens the new items (relevant, new information, and one question per criterion; kept at `min_score`), and keeps the ones that pass, readable through the API and sent to a signed webhook. Monitors are not in `desearch-js` 1.5, so `monitors.ts` calls the routes directly through `desearch-api.ts`, which now also sends `PATCH` and `DELETE`.

| Tool | Route | Billed |
| --- | --- | --- |
| `monitor-create` | `POST /desearch/monitors` | Free; with `run_now` (the API default) its first run is queued, and billed when it ends. |
| `monitor-estimate` | `POST /desearch/monitors/estimate` | Free. |
| `monitor-list` | `GET /desearch/monitors` | Free. |
| `monitor-get` | `GET /desearch/monitors/{monitor_id}` | Free. |
| `monitor-update` | `PATCH /desearch/monitors/{monitor_id}` | Free. |
| `monitor-delete` | `DELETE /desearch/monitors/{monitor_id}` | Free. |
| `monitor-trigger` | `POST /desearch/monitors/{monitor_id}/trigger` | One run, billed when it ends. |
| `monitor-runs` | `GET /desearch/monitors/{monitor_id}/runs` | Free. |
| `monitor-run` | `GET /desearch/monitors/{monitor_id}/runs/{run_id}` | Free. |
| `monitor-items` | `GET /desearch/monitors/{monitor_id}/items` | Free. |
| `monitor-webhook-test` | `POST /desearch/monitors/{monitor_id}/webhook/test` | Free. |
| `monitor-webhook-rotate-secret` | `POST /desearch/monitors/{monitor_id}/webhook/rotate-secret` | Free. |

- A run is billed for its searches at their list price, AI screening at $0.05 per 1,000 items screened, and the summary's LLM usage plus 50%; its `max_run_cost_usd` is held while it runs. The create, estimate, and trigger descriptions say so.
- `monitor-create` and `monitor-update` take the per-source options flat (`web_count`, `x_count`, `x_lang`, `x_min_likes`) and the webhook as `webhook_url` and `webhook_events`, and send them as the API's nested `options` and `webhook`. `monitor-update` removes a webhook with `remove_webhook: true`, because a null argument means "omitted" on this server. Only the arguments the caller set are sent.
- `webhook_secret` is passed through on create, on an update that changes the webhook URL, and on rotate-secret, with a `next` hint to store it and how to verify `Desearch-Signature`.
- Lists return `{ monitors | runs | items, next_cursor }` with `next_cursor` `null` on the last page. Items keep their fields, with `text` cut to 1000 characters.
- Annotations: `monitor-estimate`, `monitor-list`, `monitor-get`, `monitor-runs`, `monitor-run`, and `monitor-items` are lookups. `monitor-create` and `monitor-trigger` are `destructiveHint: false`, `idempotentHint: false`. `monitor-update` and `monitor-delete` are `destructiveHint: true`, `idempotentHint: true`. `monitor-webhook-rotate-secret` is `destructiveHint: true`, `idempotentHint: false`. `monitor-webhook-test` is `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`.
- TikTok and watched accounts (desearch-public-api #635): `sources` and the `monitor-items` source filter take `tiktok`. `monitor-create`, `monitor-update`, and `monitor-estimate` take `x_accounts`, `reddit_subreddits`, `youtube_channels`, and `tiktok_accounts` (up to 10 each) and `tiktok_count` (10, 20, or 30), sent as `options.x.accounts`, `options.reddit.subreddits`, `options.youtube.channels`, and `options.tiktok`. Names go out as given (the API cleans them, or answers 422); an empty list is sent too, so an update can stop watching accounts. The descriptions say the query and criteria still decide what is kept (`min_score: 0` keeps every new post), that items from a watched account have `data.account`, what TikTok item `data` holds, `stats.sources.<source>.accounts_failed`, and the prices (a TikTok post $0.00207, a watched X account about $0.003, a subreddit or channel $0.00207).
- The `monitor-create` description and the Monitors docs say TikTok search has no working date filter and ranks by relevance, so a TikTok keyword monitor finds a new video only when it reaches TikTok's top results; to follow creators, watch their accounts (`tiktok_accounts`).
- Instagram, Facebook, Meta ads, and Threads accounts (desearch-public-api #644): `sources` and the `monitor-items` source filter take `instagram`, `facebook`, and `meta_ads`. `monitor-create`, `monitor-update`, and `monitor-estimate` take `instagram_accounts`, `facebook_pages`, `threads_accounts` (up to 10 each) and `meta_ads_count` (10, 20, or 30), sent as `options.instagram.accounts`, `options.facebook.pages`, `options.threads.accounts`, and `options.meta_ads.count`. The descriptions say `instagram` and `facebook` read only watched accounts and need them (the API answers 422 on create, and on an update that leaves either without accounts; the tool sends the request and reports the 422, since the update rule depends on the monitor as patched), that a `meta_ads` query is keywords (a brand, product, or short phrase; a sentence finds nothing), that Threads keyword search is loose so `threads_accounts` works better, and the per-run prices (a Threads account $0.00207; Instagram, Facebook, and Meta ads per read, see below). `x_accounts` says an X username has 1–15 characters.
- `monitor-get` and `monitor-list` describe `webhook.last_delivery`, the newest delivery (`null` before the first; `status` `pending`, `delivered`, or `failed`, with `attempts`, `status_code`, `error`, and `next_attempt_at`), passed through as the API sends it; `monitor-webhook-test` says its `monitor.test` event leaves it unchanged. `monitor-run` and `monitor-items` list item `data` per source (Threads `likes`; Instagram `likes`, `comments`, `views`, `media_type`, `thumbnail`; Facebook `reactions`, `comments`, `shares`; Meta ads `page`, `active`, `cta`, `link`, `platforms`, `thumbnail`, with the ad headline as `title` and the Ad Library record as `url`) and `signals.criteria`.
- Watched hashtags on TikTok and Instagram: `monitor-create`, `monitor-update`, and `monitor-estimate` take `tiktok_hashtags` and `instagram_hashtags` (up to 10 each, any script: `skincare`, `#სილამაზე`, or a tag URL), sent as `options.tiktok.hashtags` and `options.instagram.hashtags`. A hashtag feed lists posts from any account, so a monitor finds posts outside the accounts it watches; `instagram` needs accounts or hashtags. The descriptions give the price (one read per hashtag), `stats.sources.<source>.hashtags_failed`, `data.hashtag`, the TikTok, Instagram, and Facebook post fields (`post_id`, `type`, `hashtags`, `mentions`, `media`, TikTok `saves`, Facebook `views`), and `stats.screen` `ai` or `keyword`.
- Monitors billing as documented: TikTok, Instagram, Facebook, and Meta ads reads are billed per read ($3.00 per 1,000 reads), whatever the number of posts a read returns: one per watched account, hashtag, Facebook page, TikTok keyword search, or Ad Library search; an empty or private TikTok account takes two reads. X timelines, subreddits, YouTube channels, and Threads keep their list prices. The tool descriptions, README, and parity doc say so.
- `facebook` `search` takes `sort`: `impressions` (the API default, most seen first) or `recent` (recently started ads first). Other Facebook actions refuse it before the request.
- `scripts/e2e-monitors.mjs` drives every free monitor tool over stdio against a live API (`--base-url`, `--key-env`) and deletes the monitors it creates. It never triggers a run. `--with-accounts` also checks the #644 sources: the estimate breakdown for Instagram, Facebook, Meta ads, and Threads accounts, the 422 for `instagram` or `facebook` without accounts on create and update, a monitor with all four (names cleaned, `meta_ads.count`, `webhook.last_delivery` null), items by source `meta_ads`, the 15-character X username limit, and one billed `facebook` search with `sort: "recent"` and `count: 2` (at most $0.00414).
- The Monitors routes are live on `api.desearch.ai` (desearch-public-api #635, #644, and the hashtag 7-day window #666, with their console migrations).
- Every version (package, `server.json`, the Gemini extension, the plugin manifests, and `SERVER_VERSION`) is 0.12.0, and the docs and manifest descriptions say the server exposes 51 tools.

## 0.11.1

`search-api` results have `meta` with only `notices`. Tool names are unchanged (39 tools).

- Every version (package, `server.json`, the Gemini extension, the plugin manifests, and `SERVER_VERSION`) is 0.11.1.

## 0.11.0

`search-api` returns an optional summary. Tool names are unchanged (39 tools).

- `search-api` takes `summary` (a short answer written from the results, with numbered citations; no extra charge), `include_domains` (at most 100), and `exclude_domains` (at most 1,200). The result lists `summary` first (`{ text, citations: [{ index, url, title }] }`, or `null` with `meta.notices` `Summary unavailable.`), then `results`, `meta`, and the billing fields.
- `search-api` is web search on the Desearch index; the server instructions point web questions to it.
- `ai-search` covers X posts and web (from the Desearch index) with an optional AI summary. Web results are capped at 20 per request.
- `web-links-search` is deprecated in favor of `search-api`. It keeps calling `POST /desearch/ai/search/links/web`.
- Every version (package, `server.json`, the Gemini extension, the plugin manifests, and `SERVER_VERSION`) is 0.11.0.

## 0.10.0

Cost on every tool result, as the hosted server has had since 06a3ec0.

- Every tool result from a billed Desearch API call carries `_meta.cost_usd` and `_meta.usage_count`, read from the API's `X-Desearch-Cost-Usd` and `X-Desearch-Usage-Count` headers, for every result shape: JSON objects, bare lists (`x-search`, `x-posts-by-user`, the other X tools) and text (`extract`, `web-crawl`). Before, only tools whose API body already held cost fields showed a cost. The desearch-js tools ask the SDK for the response metadata (`includeMetadata`); the direct API tools (People Search, Company Search, the social routes, `search-api`) read the headers. Content and `structuredContent` are unchanged. A tool call that makes several billed requests reports the sum; concurrent calls on one server stay apart. A free call reports `cost_usd: 0`; failed calls carry no cost.
- Every version (package, `server.json`, the Gemini extension, the plugin manifests, and `SERVER_VERSION`) is 0.10.0. The tool count is unchanged (39).

## 0.9.0

Company Search: a search budget (`max_cost_usd`) and continuing an ended search (`continue_from`), the two optional `POST /desearch/companies/search` fields of desearch-public-api #624. Both wait for that API release; until then the API answers 422 to them.

- `company-search` takes `max_cost_usd` (a number, more than 0, up to 100) and `continue_from` (a Company Search `task_id`) and sends them only when set. `company-enrich` takes neither.
- `max_cost_usd`: the whole budget is reserved (`reserved_cost_usd`), and the search goes on until it delivers `count` or spends it, instead of stopping at `cost_limit` once it costs more than the companies it found pay for. Its search effort is billed where the companies delivered do not cover it, up to the budget, even when it finds few companies or none. A budget below what `count` reserves is an HTTP 422 from the API. The argument, the tool description, and the server instructions tell the agent to set it only when the user agreed to that amount.
- `continue_from`: the new search leaves out every company the ended search delivered, held for review, or was told to exclude. The description says to send the same query and filters with the count still wanted, and that the API answers 409 while that task has not ended and 404 when it is not the caller's Company Search.
- The `query` argument and the `company-search` description name the form that checks only the companies a query names: "Restrict this search to Acme (acme.com.au) and Beta (beta.co.uk). Return only those." (no web search, `only_domains`, `completion_reason: "all_domains_processed"`). Companies named without their websites get warning `scope_not_applied`.
- Task summaries (`company-search`, `company-search-status`, the control tools, `company-search-tasks`) show `max_cost_usd` and `continue_from` from the stored request and `only_domains` from the query's interpretation, when set. `progress.effort_units` (budgeted searches) passes through with `progress`.
- The `next` hint of a search that a limit stopped before `count` (`coverage_limited`) now says how to continue it: offer the user a new `company-search` with the same query and filters, `continue_from` set to its `task_id`, and the count still wanted (at least 5). Without a budget it adds that the user may set `max_cost_usd`, which bills search effort, and only with the user's agreement; a `cost_limit` stop says whether the search ran out of its budget or stopped because it cost more than its companies pay for. Company Enrich tasks get no continue hint. The hint says "a limit stopped it", no longer "a budget stopped it". A cancelled search with a budget says it pays for its search effort so far when that is more than the companies delivered.
- `company-search-cancel` says the same. The `company-search` cost text now gives a minimum of 1 company when a search delivers any (the API's minimum since 2026-11-02), no longer 2.
- Every version (package, `server.json`, the Gemini extension, the plugin manifests, and `SERVER_VERSION`) is 0.9.0. The tool count is unchanged (39).

## 0.8.0

YouTube, Reddit, and Threads: three new tools (39 in total) for the 16 public routes tagged YouTube Search, Reddit Search, and Threads Search. They are not in `desearch-js` 1.5, so they use the same `social.ts` action table and direct API calls (`desearch-api.ts`) as `tiktok`, `facebook`, and `instagram`. Each request is billed as one unit (an empty page included; a 404, a 422, and a 5xx are free).

- `youtube`: 6 routes. `search` (`POST /desearch/youtube/search`: `query`, `type`, `upload_date`, `sort_by`, `duration`, `cursor`), `video`, `transcript` (`language`), `comments` (`order`, `cursor`), `channel`, and `channel_videos` (`sort`, `cursor`). Video ids may be full YouTube URLs.
- `reddit`: 5 routes. `search` (`POST /desearch/reddit/search`: `query`, `sort`, `timeframe`, `cursor`), `subreddit`, `subreddit_posts` (`sort`, `timeframe`, `cursor`), `post`, and `comments` (`cursor`; a tree with the replies Reddit loaded). The two `sort` lists differ by action, and a value from the other list is refused before the request. A leading `r/` on a subreddit name is removed.
- `threads`: 5 routes. `search` (`query`, `start_date`, `end_date`), `search_users`, `profile`, `profile_posts`, and `post` (with its replies and thread continuation). Threads returns one page, so the tool has no `cursor`.
- Paging: `youtube` `search`, `comments`, `channel_videos` and `reddit` `search`, `subreddit_posts`, `comments` return `{ results, next_cursor, next }` with `next_cursor` from the `x-desearch-next-cursor` header, exactly as the TikTok actions do.
- All three are lookups: `readOnlyHint: true`, `destructiveHint: false`, `openWorldHint: true`. The server instructions, README, parity doc, `llms-install.md`, `GEMINI.md`, the plugin skill, and the manifest descriptions name them.
- `scripts/e2e-youtube-reddit-threads.mjs` calls every new action once over stdio against a live API (`--base-url`, `--key-env`), plus a second page on each action that pages.
- `DESEARCH_API_BASE`, which already set the OAuth key-check host, now also sets the host for the routes the server calls directly (People Search, Company Search, `search-api`, `people-search-export`, and the social tools), so a staging API can be tested end to end. Tools built on `desearch-js` still call `https://api.desearch.ai`.

## 0.7.0

Full Desearch API coverage: five new tools (36 in total: the 31 tools of 0.6.0 plus these five) for the routes `desearch-js` 1.5 does not cover. They call the API directly through `desearch-api.ts`, the request helper `people.ts` and `companies.ts` used, now in its own module, with the same `Authorization: <key>` header and `HTTP <status>: <detail>` errors. The network stats routes stay out of MCP.

- `tiktok`: public TikTok data. `action` picks one of 7 routes: `search` (`POST /desearch/tiktok/search`), `post`, `profile`, `profile_posts`, `comments`, `hashtag`, and `trending`.
- `facebook`: public Facebook data, 6 routes: `search` and `hashtag` (Meta Ad Library ads, not organic posts), `post`, `profile`, `profile_posts`, and `comments`.
- `instagram`: public Instagram data, 6 routes: `search` (profiles, one page), `media`, `profile`, `profile_posts`, `comments` (by shortcode), and `hashtag`.
- Each social action needs and accepts its own arguments (`query`, `id`, `username`, `profile_id`, `post_id`, `video_id`, `shortcode`, `tag`, `region`, `sort`, `count` 1–100, `cursor`). A missing argument, or one the action does not take (for example a `cursor` on TikTok `trending` or Instagram `search`), is refused before any request with a message that lists what the action takes. Path arguments are URL-encoded; a leading `@` on a username and `#` on a tag are removed.
- Social paging: list actions return `{ results, next_cursor, next }`. `next_cursor` is the API's `x-desearch-next-cursor` header, `null` on the last page; send it back unchanged as `cursor` with the same action and target. Single items (`post`, `profile`, `media`) come back as the API sends them.
- `search-api`: `POST /search`, ranked pages with the passage that best matches the query. Arguments: `query`, `mode` (`fast` or `balanced`), `count` (10, 15, or 20), `start_date`, `end_date`, `highlights`, `page_text`. Unset fields are not sent.
- `people-search-export`: `GET /desearch/people/tasks/{task_id}/export` (with `task_id`) or `GET /desearch/people/profiles/export` (with `platform`), as CSV or JSON Lines text with the `people-profiles` filters. The reply is a note (rows in the file, rows shown, rows cut and why, and the API URL for the whole file), then the file text cut at a row boundary to `max_rows` rows (1–1000, default 100) and 50,000 characters. CSV keeps its header, and a quoted field with a line break stays one row. Free.
- All five are lookups: `readOnlyHint: true`, `destructiveHint: false`, `openWorldHint: true`. The server instructions, README, parity doc, `llms-install.md`, `GEMINI.md`, the plugin skill, and the manifest descriptions name them.
- `scripts/e2e-full-coverage.mjs` calls each new tool action once against the live API over stdio (`DESEARCH_API_KEY` required; `--with-people` to also start one small paid People Search job and export it).
- The Company Search export route (`GET /desearch/companies/tasks/{task_id}/export`) is still not a tool.
- Every version (package, `server.json`, the Gemini extension, the plugin manifests, and the server's `SERVER_VERSION`) is 0.7.0, and the docs and manifest descriptions say the server exposes 36 tools.

## 0.6.0

Company Search and Company Enrich tools. Company Search is live on `api.desearch.ai` since 2026-10-29.

Company Search finds companies on the web from a plain-language description; Company Enrich starts from the domains you send. Both collect each company's public emails, phones, and social profiles, and its leaders (CEO, founders, CTO, and CFO by default) with their LinkedIn profiles and emails, and every contact keeps the page it came from. They run as background tasks on the People Search engine. desearch-js 1.5 has no Company Search methods, so `companies.ts` calls the `/desearch/companies/*` routes directly with the same key header and error text as `people.ts` (the request helper is now shared).

| Tool | Route | Billed |
| --- | --- | --- |
| `company-search` | `POST /desearch/companies/search` | Yes. Reserves `count` companies at the Company Search per-company price and settles to the companies delivered (a minimum of 2 when it delivers any; nothing when it delivers none). |
| `company-enrich` | `POST /desearch/companies/enrich` | Yes. Reserves one company per domain sent at the Company Enrich per-company price and settles to the companies delivered (a minimum of 1); duplicate domains are returned. |
| `company-search-status` | `GET /desearch/companies/tasks/{id}` and `GET /desearch/companies/tasks/{id}/results` | No |
| `company-search-pause` | `POST /desearch/companies/tasks/{id}/pause` | No |
| `company-search-resume` | `POST /desearch/companies/tasks/{id}/resume` | No |
| `company-search-cancel` | `POST /desearch/companies/tasks/{id}/cancel` | No |
| `company-search-tasks` | `GET /desearch/companies/tasks` | No |

- `company-search` takes `query`, `count`, `min_score`, `exclude` (domains or URLs), `countries` and `require` (sent as `filters.countries` and `filters.require`), `roles`, `infer_emails`, `verify_emails`, `metadata`, and `idempotency_key`. `company-enrich` takes `domains` (1-200), `roles`, `infer_emails`, `verify_emails`, `metadata`, and `idempotency_key`. Only the arguments the caller set are sent. `idempotency_key` is sent as `Idempotency-Key`; a replay is returned with `existing_task: true` and is not charged again. Metadata labels follow the People Search rules and are checked before the billed call.
- `company-search-status` returns compact companies: domain, name, url, industry, location, a short description, `score` (always present; `null` for Company Enrich), `why`, up to three `reasons`, `fully_verified` and `unverified_criteria` (Company Search), `primary_email`, `primary_contact`, `contact_coverage`, emails, phones, and socials with their `source_url`, leaders with `roles`, `title`, `verified`, LinkedIn profile, and emails (each email with its `verification` status, and inferred ones with `confidence` and `pattern`), and `enrichment` (`status` and `stages`). Its page size defaults to 10 (max 100).
- The `next` hint understands results that fill in place: it says to read again without `cursor` while the task is `enriching`, to read once more without `cursor` after the task ends when companies were read while it ran, and how many companies on the page stayed `partial` when a task ended before every stage ran. Completed tasks name `all_domains_processed`, a budget stop, `no_candidates`, and `zero_qualified`.
- `company-search-tasks` filters by `type` (`search` or `enrich`), `status`, and up to 3 `metadata` pairs. Task summaries keep `search_type` (`company_search` or `company_enrich`), `completion_reason`, `coverage_limited: true` when a budget stopped the task before `count`, and `warnings` with their `code` and `message`.
- Pause, resume, and cancel take only `task_id`; a 409 is returned as a tool error with the API detail and the task's status. Errors are titled `Company Search error`, `Company Enrich error`, `Company Search Status error`, `Company Search Pause error`, `Company Search Resume error`, `Company Search Cancel error`, and `Company Search Tasks error`.
- Company tools reject unknown arguments, so a nested `filters` object or a misspelled argument is not dropped from a billed task.
- The `GET /desearch/companies/tasks/{id}/export` CSV and JSON Lines route is not a tool, like People Search's export routes.
- Annotations follow People Search: `company-search` and `company-enrich` set `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`; `company-search-status` and `company-search-tasks` set `readOnlyHint: true`, `destructiveHint: false`; `company-search-pause` and `company-search-resume` set `destructiveHint: false`, `idempotentHint: true`; `company-search-cancel` sets `destructiveHint: true`, `idempotentHint: true`. `openWorldHint` is `true` on every tool.
- The server instructions, README, `docs/API_MCP_PARITY.md`, `llms-install.md`, `GEMINI.md`, the plugin skill, and the manifest descriptions mention Company Search. The server lists 31 tools.

## 0.5.0

- `extract` and `web-crawl` accept `format: "markdown"` (headings, lists, tables and code). `full_page` is described as `text`-only.

## 0.4.0

- `extract` and `web-crawl` take `full_page` (boolean). With `format: "text"` it returns all visible text of the page, every section, table and notice, instead of only the main content. The `extract` description says what the `js_required` and `blocked` errors mean.

- Server icon for connector UIs such as the ChatGPT mention chip. The `initialize` result `serverInfo` now has `title` ("Desearch"), `websiteUrl` (https://www.desearch.ai), and `icons`: `https://mcp.desearch.ai/icon-512.png` (512x512) and `https://mcp.desearch.ai/icon-64.png` (64x64), both `image/png`. The `MCP_PUBLIC_BASE_URL` environment variable changes the icon origin. `/icon-512.png`, `/icon-64.png`, `/favicon.png` (64x64), and `/favicon.ico` (16, 32, 48, 64) are served with no auth, `Cache-Control: public, max-age=86400`, `Access-Control-Allow-Origin: *`, and `Cross-Origin-Resource-Policy: cross-origin`. On Vercel they are static files in `public/`, served before any rewrite, with those headers and an explicit `Content-Type` set in `vercel.json`. The Node HTTP server (`npm run start:http`) serves the same bytes from `icons-data.ts` on GET and HEAD; other methods return 405. The icon matches the logo in the www.desearch.ai site header: the official Desearch glyph in black (`#000000`) centered on an opaque white (`#FFFFFF`) square, as the header renders it with CSS `brightness-0` on its white bar. Only the square glyph is used, since the header wordmark is wide. `scripts/gen-icons.py` composes each size separately with Pillow from `assets/desearch-mark-white.png` (byte-identical to https://www.desearch.ai/logo.png), recolors the glyph to black from its alpha channel, and only ever downscales it, writes them to `public/`, and embeds the same bytes in `icons-data.ts`.

- Breaking tool-name change: `people-search-control` is replaced by three tools, `people-search-pause`, `people-search-resume`, and `people-search-cancel`. Each takes only `task_id` and calls the same `POST /desearch/people/tasks/{task_id}/pause`, `/resume`, or `/cancel` route as before, with the same 409 handling. Errors are titled `People Search Pause error`, `People Search Resume error`, and `People Search Cancel error`. `people-search-control` is removed with no alias. The `people-search` description, the server instructions, and the `next` hints for pausing and paused tasks name the new tools.
- Annotation fixes: `people-search` sets `destructiveHint: false` (it was `true`); it creates a task and does not delete or overwrite anything. `people-search-pause` and `people-search-resume` set `destructiveHint: false` and `idempotentHint: true`. `people-search-cancel` sets `destructiveHint: true` and `idempotentHint: true`. `people-search-status`, `people-search-tasks`, and `people-profiles` set `readOnlyHint: true` and `destructiveHint: false` explicitly. `openWorldHint` stays `true` on every tool.
- Description updates only, no behavior, schema, name, or annotation change: `people-search`, `people-search-status`, `people-search-pause`, `people-search-resume`, `people-search-tasks`, and `people-profiles` now state what each returns, whether it spends credits (`reserved_cost_usd` and `final_cost_usd`, prices at https://desearch.ai/pricing), and where the personal data comes from (public X, YouTube, LinkedIn, and TikTok profiles and posts; only publicly listed contacts; kept 30 days after a search ends).
- The `people-search-pause` description, the `TASK_STATE_CHANGE` comment, and the README annotation paragraph spell out why pause keeps `destructiveHint: false`: it loses no data, changes no billing, and resume continues where it stopped with no new charge. Caveat: a search paused for more than 7 days is cancelled by the API and can no longer be resumed. `people-search-resume` says it works only on a paused search (409 otherwise).

- Accept OAuth state values up to 4096 characters so OpenAI Apps relay state survives sign-in. Report missing and oversized state values separately.

- Add the public OpenAI Apps domain verification route at `/.well-known/openai-apps-challenge` with the public token set in source. The `OPENAI_APPS_CHALLENGE_TOKEN` environment variable can override it; unset, empty, whitespace-only or placeholder values fall back to the source token.

## 0.3.3

- `unverified_criteria` reads each check's `is_disqualifier`, which the API returns since 2026-10-20, and falls back to the keyword rule for checks scored before it, like the API's CSV `unverified_criteria` column.

## 0.3.2

People Search summaries show the result fields the API returns since 2026-10-20.

- Task summaries (`people-search`, `people-search-status`, `people-search-control`, `people-search-tasks`) carry `completion_reason` once the search has ended, `coverage_limited: true` when a budget stopped it before `count`, and `warnings`. A `partial_enrichment` warning keeps `code`, `platform`, `attempted`, `failed`, and `by_reason`, without the long message; a warning code this server does not know keeps its `message`.
- The `next` hint of a completed search says when a budget stopped it early, when its searches found nobody (`no_candidates`), and when nobody fit (`zero_qualified`).
- Each person carries `fully_verified` and `unverified_criteria`: up to five criteria their own profile or posts do not confirm, labelled `(unknown)`, `(not met)`, or `(applies)` for a disqualifier that applies. It follows the rule of the API's CSV `unverified_criteria` column. A person whose profile could not be read after search carries `enrichment: "failed"` and `enrichment_error`.
- The `people-search-status` and `people-search-tasks` descriptions mention these fields.

## 0.3.1

- `x-search` filters `min_retweets`, `min_replies`, and `min_likes` are integers in the tool input schema. Each property has its own JSON Schema `type`.
- `extract` and `web-crawl` descriptions link to the Desearch API docs. Prefer `extract` for new integrations. `web-crawl` stays on the legacy `/web/crawl` route.

## 0.3.0

People Search `metadata` labels. Release this version only after the Desearch API release that brings `metadata` to `api.desearch.ai`. Until then the production API rejects a search that sends `metadata` (HTTP 422, extra fields are forbidden) and ignores `metadata.<key>` list filters, so a filtered `people-search-tasks` call would return every task.

- `people-search` takes an optional `metadata` object: your own string labels for the search, for example `{"campaign": "q4-outbound"}`. Up to 10 keys; keys are 1-40 characters of `a-z`, `0-9`, `_`, `.`, `-`; values are strings of up to 200 characters. A bad label is rejected before the billed call. An empty object is not sent.
- `people-search-tasks` takes an optional `metadata` filter of up to 3 pairs. Each pair is sent as `metadata.<key>=<value>`, and a task must match all of them exactly.
- `people-search`, `people-search-status`, `people-search-control` and `people-search-tasks` return the task's `metadata` when it has any.
- The key rule and key counts are checked by the tool, not advertised as `propertyNames`/`maxProperties` in the input schema, so clients that do not accept those keywords still load the tools. The argument descriptions state the limits.

## 0.2.4

`people-search` is marked destructive because it spends the user's Desearch balance.

`readOnlyHint` stays false and `openWorldHint` stays true. `destructiveHint` is now true. The tool description states that it starts a paid job billed to the user's Desearch balance. `people-search-control` stays `destructiveHint: true`. Lookup tools, including `search` and `fetch`, stay read-only.

## 0.2.3

The sign-in form works in a browser.

The page used `no-referrer`, so a browser posted `Origin: null` and no `Referer`. The server treated that as a cross-site submit even when `Sec-Fetch-Site` was `same-origin`. The form also omitted `response_type`, so the post redirected with `unsupported_response_type`. `Content-Security-Policy: form-action 'self'` can block the redirect to the client callback.

The form now includes hidden `response_type=code` plus `client_id`, `redirect_uri`, `state`, `code_challenge`, `code_challenge_method`, `scope`, and `resource`. The referrer policy is `same-origin`. A post with `Sec-Fetch-Site: same-origin` is accepted when `Origin` is missing or `null`. `cross-site` and `same-site` posts, and foreign origins, are still rejected. A post with no origin signal is still rejected. The page `form-action` allows the validated callback origin.

## 0.2.2

OAuth discovery and sign-in answer on the rewritten `/api/*` paths as well as the public paths.

Vercel rewrites `/.well-known/oauth-protected-resource`, `/.well-known/oauth-protected-resource/mcp`, `/.well-known/oauth-authorization-server`, `/.well-known/openid-configuration`, `/register`, `/authorize`, and `/token` to `/api/oauth-protected-resource`, `/api/oauth-protected-resource-mcp`, `/api/oauth-authorization-server`, `/api/openid-configuration`, `/api/oauth-register`, `/api/oauth-authorize`, and `/api/oauth-token`. A Node framework project serves `index.ts` and does not run the `api/*.js` wrappers, so those rewritten paths were 404. The handler now treats each rewritten path as the matching public route. Issuer, resource, and metadata URLs stay on the public paths.

## 0.2.1

Remote MCP OAuth 2.1 and per-IP rate limits, on top of the 0.2.0 People Search tools. `search` and `fetch` are included for clients that look up a page by query and then read it.

- Protected resource metadata, authorization server metadata, dynamic client registration, authorization code with PKCE S256, and rotating refresh tokens. Refresh rotation is atomic. Replaying an authorization code revokes tokens already issued from that code.
- The sign-in page asks for a Desearch API key and checks it before issuing a code. Only HTTP 422 counts as a valid key. Access tokens are opaque. The key is encrypted at rest and is not placed in the token.
- A raw Desearch API key in `Authorization` or `x-api-key` still works. `tools/list` without a key still returns tools. `tools/call` without a key returns HTTP 401 with `WWW-Authenticate`, and the body is a tool error with `_meta["mcp/www_authenticate"]`.
- Production (`NODE_ENV=production` or `VERCEL`) requires `OAUTH_ISSUER` and `OAUTH_STORE=redis`. The issuer is not taken from forwarded host headers. Access tokens must match this server's resource. A bad or expired token challenge includes `error="invalid_token"`. `OAUTH_REQUIRE_AUTH_ON_INITIALIZE=true` makes keyless `initialize` return 401. The sign-in form rejects a cross-site `Origin` or `Referer`, and rejects a POST that sends none of those or `Sec-Fetch-Site`.
- `POST /register` allows 10 requests an hour per IP. The sign-in key check allows 20 requests every 10 minutes per IP. A request past the limit returns 429 with `Retry-After`.
- `search` takes `query` and returns titles and links. `fetch` takes a URL and returns the page text.
- Tool annotations are not all read-only. Lookup tools, including `search` and `fetch`, keep `readOnlyHint: true`, `destructiveHint: false`, and `openWorldHint: true`. `people-search` starts a billed job, so `readOnlyHint` is false and `destructiveHint` is false. `people-search-control` can cancel a search, so `readOnlyHint` is false and `destructiveHint` is true. `openWorldHint` is true on every tool.

## 0.2.0

People Search tools. Release this version only after People Search is live on `api.desearch.ai`; until then the new tools return the API's HTTP error.

People Search finds X profiles, YouTube creators, LinkedIn members, or TikTok creators who match a plain-language description. desearch-js 1.5 has no People Search methods, so `people.ts` calls the `/desearch/people/*` routes directly with the same key header.

| Tool | Route | Billed |
| --- | --- | --- |
| `people-search` | `POST /desearch/people/search/{x,youtube,linkedin,tiktok}` | Yes. Reserves `count` people at the platform's per-person price and settles to the people delivered (minimum per search; nothing when it finds no one). |
| `people-search-status` | `GET /desearch/people/tasks/{id}` and `GET /desearch/people/tasks/{id}/results` | No |
| `people-search-control` | `POST /desearch/people/tasks/{id}/pause`, `/resume`, `/cancel` | No |
| `people-search-tasks` | `GET /desearch/people/tasks` | No |
| `people-profiles` | `GET /desearch/people/profiles` | No |

- `people-search` takes each platform's filters as top-level arguments and rejects a filter that does not apply to the chosen platform before the billed call. `idempotency_key` is sent as `Idempotency-Key`, so a retry returns the first task instead of starting a second search.
- `people-search-status` returns compact people (name, handle, url, platform, audience, location, score, why they matched, contacts, links) and a `next_cursor` that returns only people found since the previous call.
- Every people tool returns a `next` line that says what to call next.
- People tools reject unknown arguments, so a misspelled or nested filter is not dropped from a billed search.
- The `/export` CSV and JSON Lines routes are not tools.

### Tool annotations

The 15 existing tools keep `readOnlyHint: true`, `destructiveHint: false`, `openWorldHint: true`. So do `people-search-status`, `people-search-tasks`, and `people-profiles`.

- `people-search`: `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`. It creates a billed task.
- `people-search-control`: `readOnlyHint: false`, `destructiveHint: true` (cancel cannot be undone), `idempotentHint: true`.

## 0.1.4

`ai-search` tools enum drops `youtube`. Allowed ids are `web`, `twitter`, `arxiv`, `wikipedia`, `hackernews`, and `reddit`.

## 0.1.3

Tool copy no longer states unsourced speed or latency.

- `ai-search` description is `AI search and analysis on web using Desearch AI`.
- `x-search` description is `Search X (Twitter) using Desearch AI. Optional filters narrow by user, date, language, verification, media, and engagement. Sort stays Top.`
- `ai-search` `model` is `Model to use for the search: NOVA (default) or ORBIT.`

Removed from those strings: `Real-time`, `real-time`, and `Nova is 10s model, Orbit is 30s model`. The Vercel section of the README no longer says Orbit searches run about 30 seconds. The 60-second figure there is the `vercel.json` function duration.

## 0.1.2

Migration from the published npm package `desearch-mcp-server@0.0.1`.

### npm 0.0.1 versus this release

`0.0.1` exposed two tools and called desearch-js methods that 1.5.0 does not have (`AISearch`, `twitterSearch`). Those calls throw. `0.1.2` depends on desearch-js 1.5.0 and calls `aiSearch` and `xSearch`.

`0.0.1` did not include `web-links-search` or the other tools below. npm users are not losing a source list they already had.

### Tools

| Tool | In 0.0.1 |
| --- | --- |
| `ai-search` | Present, under the broken `AISearch` call. Arguments now include date range, `result_type`, and domain filters. `tools` uses short ids (`web`, `twitter`, and the other sources this tool already exposed). Older labels such as `"Web Search"` are accepted and rewritten to the short id before the API call. Default is `["web", "twitter"]`. |
| `x-search` | Present, under the broken `twitterSearch` call. Optional filters were added later (`user`, dates, language, verification, media, engagement). Sort stays Top. |
| `web-search` | New. |
| `web-links-search` | New. `tools` accepts only `web` and defaults to `["web"]`. |
| `x-links-search` | New. |
| `x-posts-by-urls`, `x-post-by-id`, `x-posts-by-user`, `x-post-retweeters`, `x-user-posts`, `x-user-replies`, `x-post-replies` | New. |
| `extract`, `web-crawl` | New. Prefer `extract`. |
| `x-trends` | New. |

The same process can serve MCP Streamable HTTP (`--http` or `MCP_TRANSPORT=http`). Stdio is unchanged: it reads `DESEARCH_API_KEY`.

### `web-links-search` sources

Hosted `https://mcp.desearch.ai/mcp` already lists `web-links-search`. After this release, that tool's schema accepts only `web`. `"Web Search"` is rewritten to `web`. Callers that send `hackernews`, `reddit`, `wikipedia`, `youtube`, or `arxiv` fail input validation. The live `POST /desearch/ai/search/links/web` route rejects those ids with HTTP 422 (`supported tools are Web Search`). npm `0.0.1` never shipped this tool, so this is a break for hosted MCP clients, not for existing npm installs.

### Link payloads

When `web-links-search` or `ai-search` gets a body with no links (billing fields only, or an empty link list), the tool text includes `message: "no links in response"` and the billing fields. A non-empty link list is returned as the API sent it. The API still sometimes omits links; that fix is in desearch-public-api.

### Docker

The image command is `node build/index.js` (stdio). Streamable HTTP is `node build/index.js --http` or `MCP_TRANSPORT=http`.

### Runtime

Node.js `>=20.18.1`. Node 22 is supported. Node 18 is not. `desearch-js` loads `undici` at runtime with a range of `>=5`, which a lockfile-free install resolves to undici 8 (Node `>=22.19`, and it crashes on Node 20). This package depends on `undici@^7.29.1` so a clean install stays on undici 7.

### Tool annotations

In 0.1.2, `tools/list` set MCP tool annotations on every tool in that release:

- `readOnlyHint: true` — the tool reads Desearch, the web, or X and does not write caller state
- `destructiveHint: false` — it does not perform a destructive update
- `openWorldHint: true` — results come from live external sources

These are hints. A call still bills the Desearch API key. Repeating a call is not free.
