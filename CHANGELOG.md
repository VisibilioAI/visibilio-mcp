# Changelog

## 0.2.10 — 2026-12-15

### Added

- **Hub live-article tools.** `update_hub_publication`, `unpublish_from_hub` and `sync_hub` change, remove and resynchronize an article that is live on a content hub. `preview_hub_publication` shows what a publication would do, without publishing.
- **`get_generation_job_status` and `get_revision_status`** follow a background job. `generate_cover_image`, `repurpose_content_item`, `scan_source` and `translate_content_item` now start a job and return its id at once. `translate_content_item` falls back to a direct translation when jobs are not available.
- **`start_workflow` takes an optional `language`.** When it is omitted, the product's default language is used.
- `get_content_item` shows the summary bullets, the FAQ, the sources and the author. `update_content_item` edits the summary bullets, the FAQ, the call to action and the cover metadata.
- `list_sources` shows the scan health of each source. `list_content_hubs` shows the hub type and the product, and `list_products` shows the product type.
- An edit or a restore that leaves a live hub page out of date now says so.

### Changed

- **`generate_from_signal` limits `additional_context` to 2000 characters**, the limit that the API already applies. The field description states the limit, and a longer value is refused before any request is sent.
- **Tool arguments are checked before a request is sent:** number bounds, enum values and date and date-time formats. A tool that takes no argument refuses unknown arguments.
- **A failed tool call returns `isError: true`**, with the same text as before.
- `get_workflow_status` returns a status at once instead of waiting. When a run waits for confirmation, it points to `confirm_workflow`.
- `generate_from_signal` tells the agent to pass `signal_id` to `create_content_item`, and saving the content marks the signal as used.
- The default request timeout is 15 minutes. A cancelled tool call cancels its request, and long operations report progress. Only idempotent requests are retried, so a `POST` is never sent twice after a 429 or 5xx answer.
- Long reads stay within a 25,000-character answer.
- Tool descriptions and annotations (read-only, destructive, idempotent, open world) match what each tool does.
- The session context is kept separately for each credential. On the legacy SSE transport, a message must use the same credential as its session.
- The OAuth discovery documents and the `/mcp` preflight answer with CORS headers.

### Fixed

- `add_signal_to_plan` reads the planned topic id in both spellings and reports whether the topic was placed, already existed or has no date.
- `get_planned_topic_brief` accepts UUID topic ids.
- `list_planned_topics` shows the calendar date of the plan, and `list_content_plans` shows the period of every plan and filters by the `expired` status.
- A list that is empty because of a filter is reported differently from an account with no items.
- `list_signals` and `get_signal` tell an unscored signal from a signal that scored 0.
- `search_knowledge` reads the relevance score and keeps the product scope.
- `search` and `fetch` return the published URL and keep tables and links in the text.
- `get_published_feed` includes the whole "to" day.
- `list_content_item_versions` shows the full edit note.
- Recommendation topics show their title instead of `[object Object]`.
- `request_content_changes` accepts only a known reason.
- Answer texts report the real changed fields, the cancel reason and any publication drift.
- An organization-scoped 403 from OAuth shows a clear message.

## 0.2.9 — 2026-10-20

### Fixed

- **A brief now belongs to the active product.** `create_brief` sent no product, so the gateway stored the brief without one. `generate_from_brief` then ran without the product's knowledge, brand voice and audiences, and long articles failed. `create_brief` now sends the active product, or the `product_id` that you pass, with the same rule as `start_workflow`.

### Added

- **Live journeys.** `npm run test:live` runs the built server against a deployed gateway and checks real results. The first journey checks that a new brief belongs to the active product. See `tests/live/README.md`.

## 0.2.8 — 2026-10-14

### Changed

- **Saving a generated piece no longer makes the model copy it.** `create_content_item(type, source_execution_id)` now takes the title, text, format, platform, excerpt, subtitle, SEO meta, FAQ and summary from the run; anything the model passes still wins. When a run produced several pieces, the title or platform picks one, and with neither the tool lists the pieces instead of guessing. Measured on prod item 4387: 31 seconds passed between the model seeing the finished run and the item being saved: time spent reading a 32 KB result and re-typing about 5,000 characters of HTML as tool arguments.
- **`get_workflow_status` waits for a running execution**, up to 40 seconds per call, and answers as soon as it finishes. Models used to poll about once a minute, so a finished article sat unnoticed for up to that long. 40 seconds stays inside the 60-second request timeout MCP clients commonly use.
- **A finished run is shown as its pieces**: title, platform, word count, FAQ, summary and source counts, and the text. The research payload (search queries, validation, the 58 source URLs of a typical article) is no longer dumped into the conversation; for item 4387 that was about 27 of the 32 KB.

## 0.2.7 — 2026-10-14

### Fixed

- **A server restart no longer drops you into your home organization.** 0.2.5 remembered the last organization and product per user, but only in the server's memory, so every deploy or instance replacement forgot them and new sessions started in the home organization again; `get_workflow_status` then answered 404 for executions of the organization you had been working in. The gateway now keeps them (`GET` / `PUT /api/v2/mcp/context`): `set_active_organization` and `set_active_product` save the choice before they answer, and a session on a fresh server starts where the user left off, membership permitting. If the gateway cannot store the choice, the server behaves as before.

## 0.2.6 — 2026-10-14

### Fixed

- **Articles saved from a generation keep their FAQ, summary bullets and sources.** `create_content_item(source_execution_id)` sent only the fields the model passed, and it has no field for the answer-engine assets, so every article saved through MCP arrived without them although the run had generated them (prod item 4387: 5 FAQs, 5 bullets and 58 sources generated, none stored). The tool now reads the run and sends the saved piece's `aeo_assets`: the only piece, or the one whose title matches when the run produced several.

## 0.2.5 — 2026-10-14

### Fixed

- **An OAuth token refresh no longer ends the session.** Access tokens live one hour. When claude.ai renewed one, the server refused the renewed token on the existing session (it was bound to the token hash), the client re-ran the whole OAuth flow and opened a new session in the home organization: this is what "the session switched back to Verto Digital by itself" was. A renewed token of the same user now keeps the session and is used for the gateway from then on; another user's token is still refused.
- The last organization and product are remembered **per user**, not per token, so even a brand-new session after re-authentication resumes where the user left off.

## 0.2.4 — 2026-10-14

### Fixed

- **The active organization and product no longer vanish mid-conversation.** Every re-initialized session (server restart, scale-out, a client that opens a new session per turn) used to start in the credential's home organization, so tools suddenly answered 404 for the product the user had chosen. The server now remembers the last active organization and product per credential and restores them, membership permitting.
- **A run that produced nothing is reported as such.** `get_workflow_status` used to dump `{"steps": {}}` for a completed execution with no steps; it now says the request could not be planned and how to rephrase it.

## 0.2.3 — 2026-10-14

### Fixed

- **Codex could not sign in:** `codex mcp login` failed with "OAuth authorization endpoint origin does not match the authorization server origin without issuer-bound callbacks", because the metadata advertised the consent screen on the app's origin. `authorization_endpoint` is now `https://mcp.visibilio.ai/oauth/authorize` on the issuer's origin, which redirects to the consent screen in the app with the query string intact.

## 0.2.2 — 2026-10-13

### Added

- **`search` and `fetch`**, the two tools ChatGPT connectors and deep research require. `search(query)` looks through the content items of every product in the active organization and returns `{results: [{id, title, url}]}`; `fetch(id)` returns one item as `{id, title, text, url, metadata}` with the body as plain text. Both answer with `structuredContent` plus the same JSON as text. Ids look like `content-item:123`; urls point at the item in the Visibilio app.

## 0.2.1 — 2026-10-13

### Fixed

- **`set_active_organization` changed nothing but the label.** Every gateway call ran in the organization the credential was created in, so `list_products` and every other tool showed the same products whichever organization was active. The server now sends `X-Organization-Id` with every request. Requires the gateway hotfix `jwtAuth honours X-Organization-Id for vsk_/vat_ credentials`; the gateway verifies membership and answers 403 for any other organization.

## 0.2.0 — 2026-10-13

Rebirth: the server now mirrors today's Visibilio and actually connects.

### Fixed

- **Every session failed at startup.** Identity was resolved through the backend `/api/v2/auth/resolve-key`, which has returned 500 (`column organizations.subscription_tier does not exist`) for every key. Identity now comes from the gateway `GET /api/v2/auth/me` with the caller's own credential.
- **claude.ai could not connect.** The hosted server only spoke legacy SSE; claude.ai probes with a Streamable HTTP `POST`, got 404 and never started OAuth. `POST|GET|DELETE /mcp` (and `/sse`) now implement Streamable HTTP with proper `401` + `WWW-Authenticate` challenges; legacy SSE stays available.
- **Gateway-backed tools answered 401.** Requires gateway hotfix `jwtAuth accepts vsk_/vat_ bearer credentials`; the server no longer sends `X-API-Key` or tenant headers.

### Changed

- The gateway is the only upstream. `VISIBILIO_BACKEND_URL`, `VISIBILIO_INTERNAL_API_KEY`, `VISIBILIO_OAUTH_CLIENT_ID/SECRET` are gone; `VISIBILIO_GATEWAY_URL` defaults to the production gateway.
- The tool surface is rewritten against the current platform (products instead of projects, content items, briefs, content plans, audiences, knowledge, brand voice, publishing, signals, review, measurement, AI visibility): 89 tools with typed input schemas and read/write annotations, 10 resources. The 2026-05 bytecode-derived spec and its 20 `NotImplementedError` stubs are removed.
- Sessions are bound to the credential hash; `set_active_organization` validates membership; every product-scoped tool accepts a `product_id` override.
- `@modelcontextprotocol/sdk` 1.32.

### Removed

- Backend-direct writer tools (`write_linkedin_post` …): use `start_workflow` / `generate_from_brief` / `generate_from_signal`, then `create_content_item(source_execution_id)`.
- `spec/mcp-tools.json`.

## 0.1.1 — 2026-05-05

License correction. The npm metadata for `0.1.0` shipped as `UNLICENSED` because the artifact was built minutes before the proprietary → MIT switch. No code changes between `0.1.0` and `0.1.1` — bump exists only so the published tarball carries the correct `MIT` license string.

## 0.1.0 — 2026-05-04

Initial public release on npm.

### What's in this release

- **Stdio transport** (`visibilio-mcp` binary) for Claude Desktop, Cursor, and any MCP client that spawns subprocesses.
- **HTTP/SSE transport** (`dist/http.js`) for hosted-LLM clients — disabled by default; runs when started with `node dist/http.js` and `PORT=8787`.
- **43 tools** across 11 categories: content writers (LinkedIn, blog, X, Facebook, newsletter, press, email, Instagram, YouTube, TikTok, web, ad), content plans, workflows, knowledge, strategy, audience, intelligence, organization, onboarding, image generation, daily briefing.
- **9 resources**: current organization + project context, plus 7 knowledge domains (`company_profile`, `market_intelligence`, `audience_data`, `content_strategy`, `historical_outputs`, `scoring_profile`, `hub_config`).
- **Authentication**: `vsk_*` API keys resolved through the Visibilio backend `/api/v2/auth/resolve-key` endpoint. Per-session caching, RLS isolation across organizations.
- **Resilience**: 429 / 502 / 503 / 504 retried with exponential backoff up to 3 attempts; `Retry-After` honored.

### Phase 1 (recovery) and Phase 2 (E2E coverage) status

The 8 most-used tools and 4 resources are wired through to live backend endpoints. The remaining 35 tools and 5 resources expose the correct schema but throw `NotImplementedError` when called — they will be wired in subsequent point releases without any contract change.

Implemented today:

- Tools: `list_projects`, `get_project`, `set_active_project`, `list_audiences`, `get_knowledge`, `list_content_plans`, `create_content_plan`, `get_briefing`
- Resources: `current_organization`, `current_project`, `company_profile`, `scoring_profile`

### Compatibility

- Node `>=18.0.0`
- MCP SDK `^1.0.0`
- Backend Phase 3.1+ (scopes, expiration, rate limit) — required for production keys; older backends still accept the requests but skip those guarantees.
