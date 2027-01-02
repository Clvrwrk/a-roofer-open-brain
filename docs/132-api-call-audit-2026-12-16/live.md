# Live call-path check (prod Supabase rnhmvcpsvtqjlffpsayu, read-only, 2026-12-16 ~23:45 UTC)

## Healthy today (last run succeeded)
- AccuLynx sync: 672 completed runs in 3 days; office webhooks + financial crons green.
- ABC Supply API: 15 completed runs in 14 days, last 2026-12-16 23:39 UTC, no errors.
- QuickBooks mirror (read-only): 14 ok runs, last 2026-12-16 02:00 UTC.
- CenterPoint: 14 ok runs, last 2026-12-16 01:45 UTC.
- CompanyCam: nightly photos/projects ran 2026-12-16 08:15 UTC (19 API calls); copy job ran 23:38.
- Watchdog pings green: Slack, Linear, GitHub, WorkOS, AgentMail, Coolify, site /healthz.

## Problems seen
1. AccuLynx: 78 of 752 runs (3 days) end partial_success. Cause: job worksheet call returns HTTP 204
   210 times; code logs it in acculynx_job_walk_errors ("Worksheet request returned HTTP 204;
   existing worksheet preserved") and counts it as an error. Plus 2 transport_error (HTTP 520, Cloudflare) and
   3 invalid_financial_observation on 2026-12-14.
2. HailRecon (IHM webhook): webhooks arriving (58 in 7 days, last 2026-12-16 01:30 UTC) but 2 verified,
   unprocessed rows in ihm_webhook_raw since 2026-10-28 keep the light red (73,790 consecutive probe failures).
   Not an API-call defect; stuck rows.
3. feed.vendor_invoices (SRS/QXO manual CSV): last row 2026-11-10, past its 14-day window. Human load overdue, not an API.
4. Host jobs on PE-US-AGENTS failing: openbrain-sync-health-relay (exit 1 every minute since ~2026-12-07,
   14,037 in a row; it POSTs to cc.proexteriorsus.net/api/system/sync-health), openbrain-site-sweep (exit 1),
   monitor:alert-delivery backlog 941. Host journal NOT read (SSH read was not permitted) — cause unknown.
5. Retired, correctly marked in integration_retired_components: JobTread + jt-sentinel (Chris 2026-10-23),
   Maya gate/QA (Chris 2026-10-23). Their code still sits in the repo (jobtread bridge, maya-*.mjs, Orgo scripts) = dead code.
6. CONFIRMED LIVE: acculynx_invoices = 2,084 rows, acculynx_invoice_lines = 0 rows. Matches the doc finding that
   job-walk.ts:699 reads lineItems/items while getinvoicebyid nests lines under sections[].items.
