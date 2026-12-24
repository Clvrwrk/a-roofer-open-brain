-- 354: AccuLynx financial refresh picks jobs older than 45 minutes, not 1 hour.
--
-- Why: each office's financial pass runs once an hour (mig 338) and only picks
-- jobs whose financials are more than 1 hour old. A pass refreshes its jobs
-- in the first ~40 s after it starts, so the next pass, exactly one hour
-- later, finds most of them 59 minutes old and skips them. On 2026-12-22 the
-- Insurance Program pass at 09:28 UTC refreshed 44 jobs, the 10:28 pass found
-- none eligible, and the 11:28 pass did not run, so 44 of 45 jobs crossed the
-- monitor's 2 hour limit (acculynx-office:insurance_program stale_financials;
-- multi_family_commercial the same way). A 45 minute cutoff makes every hourly
-- pass refresh the office's jobs, so one missed pass no longer breaks the limit.
--
-- Body is unchanged except the interval. Re-runnable (CREATE OR REPLACE).
-- Rollback: rerun with interval '1 hour'.

CREATE OR REPLACE FUNCTION public.acculynx_financial_sync_candidates(p_account_key text)
 RETURNS TABLE(job_id text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 SELECT j.id FROM public.acculynx_jobs j JOIN public.acculynx_accounts a ON a.account_key=j.account_key
 JOIN public.wip_ar_master w ON w.acculynx_job_id=j.id AND w.in_ar_population
 LEFT JOIN public.acculynx_job_financials f ON f.job_id=j.id
 WHERE j.account_key=p_account_key AND a.is_active AND a.environment='production' AND j.archived_at IS NULL
 AND (f.synced_at IS NULL OR f.synced_at<now()-interval '45 minutes')
 ORDER BY f.synced_at NULLS FIRST,j.id LIMIT 500
$function$;
