-- 362 — Quiet days no longer read as stale feeds (2026-12-26).
--
-- Two freshness checks dated a feed by its newest changed row, so a holiday with
-- nothing new looked like a broken sync even though the sync ran clean:
--
--   1. coo.v_coo_data_freshness, arm crm.efforts (48 h). crm.efforts is written by
--      crm_private.acculynx_sync_nightly() (pg_cron 20, 09:30 UTC), which logs every
--      run in crm_private.acculynx_import_runs. On Dec 25 and 26 it read all 7,827
--      AccuLynx jobs and found nothing to create or update, so max(updated_at) stayed
--      at Dec 24 and the 6 AM gate failed on Dec 26.
--   2. public.v_runtime_feed_freshness, arm abc_invoices (the Command Center feed
--      probe feed.abc_invoices). 361 fixed the gate's view for ABC but not this one,
--      so the probe went yellow on Dec 25 after 48 business hours with no new invoice.
--
-- Each arm now takes the newer of the newest row and the start of the last clean
-- sync run, the same rule 361 gave the ABC arm of the gate's view. A sync that
-- errors or reads zero source rows does not count, so a broken sync still goes stale.
--
-- Re-runnable: each block returns early once its arm already reads the run log.
-- Rollback: CREATE OR REPLACE each view from the previous definition (swap the
-- GREATEST(...) expression back to the bare max()).

DO $$
DECLARE
  v_def text := pg_get_viewdef('coo.v_coo_data_freshness'::regclass);
  v_old text := 'max(efforts.updated_at) AS max';
  v_new text := 'GREATEST(max(efforts.updated_at), ( SELECT max(r.started_at) FROM crm_private.acculynx_import_runs r'
             || ' WHERE r.mode = ''sync'' AND NOT (r.summary ? ''error'')'
             || ' AND COALESCE((r.summary ->> ''jobs_seen'')::integer, 0) > 0)) AS max';
BEGIN
  IF position('acculynx_import_runs' IN v_def) > 0 THEN RETURN; END IF;
  IF position(v_old IN v_def) = 0 THEN RAISE EXCEPTION 'crm.efforts arm not found in coo.v_coo_data_freshness'; END IF;
  v_def := replace(v_def, v_old, v_new);
  v_def := replace(v_def, '''crm.efforts.updated_at''::text AS text', '''crm.efforts.updated_at or last clean crm_private.acculynx_import_runs sync''::text AS text');
  EXECUTE 'CREATE OR REPLACE VIEW coo.v_coo_data_freshness AS ' || v_def;
END $$;

DO $$
DECLARE
  v_def text := pg_get_viewdef('public.v_runtime_feed_freshness'::regclass);
  v_old text := 'max(i.created_at) AS last_row_at';
  v_new text := 'GREATEST(max(i.created_at), ( SELECT max(r.started_at) FROM abc_api_sync_runs r'
             || ' WHERE r.status = ''completed'' AND COALESCE(jsonb_array_length(r.errors), 0) = 0'
             || ' AND COALESCE((r.totals -> ''invoices'' ->> ''historyRowsFetched'')::integer, 0) > 0)) AS last_row_at';
BEGIN
  IF position('abc_api_sync_runs' IN v_def) > 0 THEN RETURN; END IF;
  IF position(v_old IN v_def) = 0 THEN RAISE EXCEPTION 'abc_invoices arm not found in public.v_runtime_feed_freshness'; END IF;
  EXECUTE 'CREATE OR REPLACE VIEW public.v_runtime_feed_freshness AS ' || replace(v_def, v_old, v_new);
END $$;
