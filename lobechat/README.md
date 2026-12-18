# Desearch plugin for LobeChat

A LobeChat plugin manifest for the Desearch API. It gives LobeChat six tools:

| Tool | Endpoint |
| --- | --- |
| `webSearch` | `GET /web` |
| `extractPage` | `GET /web/extract` |
| `companySearch` | `POST /desearch/companies/search` |
| `getCompanySearchResults` | `GET /desearch/companies/tasks/{task_id}/results` |
| `peopleSearch` | `POST /desearch/people/search/linkedin` |
| `getPeopleSearchResults` | `GET /desearch/people/tasks/{task_id}/results` |

`openapi.json` is a subset of https://api.desearch.ai/openapi.json with only these operations. The server itself is unchanged.

## Install

1. In LobeChat open Plugins, then Custom plugin, and paste the manifest URL:
   `https://raw.githubusercontent.com/Desearch-ai/mcp-desearch/main/lobechat/manifest.json`
2. In the plugin settings enter your Desearch API key (create one at https://console.desearch.ai/api-keys?utm_source=lobechat&utm_medium=referral). LobeChat sends it in the `Authorization` header. The key is never stored in these files.

Company Search and People Search run in the background: the first call returns a `task_id`, and the results tool reads the companies or profiles found so far.
