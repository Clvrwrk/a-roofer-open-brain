-- 350: 6 AM CT data-freshness gate (lean incident loop, Chris 2026-12-21).
--
-- Goal: every PE feed is current by 6 AM CT. At 12:00 UTC (6 AM CST; 7 AM CDT in summer) this gate
-- reads coo.v_coo_data_freshness. If no live feed is stale it pings the Better Stack heartbeat
-- "Data fresh by 6 AM CT" (id 576418). If any live feed is stale it reports a failure to the same
-- heartbeat with the stale feeds as the output, so Better Stack opens one incident that names them.
-- A gate that does not run at all is caught by the heartbeat's 24 h period plus 30 min grace.
--
-- The ping URL is a secret: it is written to runtime_heartbeats.ping_url from Better Stack's
-- one-time secret link, never committed. Additive and re-runnable.

alter table public.runtime_heartbeats drop constraint if exists runtime_heartbeats_kind_check;
alter table public.runtime_heartbeats add constraint runtime_heartbeats_kind_check
  check (kind = any (array['pg_cron'::text, 'systemd'::text, 'gate'::text]));

insert into public.runtime_heartbeats (component_key, kind, ref, name, period_s, grace_s, betterstack_id)
values ('gate:data-freshness-6am', 'gate', 'coo.v_coo_data_freshness', 'Data fresh by 6 AM CT (all PE feeds)', 86400, 1800, '576418')
on conflict (component_key) do nothing;

create or replace function public.data_freshness_gate()
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_url text;
  v_stale jsonb;
  v_n int;
begin
  select ping_url into v_url from public.runtime_heartbeats where component_key = 'gate:data-freshness-6am';
  select coalesce(jsonb_agg(jsonb_build_object('source', f.source, 'age_hours', f.age_hours, 'last_refresh', f.last_refresh) order by f.source), '[]'::jsonb),
         count(*)
    into v_stale, v_n
    from coo.v_coo_data_freshness f
   where f.is_stale and not coalesce(f.is_historical, false);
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

revoke all on function public.data_freshness_gate() from public, anon, authenticated;

select cron.schedule('data-freshness-gate-6am-ct', '0 12 * * *', $cron$select public.data_freshness_gate();$cron$);
