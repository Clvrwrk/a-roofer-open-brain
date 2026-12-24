# 132 — External API call audit (2026-12-16)

A read-only audit of every external API this repo calls: about 30 services across the app, Supabase functions, bridges and scripts. Each call was checked two ways:

1. **Against the vendor's current official docs**: method, path, version, parameters, auth form, response fields read, and deprecation notices. This was done by five parallel research agents; the per-vendor tables are in this folder.
2. **Against the live call path**: sync run tables and `integration_sync_health` in prod Supabase (`rnhmvcpsvtqjlffpsayu`), read-only. See [live.md](live.md).

No vendor API was called, no secret was read, and no code was changed.

| File | Covers | OK | WRONG | DEPRECATED | UNVERIFIABLE |
|---|---|---|---|---|---|
| [acculynx.md](acculynx.md) | AccuLynx v2 (sync function, bridge, seeds) | 20 | 8 | 0 | 2 |
| [abc-companycam-unstructured.md](abc-companycam-unstructured.md) | ABC Supply, CompanyCam, Unstructured | 45 | 3 | 5 | 8 |
| [qbo-jobtread-centerpoint-crm.md](qbo-jobtread-centerpoint-crm.md) | QuickBooks, CenterPoint, GoHighLevel, ZoomInfo, Apify (JobTread marked retired) | 26 | 12 | 2 | 9 |
| [platform.md](platform.md) | Slack, Linear, GitHub, Supabase Mgmt, WorkOS, Sentry, Better Stack, AgentMail (Maya/Orgo marked retired) | 59 | 1 | 3 | 5 |
| [google-data-ai.md](google-data-ai.md) | Google Maps/Routes/GSC, Census, NWS, DataForSEO, fal, OpenRouter, xAI, Deepgram | 26 | 6 | 3 | 1 |

## What is live and working

AccuLynx, ABC Supply, QuickBooks (read-only mirror), CenterPoint and CompanyCam all completed runs on 2026-12-16. The watchdog shows Slack, Linear, GitHub, WorkOS and AgentMail green. No code calls a removed endpoint on a live path. QuickBooks has no write path anywhere in the repo (hard rule 13 holds).

## Fix list, in order of impact

**P1: live data is wrong or incomplete now**

1. **AccuLynx invoice lines are never stored.** Live: `acculynx_invoices` = 2,084, `acculynx_invoice_lines` = **0**. `resources/job-walk.ts:699` reads `lineItems`/`items`, but `getinvoicebyid` nests lines under `sections[].items`. `lib/mappers.ts:233-234` also reads `sectionId`/`sectionType`, which don't exist on items. The test fixture uses the same invented shape.
2. **QuickBooks mirror drops inactive records.** Live: 3,537 customers, 1,679 vendors and 217 accounts are mirrored, and none is inactive. `quickbooks/mirror-backfill.mjs:93-130` queries without `where Active in (true,false)`, so QBO returns only active rows. Old invoices that point to a deactivated customer or vendor lose their join.
3. **About 10% of AccuLynx runs end `partial_success`.** The worksheet call `GET /financials/{id}/worksheet` returned HTTP 204 210 times in 3 days, and `job-walk.ts:533-537` counts each one as an error. The docs don't list 204; under HTTP rules it means "succeeded, no body" (no worksheet yet). Treat it as empty, as `index.ts:251` already does for sales-owner. Separately, the fallback at `mappers.ts:86-87` puts the worksheet id where the path needs the financials id.
4. ~~**AccuLynx estimates paging.**~~ **Not a defect (checked live).** The docs call `pageStartIndex` a record index, but on `/estimates` it is a page number: this was confirmed by direct probes on 2026-07-01 (`docs/knowledge-base/acculynx/api/read-capability.md`). The stored estimate count equals the API's own `count` in all 8 accounts, including the multi-page ones (226 and 135). No change.

**Fixed on this branch (same day):** item 1 (`invoiceLineRows` flattens `sections[].items`, carrying the section id and type); item 2 (`entityQuery` adds `where Active in (true, false)` for Account, Customer, Vendor and Class); item 3 (a worksheet 204 is no longer a walk error; stored rows are kept as before). The worksheet "fallback path WRONG" finding is harmless in practice, since `worksheet.id` equals the financials `id` in 4,972 of 4,972 live bodies, but the path now prefers the documented financials id.

**P2: broken on a path that runs on demand**

5. **Agent profiles use retired Claude models.** `anthropic/claude-sonnet-4-20250514` appears 23 times (`agents/profiles/*.yaml`, `scripts/write-cron-jobs.py:57`); Anthropic retired it 2026-06-15. `anthropic/claude-sonnet-4-5` appears twice (`ops-conductor.yaml:83`, the `_schema.yaml:26` default); it was retired 2026-11-30. Move to `anthropic/claude-sonnet-5.5`, after checking the exact OpenRouter slug. Which model the deployed agents actually use (`AGENT_MODEL_ID`) is not in the repo, so this is not verified live.
6. **ABC token request in the agent scripts.** `scripts/validate-agent.py:243-268` and `scripts/deploy-agent.py:544-556` send the client id and secret in the form body; ABC requires `Authorization: Basic`. The `.mjs` bridges already do this correctly. `deploy-agent.py` also reads `totalCount`, but the field is `pagination.totalItems`.
7. **QBO refresh token can be lost.** `scripts/build-chandler-wip-v1.py:231-233` and `read-only-client.mjs` `smokeReadOnly` (188-224) refresh the token but don't save the new one. Intuit invalidates the old one, so the next mirror run fails with `invalid_grant`.
8. **DataForSEO Lighthouse script can pass without measuring anything.** Path is missing `/json` (line 35); the category must be `best_practices` (line 45); task `status_code` 20000 is never checked.
9. **Search Console check** (`seo-gsc-url-inspect.mjs:100`): `includes("indexed")` also matches "Crawled - currently not indexed". Use `verdict === "PASS"`.
10. **Slack `admin.apps.approve` with a bot token** (`deploy-agent.py:441`) needs an Enterprise admin user token.

**P3: deprecated, still working**

11. Sentry: `GET /projects/{org}/{project}/issues/` (`self-heal/lib.mjs:164`) has been replaced by the org issues endpoint. `sourceMapsUploadOptions` (`astro.config.mjs:12`) is removed in v11. Before moving to v11, set the new `dataCollection` options explicitly.
12. WorkOS `POST /user_management/magic_auth/send` (`qa-agent-auth.mjs:121,196`) has been removed in SDK v8; use `POST /user_management/magic_auth`.
13. Unstructured legacy Partition Endpoint and `pdf_infer_table_structure` (`ingest-price-sheet-ocr.mjs`, `slack-attachment-processor.mjs`).
14. `google.maps.Marker` (`VendorTerritoryMap.astro`, `territories.js`) should move to `AdvancedMarkerElement`, which needs a Map ID.
15. xAI `max_tokens` should become `max_completion_tokens` (`slack-attachment-processor.mjs:170`).
16. Better Stack `uptime.betterstack.com/api/v2` is no longer in the docs (no shutdown date given).
17. QBO Reports API changed on 2026-09-01: confirm that AgedReceivableDetail and AgedPayableDetail are still supported.

**Dormant: StormWatch last ran 2026-06-25.** Fix these before reviving it. Apify success is 201, not 200 (`run_storm_alert_pipeline.py:177`). ZoomInfo enrich fields are nested and are `{value, source}` objects. GoHighLevel custom fields must be `field_value`, and `skip` is required on the associations call. ZoomInfo uses a static bearer token in place of client-credentials.

**Stale docs:** `acculynx/API.md` and `SOURCES.md`; `abc-supply/ABC_Endpoint.md`, which still says PDF retrieval is disabled; `companycam/API.md`, which lists 157 of the 203 operations.

## Live problems that are not API-call defects

- HailRecon light red: two verified webhooks in `ihm_webhook_raw` have been unprocessed since 2026-10-28, while new ones arrive normally.
- `feed.vendor_invoices` (SRS/QXO manual CSV): the last load was 2026-11-10, past its 14-day window.
- On PE-US-AGENTS, `openbrain-sync-health-relay` has exited 1 every minute since about 2026-12-07 (14,037 in a row), `openbrain-site-sweep` is failing, and the alert-delivery backlog is 941. The host journal was **not** read in this audit, so the cause is unknown.
- JobTread and Maya were retired on 2026-10-23, but their code remains (the jobtread bridge, `maya-*.mjs`, the Orgo scripts).

## Not verifiable

- CenterPoint API docs need a login.
- AccuLynx doesn't document the webhook signature header.
- ABC's own docs contradict each other on two scope and path names.
- The deployed agent model id is not in the repo.
