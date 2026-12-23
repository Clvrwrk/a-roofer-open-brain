-- 357 - The weekly audit run passes QXO lines as billed.
--
-- QXO has no price agreements, so every QXO line is valid as billed (docs/81 decision 13, Chris
-- 2026-08-09). A one-off passed the lines loaded in August; the weekly run from 355 did not know
-- the rule and reported each new QXO line as an exception. One new verdict in the view, and its
-- note in the run. Everything else is the body from 355.
--
-- A QXO line that does carry an agreed price still goes through the normal checks.
-- Additive and re-runnable. Rollback: re-run both objects from 355.

create or replace view public.v_credit_memo_weekly_lines as
with line as materialized (
  select l.line_id, l.invoice_number, l.item_number, l.item_description, l.quantity, l.uom, l.unit_price,
         l.negotiated_price, l.variance_ext, coalesce(l.uom_mismatch, false) as uom_mismatch, l.negotiated_agreement_id,
         case when v.slug is null then 'abc-supply' else v.slug end as vendor_slug,
         coalesce(vi.invoice_date, a.invoice_date::date) as invoice_date,
         case when v.slug is null then coalesce(a.is_credit_memo, false) or a.total_amount <= 0
              else vi.doc_type = 'credit' or vi.total_due <= 0 end as is_credit_doc
  from public.mv_invoice_audit_line l
  left join public.vendor_invoice_lines vl on vl.id = l.line_id
  left join public.vendor_invoices vi on vi.id = vl.invoice_id
  left join public.vendors v on v.id = vi.vendor_id
  left join public.abc_invoices a on v.slug is null and a.invoice_number = l.invoice_number
  where l.is_auditable is not false
), cur as materialized (
  select invoice_line_id, audit_status from public.v_invoice_line_audit_current
), pending as materialized (
  select line.* from line left join cur on cur.invoice_line_id = line.line_id
  where coalesce(cur.audit_status, 'pending') = 'pending' and line.is_credit_doc is not true
), priced as (
  select p.*, coalesce(t.returned_share, 0) as returned_share, coalesce(t.corrected_amount, 0) as corrected_amount,
         round(p.variance_ext * (1 - coalesce(t.returned_share, 0)), 2) as net_variance,
         round(p.quantity * (1 - coalesce(t.returned_share, 0)), 4) as net_quantity,
         c.office_id, c.office_name, c.agreement_id, c.agreement_number, c.agreement_effective, c.agreement_expiry
  from pending p
  left join public.v_credit_memo_offset_totals t
    on t.vendor_slug = p.vendor_slug and t.invoice_number = p.invoice_number and t.item_number = p.item_number
  left join lateral (
    select ipo.office_id, o.name as office_name, ag.id::text as agreement_id, ag.agreement_number,
           ag.effective_date as agreement_effective, ag.expiry_date as agreement_expiry
    from public.mv_invoice_pricing_office ipo
    join public.office o on o.id = ipo.office_id
    left join public.abc_price_agreements ag on ag.id = p.negotiated_agreement_id
    where p.vendor_slug = 'abc-supply' and ipo.invoice_number = p.invoice_number
    union all
    select * from public.vendor_claim_citation(p.line_id, p.negotiated_price)
    where p.vendor_slug <> 'abc-supply' and p.negotiated_price is not null and p.variance_ext >= 0.05
  ) c on true
)
select p.*, q.id as request_id, q.status as request_status,
  case
    when p.uom_mismatch then 'exception:unit_mismatch'
    when p.vendor_slug = 'qxo' and p.negotiated_price is null then 'pass:no_vendor_agreements'
    when p.negotiated_price is null then 'exception:no_agreement_price'
    when p.quantity <= 0 then 'exception:negative_quantity'
    when coalesce(p.variance_ext, 0) < 0.05 then 'pass:at_or_under'
    when p.net_variance < 0.05 then 'pass:returned'
    when p.corrected_amount >= p.net_variance - 0.05 then 'pass:already_credited'
    when p.office_id is null then 'exception:unknown_office'
    when p.agreement_id is null then 'exception:no_agreement_citation'
    when q.packet ? 'unapproved_by' then 'exception:person_unapproved'
    when q.status = 'cancelled' and (q.sent_at is not null or q.packet->>'cancel_reason' is distinct from 'engine_sync_no_claims')
      then 'exception:person_cancelled'
    when q.status not in ('draft','approved','cancelled') then 'exception:request_already_sent'
    else 'claim'
  end as verdict
from priced p
left join public.credit_memo_requests q
  on q.vendor_slug = p.vendor_slug and q.invoice_number = p.invoice_number and q.request_kind = 'requested';

create or replace function public.credit_memo_weekly_run()
returns jsonb
language plpgsql
set statement_timeout to '300s' set lock_timeout to '240s'
set search_path to 'public', 'extensions', 'pg_temp'
as $function$
declare
  c_actor constant text := 'Weekly credit memo run';
  v_summary jsonb; v_exceptions jsonb; v_open jsonb; v_run uuid;
begin
  if not pg_try_advisory_xact_lock(hashtext('credit_memo_weekly_run')) then
    return jsonb_build_object('ok', true, 'skipped', 'already_running');
  end if;

  drop table if exists _cm_week;
  create temp table _cm_week on commit drop as
  select w.*, coalesce((select r.run_label from invoice_line_reaudit r
                        where r.invoice_number = w.invoice_number and r.vendor_slug = w.vendor_slug
                        order by r.created_at desc limit 1), 'weekly_auto') as run_label
  from v_credit_memo_weekly_lines w;

  insert into invoice_line_audit
    (invoice_line_id, invoice_number, vendor_slug, item_number, audit_status, decision, approved_by, approval_note, source, decided_by)
  select line_id, invoice_number, vendor_slug, item_number,
         case when verdict = 'claim' then 'disputed' else 'passed' end,
         case verdict when 'claim' then 'discrepancy' when 'pass:already_credited' then 'credit-received' else 'valid' end,
         c_actor,
         case verdict
           when 'claim' then 'Billed over agreement ' || coalesce(agreement_number, agreement_id) || '; added to the open vendor credit memo request'
           when 'pass:at_or_under' then 'Billed at or under the agreement price'
           when 'pass:returned' then 'Goods returned at the billed price; nothing left to claim'
           when 'pass:no_vendor_agreements' then 'QXO has no price agreements; valid as billed (docs/81 decision 13)'
           else 'The vendor already corrected this price' end,
         'auto_match', c_actor
  from _cm_week where verdict = 'claim' or verdict like 'pass:%';

  insert into invoice_line_reaudit
    (run_label, invoice_number, vendor_slug, line_id, item_number, item_description, quantity, uom, invoiced_price, office_price,
     variance_ext, office_id, office_name, agreement_id, agreement_number, agreement_effective, agreement_expiry,
     classification, match_method, reviewed_by, reviewed_at)
  select run_label, invoice_number, vendor_slug, line_id::text, item_number, item_description, net_quantity, uom, unit_price, negotiated_price,
         net_variance, office_id, office_name, agreement_id, agreement_number, agreement_effective, agreement_expiry,
         'discrepancy', 'weekly_auto', c_actor, now()
  from _cm_week where verdict = 'claim'
  on conflict (run_label, invoice_number, line_id) do update set
    quantity = excluded.quantity, invoiced_price = excluded.invoiced_price, office_price = excluded.office_price,
    variance_ext = excluded.variance_ext, office_id = excluded.office_id, office_name = excluded.office_name,
    agreement_id = excluded.agreement_id, agreement_number = excluded.agreement_number,
    agreement_effective = excluded.agreement_effective, agreement_expiry = excluded.agreement_expiry,
    classification = 'discrepancy', reviewed_by = excluded.reviewed_by, reviewed_at = excluded.reviewed_at;

  insert into credit_memo_requests (invoice_number, vendor_slug, request_kind, status, assigned_to, packet)
  select distinct invoice_number, vendor_slug, 'requested', 'draft', c_actor, jsonb_build_object('source', 'credit_memo_weekly_run')
  from _cm_week where verdict = 'claim'
  on conflict (vendor_slug, invoice_number, request_kind) do update
    set status = 'draft', packet = credit_memo_requests.packet - 'cancel_reason' - 'cancelled_at'
    where credit_memo_requests.status = 'cancelled';

  -- Leftover claim lines nobody reviewed: a cited line over agreement needs no second look.
  update invoice_line_reaudit r set reviewed_by = c_actor, reviewed_at = now()
  from credit_memo_requests q
  where q.request_kind = 'requested' and q.status in ('draft','approved') and not q.packet ? 'unapproved_by'
    and r.invoice_number = q.invoice_number and r.vendor_slug = q.vendor_slug
    and r.classification = 'discrepancy' and r.reviewed_at is null and r.agreement_id is not null and r.variance_ext >= 0.05
    and r.run_label = (select z.run_label from invoice_line_reaudit z where z.invoice_number = q.invoice_number
                       and z.vendor_slug = q.vendor_slug order by z.created_at desc limit 1);

  -- Retotal, and approve every draft whose claim lines are all reviewed.
  update credit_memo_requests q
  set expected_credit = t.credit, line_count = t.n,
      status = case when t.unreviewed = 0 then 'approved' else q.status end,
      approved_by = case when q.status = 'draft' and t.unreviewed = 0 then c_actor else q.approved_by end,
      approved_at = case when q.status = 'draft' and t.unreviewed = 0 then now() else q.approved_at end
  from (
    select o.id, round(sum(r.variance_ext), 2) as credit, count(*)::int as n, count(*) filter (where r.reviewed_at is null) as unreviewed
    from credit_memo_requests o
    join invoice_line_reaudit r on r.invoice_number = o.invoice_number and r.vendor_slug = o.vendor_slug
     and r.classification = 'discrepancy' and r.variance_ext >= 0.05
     and r.run_label = (select z.run_label from invoice_line_reaudit z where z.invoice_number = o.invoice_number
                        and z.vendor_slug = o.vendor_slug order by z.created_at desc limit 1)
    where o.request_kind = 'requested' and o.status in ('draft','approved') and not o.packet ? 'unapproved_by'
    group by o.id
  ) t
  where t.id = q.id and (q.status = 'draft' or q.expected_credit <> t.credit or q.line_count <> t.n);

  select coalesce(jsonb_object_agg(k, v), '{}'::jsonb) into v_summary from (
    select vendor_slug || ' ' || verdict as k, jsonb_build_object('lines', count(*), 'credit', coalesce(sum(net_variance) filter (where verdict = 'claim'), 0)) as v
    from _cm_week group by vendor_slug, verdict) s;
  select coalesce(jsonb_agg(jsonb_build_object('vendor', vendor_slug, 'invoice', invoice_number, 'item', item_number,
           'reason', substr(verdict, 11), 'variance', variance_ext) order by variance_ext desc nulls last), '[]'::jsonb)
    into v_exceptions from _cm_week where verdict like 'exception:%';
  select coalesce(jsonb_object_agg(vendor_slug, jsonb_build_object('invoices', n, 'credit', c)), '{}'::jsonb) into v_open from (
    select vendor_slug, count(*) n, sum(expected_credit) c from credit_memo_requests
    where request_kind = 'requested' and status = 'approved' group by vendor_slug) o;

  insert into credit_memo_weekly_runs (summary, exceptions)
  values (jsonb_build_object('lines', v_summary, 'open_requests', v_open), v_exceptions) returning id into v_run;
  insert into dashboard_action_log (work_key, department, workflow, action_type, decision, actor_id, actor_type, actor_display_name, payload, source_table, source_pk)
  values ('credit-memo-weekly-run:' || v_run, 'accounting', 'invoice-audit-v2', 'credit_memo_weekly_run', 'mark_done',
          'credit_memo_weekly_run', 'agent', c_actor, jsonb_build_object('lines', v_summary, 'open_requests', v_open),
          'credit_memo_weekly_runs', v_run::text);
  return jsonb_build_object('ok', true, 'run_id', v_run, 'lines', v_summary, 'open_requests', v_open,
                            'exceptions', jsonb_array_length(v_exceptions));
end $function$;
