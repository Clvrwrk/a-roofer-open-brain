-- 355 - Invoice audit runs itself up to the send (docs/133, Chris 2026-12-22).
--
-- Contract: every step before "Credit Memo Request Sent" is automatic. A person verifies the
-- vendor request and marks it sent; nothing here sends anything to a vendor.
--   1. credit_memo_weekly_run()    Tuesday: passes lines at or under agreement, claims lines over
--                                  agreement, and adds them to the vendor's open request.
--   2. credit_memo_reconcile()     every 15 min (job 13): settles sent requests against incoming
--                                  credits by exact match, pre-tax.
--   3. credit_memo_alerts_raise()  daily: 48 h, 7 d and critical 14 d alerts from sent_at. The
--                                  14 d alert PROPOSES a payment hold; a person confirms it.
--
-- Why matching never worked: the old reconcile compared the tax-inclusive memo total with the
-- pre-tax request, and parked every other credit on the closest request by amount.
--
-- Additive and re-runnable. No row is deleted. Rollback: unschedule 'credit-memo-weekly-run',
-- re-run 289 section 2 + 343 (reconcile); for credit_memo_claims_sync drop the returned_share and quantity > 0 terms.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table if not exists public.credit_memo_weekly_runs (
  id          uuid primary key default gen_random_uuid(),
  started_at  timestamptz not null default now(),
  summary     jsonb not null default '{}'::jsonb,
  exceptions  jsonb not null default '[]'::jsonb,
  notified_at timestamptz
);

create table if not exists public.credit_memo_alerts (
  id           uuid primary key default gen_random_uuid(),
  request_id   uuid not null references public.credit_memo_requests(id),
  stage        text not null check (stage in ('48h','7d','14d_critical')),
  sent_at      timestamptz not null,
  raised_at    timestamptz not null default now(),
  notified_at  timestamptz,
  unique (request_id, stage, sent_at)
);

create table if not exists public.invoice_payment_holds (
  id               uuid primary key default gen_random_uuid(),
  request_id       uuid not null unique references public.credit_memo_requests(id),
  vendor_slug      text not null,
  invoice_number   text not null,
  status           text not null default 'proposed'
                   check (status in ('proposed','confirmed','declined','released')),
  reason           text not null,
  proposed_at      timestamptz not null default now(),
  decided_by       text,
  decided_at       timestamptz,
  released_at      timestamptz,
  note             text
);
comment on table public.invoice_payment_holds is
  'Payment holds on an original invoice whose requested credit is 14+ days late. Rows start as proposed; only a named person moves one to confirmed (invoice_payment_hold_decide).';

alter table public.credit_memo_weekly_runs enable row level security;
alter table public.credit_memo_alerts enable row level security;
alter table public.invoice_payment_holds enable row level security;
revoke all on public.credit_memo_weekly_runs, public.credit_memo_alerts, public.invoice_payment_holds from public, anon, authenticated;
grant select, insert, update on public.credit_memo_weekly_runs, public.credit_memo_alerts, public.invoice_payment_holds to service_role;

-- ---------------------------------------------------------------------------
-- Credit documents, normalised across vendors. pretax is what a request is compared with.
-- ---------------------------------------------------------------------------
create or replace view public.v_credit_memo_docs as
select 'abc-supply'::text as vendor_slug, a.invoice_number as cm_number, a.invoice_date::date as cm_date,
       a.total_amount as total,
       (select sum(l.extended_price) from public.abc_invoice_lines l where l.invoice_number = a.invoice_number) as pretax,
       case when o.invoice_number is not null then array[o.invoice_number]
            when nullif(btrim(a.original_invoice_reference), '') is not null then array[a.original_invoice_reference]
            else '{}'::text[] end as originals
from public.abc_invoices a
-- ABC writes "2013215342-1"; the invoice is "2013215342-001".
left join public.abc_invoices o
  on o.invoice_number = split_part(a.original_invoice_reference, '-', 1) || '-' ||
     lpad(coalesce(nullif(split_part(a.original_invoice_reference, '-', 2), ''), '1'), 3, '0')
where (a.is_credit_memo or a.total_amount < 0) and a.total_amount < 0
union all
select v.slug, i.invoice_number, i.invoice_date, i.total_due,
       coalesce(i.sub_total, (select sum(l.extended_price) from public.vendor_invoice_lines l where l.invoice_id = i.id)),
       case when jsonb_typeof(i.raw->'original_invoice_numbers') = 'array' and jsonb_array_length(i.raw->'original_invoice_numbers') > 0
              then array(select jsonb_array_elements_text(i.raw->'original_invoice_numbers'))
            when nullif(i.raw->>'original_invoice_number', '') is not null then array[i.raw->>'original_invoice_number']
            else '{}'::text[] end
from public.vendor_invoices i join public.vendors v on v.id = i.vendor_id
where i.total_due < 0 and v.slug <> 'abc-supply';

-- One row per original invoice + item + credit document that names that invoice.
--   returned_amount   goods went back at the billed price: the overcharge on them is gone too
--   corrected_amount  credit and rebill of the same quantity: a price correction
--   other_amount      a credit at some other unit price; counted only if it equals the claim
create or replace view public.v_credit_memo_claim_offsets as
with doc as (
  select d.vendor_slug, d.cm_number, d.cm_date, orig.invoice_number, l.item_number,
         l.qty, l.amount, l.price, cardinality(d.originals) as n_originals
  from public.v_credit_memo_docs d
  cross join lateral unnest(d.originals) as orig(invoice_number)
  join lateral (
    select al.item_number, sum(al.quantity) as qty, sum(al.extended_price) as amount, max(al.price_per_uom) as price
    from public.abc_invoice_lines al
    where d.vendor_slug = 'abc-supply' and al.invoice_number = d.cm_number and al.item_number is not null
    group by al.item_number
    union all
    select vl.item_number, sum(vl.ship_qty), sum(vl.extended_price), max(vl.price_per_uom)
    from public.vendor_invoice_lines vl
    join public.vendor_invoices vi on vi.id = vl.invoice_id
    join public.vendors v on v.id = vi.vendor_id
    where d.vendor_slug <> 'abc-supply' and v.slug = d.vendor_slug and vi.invoice_number = d.cm_number and vl.item_number is not null
    group by vl.item_number
  ) l on true
), billed as (
  select doc.*, b.billed_amount, b.billed_price,
         count(b.billed_amount) over (partition by doc.vendor_slug, doc.cm_number, doc.item_number) as n_on_originals
  from doc
  left join lateral (
    select sum(x.extended_price) as billed_amount, max(x.price_per_uom) as billed_price
    from (
      select al.extended_price, al.price_per_uom from public.abc_invoice_lines al
      where doc.vendor_slug = 'abc-supply' and al.invoice_number = doc.invoice_number and al.item_number = doc.item_number
      union all
      select vl.extended_price, vl.price_per_uom from public.vendor_invoice_lines vl
      join public.vendor_invoices vi on vi.id = vl.invoice_id
      join public.vendors v on v.id = vi.vendor_id
      where doc.vendor_slug <> 'abc-supply' and v.slug = doc.vendor_slug and vi.invoice_number = doc.invoice_number and vl.item_number = doc.item_number
    ) x
    having sum(x.extended_price) > 0
  ) b on true
)
select vendor_slug, invoice_number, item_number, cm_number, cm_date, billed_amount,
       case when qty < 0 and amount < 0 and abs(price - billed_price) <= 0.01 * billed_price then -amount else 0 end as returned_amount,
       case when qty = 0 and amount < 0 then -amount else 0 end as corrected_amount,
       case when qty < 0 and amount < 0 and abs(price - billed_price) > 0.01 * billed_price then -amount else 0 end as other_amount
from billed
-- A memo naming several invoices only offsets an item found on exactly one of them.
where billed_amount is not null and n_on_originals = 1;

create or replace view public.v_credit_memo_offset_totals as
select vendor_slug, invoice_number, item_number, max(billed_amount) as billed_amount,
       least(sum(returned_amount) / max(billed_amount), 1) as returned_share,
       sum(returned_amount) as returned_amount, sum(corrected_amount) as corrected_amount, sum(other_amount) as other_amount,
       array_agg(distinct cm_number) filter (where returned_amount + corrected_amount + other_amount > 0) as cm_numbers
from public.v_credit_memo_claim_offsets
group by vendor_slug, invoice_number, item_number;

-- ---------------------------------------------------------------------------
-- Agreement behind a non-ABC line. SQL port of lib/vendor-claim-citation.ts; same rules.
-- ---------------------------------------------------------------------------
create or replace function public.vendor_claim_citation(p_line uuid, p_price numeric)
returns table (office_id uuid, office_name text, agreement_id text, agreement_number text, agreement_effective date, agreement_expiry date)
language sql stable set search_path to 'public', 'pg_temp'
as $function$
  with src as (
    select l.item_number, lower(l.item_description) as descr, l.price_uom, i.vendor_id, i.invoice_date, b.pricing_territory_office_id as office_id
    from vendor_invoice_lines l
    join vendor_invoices i on i.id = l.invoice_id
    join vendor_branches b on b.id = i.vendor_branch_id
    where l.id = p_line and b.pricing_territory_office_id is not null
  ), priced as (
    select a.id, a.agreement_number, a.effective_date, a.expiry_date, pi.negotiated_price, pi.price_uom,
           case when pi.raw_item_number = src.item_number then 1 else 2 end as rnk
    from src
    join vendor_branches b on b.pricing_territory_office_id = src.office_id
    join price_agreements a on a.vendor_branch_id = b.id and a.vendor_id = src.vendor_id and a.is_active is not false
     and (src.invoice_date is null or (a.effective_date <= src.invoice_date
          and not (a.renewal_mode = 'expires' and a.expiry_date is not null and a.expiry_date < src.invoice_date)))
    join price_agreement_items pi on pi.agreement_id = a.id
     and (pi.raw_item_number = src.item_number or pi.raw_description_normalized = src.descr)
  ), best as (
    select p.* from priced p, src
    where p.price_uom is not distinct from src.price_uom and round(p.negotiated_price, 4) = round(p_price, 4)
      and not exists (select 1 from priced n
                      where coalesce(n.agreement_number, 'PA-' || n.id) = coalesce(p.agreement_number, 'PA-' || p.id)
                        and n.effective_date > p.effective_date)
    order by p.rnk, p.effective_date desc limit 1
  )
  select src.office_id, o.name, best.id::text, best.agreement_number, best.effective_date, best.expiry_date
  from src left join office o on o.id = src.office_id left join best on true
$function$;

-- ---------------------------------------------------------------------------
-- Every undecided auditable line on a real invoice, with what the weekly run does about it.
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- 1. The weekly run
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- Keep open requests aligned with live prices (job 13). Changes from the previous body:
-- goods returned at the billed price are netted out, and quantity must be positive.
-- ---------------------------------------------------------------------------
create or replace function public.credit_memo_claims_sync(p_invoice text)
returns jsonb
language plpgsql
set search_path to 'public', 'extensions', 'pg_temp'
as $function$
declare
  v_cm record; v_run text; v_credit numeric; v_count int;
  v_total_claims int := 0; v_total_credit numeric := 0; v_any_cancelled boolean := false; v_seen boolean := false;
begin
  for v_cm in
    select * from credit_memo_requests
    where invoice_number = p_invoice and request_kind = 'requested' and status in ('draft','approved')
    order by updated_at desc
  loop
    v_seen := true;
    select run_label into v_run from invoice_line_reaudit
    where invoice_number = p_invoice and vendor_slug = v_cm.vendor_slug order by created_at desc limit 1;
    if v_run is null then
      select run_label into v_run from invoice_line_reaudit where invoice_number = p_invoice order by created_at desc limit 1;
    end if;
    if v_run is null then v_run := 'engine_sync'; end if;

    drop table if exists _cm_live;
    create temp table _cm_live on commit drop as
    select l.line_id::text as line_id, l.item_number, l.item_description, l.uom, l.unit_price, l.negotiated_price,
           round(l.quantity * (1 - coalesce(t.returned_share, 0)), 4) as quantity,
           case when coalesce(t.returned_share, 0) = 0 then l.variance_ext
                else round(l.variance_ext * (1 - t.returned_share), 2) end as variance_ext,
           ipo.office_id, o.name as office_name,
           ag.id::text as agreement_id, ag.agreement_number, ag.effective_date as agreement_effective, ag.expiry_date as agreement_expiry,
           l.negotiated_price is not null and not l.uom_mismatch and l.quantity > 0 and coalesce(c.audit_status, 'pending') <> 'passed' as may_claim
    from v_invoice_audit_line l
    left join v_invoice_line_audit_current c on c.invoice_line_id = l.line_id
    left join mv_invoice_pricing_office ipo on ipo.invoice_number = l.invoice_number and v_cm.vendor_slug = 'abc-supply'
    left join office o on o.id = ipo.office_id
    left join abc_price_agreements ag on ag.id = l.negotiated_agreement_id and v_cm.vendor_slug = 'abc-supply'
    left join v_credit_memo_offset_totals t
      on t.vendor_slug = v_cm.vendor_slug and t.invoice_number = l.invoice_number and t.item_number = l.item_number
    where l.invoice_number = p_invoice
      and ((v_cm.vendor_slug = 'abc-supply' and not exists (select 1 from vendor_invoice_lines vl where vl.id = l.line_id))
        or (v_cm.vendor_slug <> 'abc-supply' and exists (
             select 1 from vendor_invoice_lines vl
             join vendor_invoices vi2 on vi2.id = vl.invoice_id
             join vendors vd on vd.id = vi2.vendor_id
             where vl.id = l.line_id and vd.slug = v_cm.vendor_slug)));

    update invoice_line_reaudit r
    set invoiced_price = s.unit_price, office_price = s.negotiated_price, variance_ext = s.variance_ext, quantity = s.quantity,
        office_id = coalesce(s.office_id, r.office_id), office_name = coalesce(s.office_name, r.office_name),
        agreement_id = coalesce(s.agreement_id, r.agreement_id), agreement_number = coalesce(s.agreement_number, r.agreement_number),
        agreement_effective = coalesce(s.agreement_effective, r.agreement_effective),
        agreement_expiry = coalesce(s.agreement_expiry, r.agreement_expiry),
        vendor_slug = v_cm.vendor_slug,
        classification = case when s.may_claim and s.variance_ext >= 0.05 then 'discrepancy' else 'engine_resolved' end
    from _cm_live s
    where r.invoice_number = p_invoice and r.run_label = v_run and r.line_id = s.line_id
      and r.classification in ('discrepancy','engine_resolved');

    update invoice_line_reaudit r set classification = 'engine_resolved'
    where r.invoice_number = p_invoice and r.run_label = v_run and r.classification = 'discrepancy'
      and r.vendor_slug = v_cm.vendor_slug
      and (r.line_id is null or not exists (
        select 1 from v_invoice_audit_line l where l.line_id::text = r.line_id and l.invoice_number = p_invoice));

    insert into invoice_line_reaudit
      (run_label, invoice_number, line_id, item_number, item_description, quantity, uom, invoiced_price, office_price, variance_ext,
       office_id, office_name, agreement_id, agreement_number, agreement_effective, agreement_expiry, classification, match_method, vendor_slug)
    select v_run, p_invoice, s.line_id, s.item_number, s.item_description, s.quantity, s.uom, s.unit_price, s.negotiated_price, s.variance_ext,
           s.office_id, s.office_name, s.agreement_id, s.agreement_number, s.agreement_effective, s.agreement_expiry,
           'discrepancy', 'engine_sync', v_cm.vendor_slug
    from _cm_live s
    where s.may_claim and s.variance_ext >= 0.05
      and not exists (select 1 from invoice_line_reaudit r
                      where r.invoice_number = p_invoice and r.run_label = v_run and r.line_id = s.line_id);

    select coalesce(sum(variance_ext), 0), count(*) into v_credit, v_count from invoice_line_reaudit
    where invoice_number = p_invoice and run_label = v_run and vendor_slug = v_cm.vendor_slug
      and classification = 'discrepancy' and variance_ext >= 0.05;

    if v_count = 0 then
      update credit_memo_requests
      set status = 'cancelled', approved_by = null, approved_at = null, expected_credit = 0, line_count = 0,
          packet = coalesce(packet, '{}'::jsonb) || jsonb_build_object('cancel_reason', 'engine_sync_no_claims', 'cancelled_at', now()),
          updated_at = now()
      where id = v_cm.id;
      v_any_cancelled := true;
    else
      update credit_memo_requests set expected_credit = round(v_credit, 2), line_count = v_count, updated_at = now() where id = v_cm.id;
      v_total_claims := v_total_claims + v_count;
      v_total_credit := v_total_credit + v_credit;
    end if;
  end loop;

  if not v_seen then return jsonb_build_object('ok', true, 'skipped', 'no_open_cm'); end if;
  return jsonb_build_object('ok', true, 'claims', v_total_claims, 'credit', round(v_total_credit, 2), 'cancelled', v_any_cancelled);
end $function$;

-- ---------------------------------------------------------------------------
-- 2. Exact matching
-- ---------------------------------------------------------------------------
-- Which credit settles which open request. Three rules, all exact:
--   invoice_total  the memo names the invoice and its pre-tax amount equals the request
--   invoice_lines  every claimed line is settled to the cent by price corrections or by
--                  returns at the billed price, on memos that name the invoice
--   amount_items   the memo names no invoice, but one sent request and one memo share the
--                  pre-tax amount, every memo item is a claimed item, and it came after the send
create or replace view public.v_credit_memo_exact_matches as
with req as materialized (
  select q.* from public.credit_memo_requests q
  where q.request_kind = 'requested' and q.status in ('approved','sent') and q.expected_credit >= 0.05
), used as materialized (
  select vendor_slug, btrim(n) as cm_number from public.credit_memo_requests, unnest(string_to_array(external_credit_memo_number, ',')) n
  where request_kind = 'requested' and external_credit_memo_number is not null
), docs as materialized (
  select d.* from public.v_credit_memo_docs d
  where not exists (select 1 from used u where u.vendor_slug = d.vendor_slug and u.cm_number = d.cm_number)
), claims as materialized (
  select q.id as request_id, q.vendor_slug, q.invoice_number, r.item_number,
         sum(r.variance_ext) as variance, sum(r.quantity * r.invoiced_price) as claimed_amount
  from req q
  join public.invoice_line_reaudit r on r.invoice_number = q.invoice_number and r.vendor_slug = q.vendor_slug
   and r.classification = 'discrepancy' and r.variance_ext >= 0.05
   and r.run_label = (select z.run_label from public.invoice_line_reaudit z where z.invoice_number = q.invoice_number
                      and z.vendor_slug = q.vendor_slug order by z.created_at desc limit 1)
  group by q.id, q.vendor_slug, q.invoice_number, r.item_number
), offs as materialized (
  select o.vendor_slug, o.invoice_number, o.item_number, max(o.billed_amount) as billed_amount, sum(o.returned_amount) as returned_amount,
         sum(o.corrected_amount) as corrected_amount, sum(o.other_amount) as other_amount,
         array_agg(distinct o.cm_number) filter (where o.returned_amount + o.corrected_amount + o.other_amount > 0) as cm_numbers
  from public.v_credit_memo_claim_offsets o
  join docs d on d.vendor_slug = o.vendor_slug and d.cm_number = o.cm_number
  group by o.vendor_slug, o.invoice_number, o.item_number
), by_total as (
  select distinct on (q.id) q.id as request_id, array[d.cm_number] as cm_numbers, 'invoice_total'::text as basis
  from req q join docs d on d.vendor_slug = q.vendor_slug and d.originals = array[q.invoice_number]
  where round(-d.pretax, 2) = round(q.expected_credit, 2)
  order by q.id, d.cm_date
), settled as (
  select c.request_id, o.cm_numbers,
         c.variance * (least(c.claimed_amount, greatest(o.billed_amount - o.returned_amount, 0)) / nullif(c.claimed_amount, 0))
           - o.corrected_amount - case when round(o.other_amount, 2) = round(c.variance, 2) then o.other_amount else 0 end as remaining
  from claims c
  left join offs o on o.vendor_slug = c.vendor_slug and o.invoice_number = c.invoice_number and o.item_number = c.item_number
), by_lines as (
  select s.request_id, (select array_agg(distinct n order by n) from settled x, unnest(x.cm_numbers) n where x.request_id = s.request_id) as cm_numbers,
         'invoice_lines'::text as basis
  from settled s group by s.request_id
  having bool_and(coalesce(abs(s.remaining) < 0.05, false))
), by_amount as (
  select (array_agg(q.id))[1] as request_id, array[d.cm_number] as cm_numbers, 'amount_items'::text as basis
  from docs d
  join req q on q.vendor_slug = d.vendor_slug and q.status = 'sent' and round(-d.pretax, 2) = round(q.expected_credit, 2)
  where cardinality(d.originals) = 0 and d.cm_date >= q.sent_at::date
    and (select count(*) from docs e where e.vendor_slug = d.vendor_slug and cardinality(e.originals) = 0 and e.pretax = d.pretax) = 1
    and not exists (
      select 1 from (
        select l.item_number from public.abc_invoice_lines l where d.vendor_slug = 'abc-supply' and l.invoice_number = d.cm_number
        union all
        select vl.item_number from public.vendor_invoice_lines vl join public.vendor_invoices vi on vi.id = vl.invoice_id
        join public.vendors v on v.id = vi.vendor_id
        where d.vendor_slug <> 'abc-supply' and v.slug = d.vendor_slug and vi.invoice_number = d.cm_number
      ) m where not exists (select 1 from claims c where c.request_id = q.id and c.item_number = m.item_number))
  group by d.vendor_slug, d.cm_number having count(*) = 1
)
select distinct on (m.request_id) m.request_id, q.vendor_slug, q.invoice_number, q.expected_credit, m.cm_numbers, m.basis
from (select 1 as rnk, * from by_total union all select 2, * from by_lines union all select 3, * from by_amount) m
join req q on q.id = m.request_id
order by m.request_id, m.rnk;

create or replace function public.credit_memo_reconcile()
returns jsonb
language plpgsql
set statement_timeout to '300s' set lock_timeout to '240s'
set search_path to 'public', 'extensions', 'pg_temp'
as $function$
declare v_matched int; v_receipts jsonb; v_settled int; v_released int;
begin
  drop table if exists _cm_match;
  create temp table _cm_match on commit drop as select * from v_credit_memo_exact_matches;

  update credit_memo_requests q
  set status = 'received', received_at = now(), received_by = 'credit_memo_reconcile',
      external_credit_memo_number = array_to_string(m.cm_numbers, ','),
      packet = coalesce(q.packet, '{}'::jsonb) || jsonb_build_object('satisfied', true, 'satisfied_at', now(), 'match_basis', m.basis)
  from _cm_match m where m.request_id = q.id and q.status in ('approved','sent');
  get diagnostics v_matched = row_count;

  -- Register every credit. Only one that touches a claimed line of an open request without
  -- settling it waits for a person; an ordinary return is recorded and closed.
  drop table if exists _cm_receipt;
  create temp table _cm_receipt on commit drop as
  select d.vendor_slug, d.cm_number, d.cm_date, d.total,
         coalesce(m.request_id, near.request_id) as request_id,
         coalesce(m.invoice_number, near.invoice_number, d.originals[1]) as original,
         coalesce(m.expected_credit, near.expected_credit) as expected,
         case when m.request_id is not null then 'matched_exact' when near.request_id is not null then 'amount_mismatch' else 'no_open_request' end as state,
         case when m.request_id is null and near.request_id is not null then 'pending' else 'none' end as review
  from v_credit_memo_docs d
  left join lateral (select x.* from _cm_match x where x.vendor_slug = d.vendor_slug and d.cm_number = any (x.cm_numbers) limit 1) m on true
  left join lateral (
    select q.id as request_id, q.invoice_number, q.expected_credit
    from credit_memo_requests q
    where q.request_kind = 'requested' and q.status in ('approved','sent') and q.vendor_slug = d.vendor_slug
      and q.invoice_number = any (d.originals)
      and exists (select 1 from v_credit_memo_claim_offsets o
                  join invoice_line_reaudit r on r.vendor_slug = o.vendor_slug and r.invoice_number = o.invoice_number
                   and r.item_number = o.item_number and r.classification = 'discrepancy'
                  where o.vendor_slug = d.vendor_slug and o.cm_number = d.cm_number and o.invoice_number = q.invoice_number
                    and o.returned_amount + o.corrected_amount + o.other_amount > 0)
    order by q.sent_at nulls last limit 1) near on true
  where m.request_id is not null or near.request_id is not null or d.cm_date >= date '2026-08-01'
     or exists (select 1 from credit_memo_receipts r where r.cm_invoice_number = d.cm_number and r.vendor_slug = d.vendor_slug and r.review_status = 'pending');

  with up as (
    insert into credit_memo_receipts as r
      (cm_invoice_number, vendor_slug, cm_total, cm_invoice_date, matched_request_id, original_invoice_number, expected_credit, match_state, review_status)
    select cm_number, vendor_slug, total, cm_date, request_id, original, expected, state, review from _cm_receipt
    on conflict (cm_invoice_number) do update set
      cm_total = excluded.cm_total, matched_request_id = excluded.matched_request_id, original_invoice_number = excluded.original_invoice_number,
      expected_credit = excluded.expected_credit, match_state = excluded.match_state, review_status = excluded.review_status
    -- A person's review, and a completed match, are never rewritten.
    where r.vendor_slug = excluded.vendor_slug and r.reviewed_at is null and r.match_state <> 'matched_exact'
      and (r.match_state, r.review_status, r.matched_request_id) is distinct from (excluded.match_state, excluded.review_status, excluded.matched_request_id)
    returning r.vendor_slug, r.match_state)
  select coalesce(jsonb_object_agg(k, n), '{}'::jsonb) into v_receipts
  from (select vendor_slug || ':' || match_state as k, count(*) as n from up group by 1) s;

  -- The money is back: settle the claimed lines however the request was closed.
  insert into invoice_line_audit
    (invoice_line_id, invoice_number, vendor_slug, item_number, audit_status, decision, approved_by, approval_note, source, decided_by)
  select distinct on (c.invoice_line_id) c.invoice_line_id, c.invoice_number, q.vendor_slug, c.item_number, 'passed', 'credit-received', 'credit_memo_reconcile',
         'Credit received' || coalesce(' on ' || q.external_credit_memo_number, '') || '; claim settled', 'credit-memo-reconcile', 'credit_memo_reconcile'
  from credit_memo_requests q
  join invoice_line_reaudit r on r.invoice_number = q.invoice_number and r.vendor_slug = q.vendor_slug and r.classification = 'discrepancy'
  join v_invoice_line_audit_current c on c.invoice_line_id::text = r.line_id and c.audit_status = 'disputed'
  where q.request_kind = 'requested' and q.status = 'received';
  get diagnostics v_settled = row_count;

  update invoice_payment_holds h set status = 'released', released_at = now(), note = coalesce(h.note || ' ', '') || 'Request closed'
  from credit_memo_requests q
  where q.id = h.request_id and h.status in ('proposed','confirmed') and q.status <> 'sent';
  get diagnostics v_released = row_count;

  return jsonb_build_object('ok', true, 'matched', v_matched, 'receipts', v_receipts, 'lines_settled', v_settled, 'holds_released', v_released);
end $function$;

-- ---------------------------------------------------------------------------
-- 3. Alerts and proposed holds
-- ---------------------------------------------------------------------------
create or replace function public.credit_memo_alerts_raise()
returns jsonb
language plpgsql
set search_path to 'public', 'pg_temp'
as $function$
begin
  -- Only the highest stage reached: a request already 100 days old raises one alert, not three.
  insert into credit_memo_alerts (request_id, stage, sent_at)
  select q.id, case when now() >= q.sent_at + interval '14 days' then '14d_critical'
                    when now() >= q.sent_at + interval '7 days' then '7d' else '48h' end, q.sent_at
  from credit_memo_requests q
  where q.request_kind = 'requested' and q.status = 'sent' and now() >= q.sent_at + interval '48 hours'
  on conflict do nothing;

  insert into invoice_payment_holds (request_id, vendor_slug, invoice_number, reason)
  select q.id, q.vendor_slug, q.invoice_number, 'No credit memo 14 days after the request was sent ' || q.sent_at::date
  from credit_memo_alerts a join credit_memo_requests q on q.id = a.request_id and q.status = 'sent'
  where a.stage = '14d_critical'
  on conflict (request_id) do nothing;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'alert_id', a.id, 'stage', a.stage, 'vendor_slug', q.vendor_slug, 'invoice_number', q.invoice_number,
      'expected_credit', q.expected_credit, 'sent_at', q.sent_at,
      'candidate', (select r.cm_invoice_number from credit_memo_receipts r where r.matched_request_id = q.id and r.review_status = 'pending' order by r.cm_invoice_date desc limit 1),
      'hold_status', h.status,
      -- A hold can only stop a payment that has not already gone out.
      'already_released_to_pay', exists (select 1 from invoice_register_export e where e.invoice_number = q.invoice_number)
         or exists (select 1 from invoice_payment_processed p where p.invoice_number = q.invoice_number and p.vendor_slug = q.vendor_slug
                    and p.status in ('exported','paid','paid_pending_verification','paid_verified'))
         or coalesce((select i.ar_status from abc_invoices i where q.vendor_slug = 'abc-supply' and i.invoice_number = q.invoice_number), '') in ('paid','closed')
      ) order by q.vendor_slug, q.sent_at, q.invoice_number)
    from credit_memo_alerts a
    join credit_memo_requests q on q.id = a.request_id and q.status = 'sent' and q.sent_at = a.sent_at
    left join invoice_payment_holds h on h.request_id = q.id
    where a.notified_at is null), '[]'::jsonb);
end $function$;

create or replace function public.invoice_payment_hold_decide(p_request uuid, p_decision text, p_person text, p_note text default null)
returns jsonb
language plpgsql
set search_path to 'public', 'pg_temp'
as $function$
declare v_row invoice_payment_holds;
begin
  if p_decision not in ('confirmed','declined','released') or coalesce(btrim(p_person), '') = '' then
    raise exception 'A decision (confirmed, declined or released) and the name of the person are required';
  end if;
  update invoice_payment_holds
  set status = p_decision, decided_by = p_person, decided_at = now(), note = coalesce(p_note, note),
      released_at = case when p_decision = 'released' then now() end
  where request_id = p_request
    and ((p_decision in ('confirmed','declined') and status = 'proposed') or (p_decision = 'released' and status = 'confirmed'))
  returning * into v_row;
  if v_row.id is null then return jsonb_build_object('ok', false, 'error', 'no_hold_in_that_state'); end if;
  return jsonb_build_object('ok', true, 'invoice_number', v_row.invoice_number, 'vendor_slug', v_row.vendor_slug, 'status', v_row.status);
end $function$;

-- Confirmed holds leave the Tuesday QuickBooks file. Body is migration 295 plus the last condition.
CREATE OR REPLACE VIEW public.v_inv_processed_weekly AS
 WITH state AS (
         SELECT i.invoice_number,
            vv.vendor_slug,
            i.invoice_date,
            count(l.line_id) FILTER (WHERE l.is_auditable IS NOT FALSE) AS auditable_lines,
            -- mig 295: the app's rule — undecided AND a visible discrepancy
            count(*) FILTER (
              WHERE l.is_auditable IS NOT FALSE
                AND COALESCE(c.audit_status, 'pending'::text) NOT IN ('passed'::text, 'disputed'::text)
                AND (COALESCE(l.uom_mismatch, false)
                     OR l.negotiated_price IS NULL
                     OR (COALESCE(l.quantity, 0::numeric) > 0::numeric AND l.unit_price > l.negotiated_price))
            ) AS pending_lines,
            count(*) FILTER (WHERE c.audit_status = 'disputed'::text) AS disputed_lines,
            bool_or(COALESCE(l.priced_by_expired_agreement, false)) AS any_expired_agreement
           FROM v_invoice_audit_invoice i
             JOIN v_invoice_audit_invoice_vendor vv ON vv.invoice_number = i.invoice_number
             LEFT JOIN mv_invoice_audit_line l ON l.invoice_number = i.invoice_number
             LEFT JOIN v_invoice_line_audit_current c ON c.invoice_line_id::text = l.line_id::text
          WHERE COALESCE(i.is_credit_memo, false) = false
          GROUP BY i.invoice_number, vv.vendor_slug, i.invoice_date
        )
 SELECT s.invoice_number,
    s.vendor_slug,
    s.invoice_date::date AS invoice_date,
    round(COALESCE(a.ar_total_due, a.total_amount, v.total_due), 2) AS total_due,
    COALESCE(a.purchase_order_number, v.po_number, ''::text) AS po_number,
    COALESCE(NULLIF(a.raw ->> 'discountMessage'::text, ''::text), ''::text) AS discount_message,
    COALESCE(a.due_date, v.due_date) AS due_date,
    COALESCE(NULLIF(a.raw ->> 'terms'::text, ''::text), v.terms, ''::text) AS terms,
    round(COALESCE(NULLIF(a.raw ->> 'discountAmount'::text, ''::text)::numeric, 0::numeric), 2) AS discount_amount,
    'Yes'::text AS approved_to_pay,
        CASE
            WHEN (EXISTS ( SELECT 1
               FROM credit_memo_requests r
              WHERE r.invoice_number = s.invoice_number AND r.vendor_slug = s.vendor_slug AND r.status <> 'cancelled'::text)) THEN 'Credit memo requested'::text
            WHEN s.any_expired_agreement THEN 'Passed - expired agreement in force'::text
            ELSE 'Passed'::text
        END AS disposition,
    s.auditable_lines,
    s.disputed_lines
   FROM state s
     LEFT JOIN abc_invoices a ON a.invoice_number = s.invoice_number AND s.vendor_slug = 'abc-supply'::text
     LEFT JOIN vendor_invoices v ON v.invoice_number = s.invoice_number AND s.vendor_slug <> 'abc-supply'::text
  WHERE s.auditable_lines > 0 AND s.pending_lines = 0 AND COALESCE(a.ar_total_due, a.total_amount, v.total_due) > 0::numeric
    -- 295b: the app's register rule also says NOT paid (isInvoiceRegisterExportable). Once the
    -- pending rule was corrected, 46 ABC invoices the ABC AR report already shows PAID ($265K,
    -- hand-keyed into QBO long ago) and 15 already in the payment ledger fell into the set.
    -- A bill that is paid, or already went out for payment, is already in QuickBooks.
    AND COALESCE(a.ar_status, v.ar_status, '') NOT IN ('paid', 'closed')
    AND NOT (EXISTS ( SELECT 1
           FROM invoice_payment_processed p
          WHERE p.invoice_number = s.invoice_number AND p.vendor_slug = s.vendor_slug
            AND p.status IN ('exported', 'paid', 'paid_pending_verification', 'paid_verified')))
    AND NOT (EXISTS ( SELECT 1
           FROM invoice_register_export e
          WHERE e.invoice_number = s.invoice_number))
    AND NOT (EXISTS ( SELECT 1
           FROM invoice_payment_holds h
          WHERE h.invoice_number = s.invoice_number AND h.vendor_slug = s.vendor_slug AND h.status = 'confirmed'::text));

-- ---------------------------------------------------------------------------
-- Access and schedule
-- ---------------------------------------------------------------------------
revoke all on public.v_credit_memo_docs, public.v_credit_memo_claim_offsets, public.v_credit_memo_offset_totals,
  public.v_credit_memo_weekly_lines, public.v_credit_memo_exact_matches from public, anon, authenticated;
grant select on public.v_credit_memo_docs, public.v_credit_memo_claim_offsets, public.v_credit_memo_offset_totals,
  public.v_credit_memo_weekly_lines, public.v_credit_memo_exact_matches to service_role;
revoke all on function public.vendor_claim_citation(uuid, numeric), public.credit_memo_weekly_run(), public.credit_memo_alerts_raise(),
  public.invoice_payment_hold_decide(uuid, text, text, text), public.credit_memo_reconcile(), public.credit_memo_claims_sync(text)
  from public, anon, authenticated;
grant execute on function public.vendor_claim_citation(uuid, numeric), public.credit_memo_weekly_run(), public.credit_memo_alerts_raise(),
  public.invoice_payment_hold_decide(uuid, text, text, text), public.credit_memo_reconcile(), public.credit_memo_claims_sync(text)
  to service_role;

-- Tuesday 10:40 UTC (4:40 AM CST, 5:40 AM CDT): after Monday night's SRS/QXO intake and the
-- nightly ABC ingest, between two runs of job 13 (:33 and :48), and before the 6 AM CT notice.
select cron.schedule('credit-memo-weekly-run', '40 10 * * 2',
  $cron$set statement_timeout = '10min'; select public.credit_memo_weekly_run();$cron$);
