# Desearch for HubSpot

A HubSpot app that adds a **Desearch research** card to Company and Contact records. One click shows the top web pages and recent X (Twitter) posts about the record, found by Desearch with your own Desearch API key.

- Read-only. The app reads the record's name, domain (companies) or first name, last name and company (contacts). It never writes to your CRM.
- HubSpot scopes: `oauth`, `crm.objects.companies.read`, `crm.objects.contacts.read`. No other scopes.
- Searches run on your Desearch account and are billed to it at the normal [Desearch prices](https://desearch.ai/pricing): each click of **Run Desearch research** is one web search and one X search. Opening a record costs nothing.

## Install

1. Open the Desearch app's install link (from the HubSpot App Marketplace listing, or the link Desearch sent you).
2. Choose your HubSpot account and click **Connect app**. You must be a Super Admin or have App Marketplace access.
3. HubSpot sends you back to a Desearch page that says **Desearch is connected**.

## Paste your Desearch API key

1. Create a key in the [Desearch console](https://console.desearch.ai) if you don't have one.
2. In HubSpot open **Settings** → **Integrations** → **Connected apps** → **Desearch** → **Settings**.
3. Paste the key (it is masked as you type) and click **Save key**.

Desearch checks the key before saving it. The key is stored encrypted for your HubSpot account only and is never shown again. To replace it, paste a new key. To stop all searches, click **Remove key**.

## What the card shows

The card is not on the record page until it is added once per object:

1. Open any Company record, click **Customize record** (or **Customize tabs**), and choose the default view (or the view your team uses).
2. Add a tab (for example **Desearch**), click **Add card**, open **Card library** → **Apps**, select **Desearch research**, and **Save**.
3. Repeat for Contacts if you want the card there too.

Then open a Company or Contact record, open that tab and click **Run Desearch research**.

- **Web**: up to 5 web pages for the company name and domain, or the contact's name and company.
- **X**: up to 5 recent X posts for the company name or the contact's name.

If one source fails, the card shows the other. Messages you may see:

| Message | What to do |
| --- | --- |
| An admin needs to paste a Desearch API key | Save a key in the app settings. |
| Desearch rejected the saved API key | The key was deleted or rotated: save a new one. |
| The Desearch account has no balance left | Top up in the Desearch console. |
| Add a company name or domain / the contact's first or last name | The record has nothing to search for yet. |
| Install Desearch in this HubSpot account again | The app was uninstalled or its access was revoked. |

## Uninstall

In HubSpot open **Settings** → **Integrations** → **Connected apps** → **Desearch** → **Actions** → **Uninstall**. Desearch then deletes the HubSpot tokens and the saved Desearch API key for your account (at the latest on its next check, within a day).

## Support

support@desearch.ai

---

## For developers

- Backend: `hubspot/http.ts` in this repo, served by the mcp-desearch deployment under `/hubspot/`:
  `oauth/install`, `oauth/callback`, `settings` (GET), `settings/key` (POST, DELETE), `card` (POST), `webhooks` (POST), `sweep` (GET, `CRON_SECRET`).
- Calls from the card, the settings page and webhooks must carry a valid `X-HubSpot-Signature-v3` (client secret, 5-minute window); others get 401. The portal id is read from the signed URL.
- Env: `HUBSPOT_CLIENT_ID`, `HUBSPOT_CLIENT_SECRET` (from the HubSpot project's Auth tab; kept in the credential store, never in code), optional `HUBSPOT_APP_ID`, `CRON_SECRET`; plus the OAuth store settings (`OAUTH_ISSUER`, `OAUTH_STORE=redis`, `REDIS_URL`, `OAUTH_ENCRYPTION_KEY`). The redirect URL is `{OAUTH_ISSUER}/hubspot/oauth/callback` and must match `redirectUrls` in `src/app/app-hsmeta.json` exactly.
- The project here points at production, `https://mcp.desearch.ai/hubspot` (the two `BACKEND` constants, `redirectUrls` and `permittedUrls.fetch`). To test against a Preview, change all four to the Preview alias in a local copy and upload that build to a test app only.
- Upload: `hs project upload` from this folder, signed in to the Desearch developer account.
