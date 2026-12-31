-- 361: ABC freshness counts a clean sync, not only a new invoice (2026-12-25)
--
-- Why
--   coo.v_coo_data_freshness (348) dated the abc_invoices feed by max(abc_invoices.created_at), so a
--   stretch with no new ABC invoices (Dec 24-25 2026: the nightly sync completed with no errors and
--   read 16-20 invoices in its 10-day window, but none were new) failed the 6 AM gate (350) as stale.
--   A quiet supplier is not a broken feed.
--
-- What
--   last_refresh for abc_invoices = the newer of the newest invoice and the start of the newest
--   abc_api_sync_runs row that completed with no errors and read at least one invoice-history row.
--   A real failure still goes stale after 48 business hours: no run, a failed run, a run with
--   errors, or a run that reads nothing (for example, a silently rejected login).
--   (A gap of more than 10 days with no ABC invoices at all would also go stale; that deserves a look.)
--
-- Re-runnable: rewrites only the abc_invoices arm of the live view text; does nothing if already applied.
-- Rollback: re-apply schemas/cleverwork-roofer/348-coo-data-freshness-windows.sql.

DO $$
DECLARE
  v_def text := pg_get_viewdef('coo.v_coo_data_freshness'::regclass);
  v_old text := 'max(abc_invoices.created_at) AS last_refresh';
  v_new text := 'GREATEST(max(abc_invoices.created_at), ( SELECT max(r.started_at) FROM public.abc_api_sync_runs r'
             || ' WHERE r.status = ''completed'' AND COALESCE(jsonb_array_length(r.errors), 0) = 0'
             || ' AND COALESCE((r.totals -> ''invoices'' ->> ''historyRowsFetched'')::integer, 0) > 0)) AS last_refresh';
BEGIN
  IF position('abc_api_sync_runs' IN v_def) > 0 THEN RETURN; END IF;
  IF position(v_old IN v_def) = 0 THEN RAISE EXCEPTION 'abc_invoices arm not found in coo.v_coo_data_freshness'; END IF;
  v_def := replace(v_def, v_old, v_new);
  v_def := replace(v_def, '''public.abc_invoices.created_at''::text AS origin',
                          '''public.abc_invoices.created_at or last clean abc_api_sync_runs''::text AS origin');
  v_def := replace(v_def, '''ABC vendor invoices (business days)''::text AS note',
                          '''ABC vendor invoices: newest invoice or last clean sync (business days)''::text AS note');
  EXECUTE 'CREATE OR REPLACE VIEW coo.v_coo_data_freshness AS ' || v_def;
END $$;
