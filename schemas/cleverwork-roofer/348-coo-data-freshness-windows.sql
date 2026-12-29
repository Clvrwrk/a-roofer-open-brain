-- 348 — Freshness windows that match how each source actually produces rows
--
-- Additive and idempotent: CREATE OR REPLACE VIEW with the same columns, names and types.
-- coo.v_coo_data_freshness was created directly on production and was not in the repo;
-- this file records it, with these corrections (maintenance sweep, 2026-12-21):
--
--   abc_invoices          ABC invoices Monday to Friday. A flat 48 h window flagged every
--                         Monday morning as stale. Age now counts only Mon-Fri hours (CT).
--   vendor_invoices       SRS / QXO are manual weekly ingests. 14 days, matching the
--                         Command Center runtime registry (was 48 h).
--   credit_memo_receipts  Arrive when a vendor sends a credit memo. 30 days, matching the
--                         runtime registry (was 48 h).
--   dashboard_work_items  A work queue, not a feed: it changes when someone acts. Maya's
--                         email intake was retired on 2026-10-23
--                         (integration_retired_components), so it is marked historical.
--   lead_list, jt_mirror  Already described as historical / one-time snapshots; now flagged so.
--
-- Nothing reads is_stale for a historical row as an outage.

CREATE OR REPLACE VIEW coo.v_coo_data_freshness AS
WITH f AS (
  SELECT 'abc_invoices'::text AS source, 'public.abc_invoices.created_at'::text AS origin,
         max(abc_invoices.created_at) AS last_refresh, '48:00:00'::interval AS stale_after,
         'ABC vendor invoices (business days)'::text AS note, true AS business_days, false AS historical
    FROM public.abc_invoices
  UNION ALL SELECT 'vendor_invoices', 'public.vendor_invoices.created_at', max(created_at), '14 days', 'SRS / QXO manual weekly ingest', false, false FROM public.vendor_invoices
  UNION ALL SELECT 'credit_memo_receipts', 'public.credit_memo_receipts.created_at', max(created_at), '30 days', 'Arrive when a vendor issues a credit memo', false, false FROM public.credit_memo_receipts
  UNION ALL SELECT 'qbo_mirror', 'public.qbo_sync_runs.finished_at (succeeded)', max(finished_at), '48:00:00', 'QBO mirror sync runs', false, false FROM public.qbo_sync_runs WHERE status = 'ok'
  UNION ALL SELECT 'acculynx_watermark', 'public.acculynx_sync_watermark.last_successful_sync_at', max(last_successful_sync_at), '48:00:00', 'AccuLynx sync', false, false FROM public.acculynx_sync_watermark
  UNION ALL SELECT 'crm_pipeline', 'public.crm_pipeline.updated_at', max(updated_at), '48:00:00', NULL, false, false FROM public.crm_pipeline
  UNION ALL SELECT 'acculynx_jobs', 'public.acculynx_jobs.synced_at', max(synced_at), '48:00:00', NULL, false, false FROM public.acculynx_jobs
  UNION ALL SELECT 'crm.efforts', 'crm.efforts.updated_at', max(updated_at), '48:00:00', NULL, false, false FROM crm.efforts
  UNION ALL SELECT 'crm.job_activity', 'crm.job_activity.occurred_at', max(occurred_at), '7 days', 'CRM note activity', false, false FROM crm.job_activity
  UNION ALL SELECT 'scheduler.jobs', 'scheduler.jobs.updated_at', max(updated_at), '7 days', 'PM scheduler', false, false FROM scheduler.jobs
  UNION ALL SELECT 'wip_ar_master', 'public.wip_ar_master.computed_at', max(computed_at), '48:00:00', NULL, false, false FROM public.wip_ar_master
  UNION ALL SELECT 'qbo_invoices', 'public.qbo_invoices.fetched_at', max(fetched_at), '48:00:00', NULL, false, false FROM public.qbo_invoices
  UNION ALL SELECT 'qbo_payments', 'public.qbo_payments.fetched_at', max(fetched_at), '48:00:00', NULL, false, false FROM public.qbo_payments
  UNION ALL SELECT 'centerpoint_work_jobs', 'public.work_jobs.source_fetched_at', max(source_fetched_at), '48:00:00', NULL, false, false FROM public.work_jobs
  UNION ALL SELECT 'call_interactions', 'public.call_interactions.call_date', max(call_date), '48:00:00', 'HISTORICAL: call-center data ends Dec 23, 2025; no 2026 calls', false, true FROM public.call_interactions
  UNION ALL SELECT 'lead_list', 'public.lead_list.updated_at', max(updated_at), '48:00:00', 'Call-center lead list (historical)', false, true FROM public.lead_list
  UNION ALL SELECT 'dashboard_work_items', 'public.dashboard_work_items.updated_at', max(updated_at), '7 days', 'Accounting work queue; Maya email intake retired 2026-10-23', false, true FROM public.dashboard_work_items
  UNION ALL SELECT 'jt_mirror.jobs', 'jt_mirror.jobs.synced_at', max(synced_at), '7 days', 'One-time snapshot (Aug 2026); reconciliation only', false, true FROM jt_mirror.jobs
)
SELECT source,
       origin,
       last_refresh,
       CASE WHEN last_refresh IS NULL THEN NULL::numeric
            ELSE round(EXTRACT(epoch FROM now() - last_refresh) / 3600.0, 1) END AS age_hours,
       CASE WHEN last_refresh IS NULL THEN true
            WHEN business_days THEN (
              SELECT count(*) FROM generate_series(date_trunc('hour', last_refresh), now(), interval '1 hour') g
               WHERE extract(isodow FROM g AT TIME ZONE 'America/Chicago') < 6
            ) * interval '1 hour' > stale_after
            ELSE (now() - last_refresh) > stale_after END AS is_stale,
       historical AS is_historical,
       note
  FROM f;
