-- 356: Insurance Program financial refresh slot + 6 AM gate covers per-office financials (2026-12-23)
--
-- Why
--   352 gave Wichita a second financial slot at :26. Wichita runs take ~100-120 s,
--   so at :28 its run is still 'running' and trigger_acculynx_sync() returns 0
--   (one sync at a time). The Insurance Program cron "succeeded" every hour but
--   dispatched nothing after 2026-12-22 16:28 UTC.
--   The 6 AM gate (350) reads coo.v_coo_data_freshness, which has no per-office
--   financials source, so it passed while monitor_integration_syncs() was
--   already flagging acculynx-office:insurance_program as stale_financials.
--
-- What
--   1. Move acculynx-financial-insurance_program from :28 to :17
--      (Florida :14 runs ~60 s, Georgia :21 is 4 min later).
--   2. data_freshness_gate() also fails when any active acculynx-office:* health
--      row is failing (stale_financials), listing it in stale_feeds.
--
-- Re-runnable. Rollback: alter_job back to '28 * * * *'; re-apply 350's gate body.

DO $$ DECLARE v_id bigint; BEGIN
  SELECT jobid INTO v_id FROM cron.job WHERE jobname = 'acculynx-financial-insurance_program';
  IF FOUND THEN PERFORM cron.alter_job(job_id := v_id, schedule := '17 * * * *'); END IF;
END $$;

CREATE OR REPLACE FUNCTION public.data_freshness_gate()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_url text;
  v_stale jsonb;
  v_n int;
begin
  select ping_url into v_url from public.runtime_heartbeats where component_key = 'gate:data-freshness-6am';
  select coalesce(jsonb_agg(s.item order by s.item->>'source'), '[]'::jsonb), count(*)
    into v_stale, v_n
    from (
      select jsonb_build_object('source', f.source, 'age_hours', f.age_hours, 'last_refresh', f.last_refresh) item
        from coo.v_coo_data_freshness f
       where f.is_stale and not coalesce(f.is_historical, false)
      union all
      select jsonb_build_object('source', h.component_key, 'failure_code', h.failure_code,
                                'consecutive_failures', h.consecutive_failures)
        from public.integration_sync_health h
       where h.component_key like 'acculynx-office:%'
         and h.consecutive_failures > 0
         and not exists (select from public.integration_retired_components r where r.component_key = h.component_key)
    ) s;
  if v_url is not null then
    if v_n = 0 then
      perform net.http_get(v_url);
      update public.runtime_heartbeats set last_pinged_success_at = now(), updated_at = now()
       where component_key = 'gate:data-freshness-6am';
    else
      perform net.http_post(url := v_url || '/fail', body := jsonb_build_object('stale_feeds', v_stale));
    end if;
  end if;
  return jsonb_build_object('ok', v_n = 0, 'stale_count', v_n, 'stale', v_stale, 'reported', v_url is not null, 'at', now());
end
$function$;

-- Keep the gate off the client API (matches the live ACL: postgres + service_role only).
REVOKE EXECUTE ON FUNCTION public.data_freshness_gate() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.data_freshness_gate() TO service_role;
