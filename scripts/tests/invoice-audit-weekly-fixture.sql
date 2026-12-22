-- Minimal schema for invoice-audit-weekly.sql. Columns and types match prod for what 355 reads.
create extension if not exists pgcrypto;
do $$ begin create role anon; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated; exception when duplicate_object then null; end $$;
do $$ begin create role service_role; exception when duplicate_object then null; end $$;
create schema extensions; create schema cron;
create table cron.job (jobname text primary key, schedule text, command text);
create function cron.schedule(n text, s text, c text) returns bigint language sql as
  $$insert into cron.job values (n, s, c) on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command; select 1::bigint$$;

create table vendors (id uuid primary key default gen_random_uuid(), slug text unique);
create table office (id uuid primary key default gen_random_uuid(), name text);
create table vendor_branches (id uuid primary key default gen_random_uuid(), vendor_id uuid, pricing_territory_office_id uuid);
create table abc_invoices (invoice_number text primary key, invoice_date timestamptz, total_amount numeric, is_credit_memo boolean default false,
  original_invoice_reference text, purchase_order_number text, ar_status text, ar_total_due numeric, due_date date, raw jsonb default '{}');
create table abc_invoice_lines (id uuid primary key default gen_random_uuid(), invoice_number text, item_number text, item_description text,
  quantity numeric, uom text default 'EA', price_per_uom numeric, extended_price numeric);
create table abc_price_agreements (id int primary key, agreement_number text, effective_date date, expiry_date date);
create table vendor_invoices (id uuid primary key default gen_random_uuid(), vendor_id uuid, vendor_branch_id uuid, invoice_number text, doc_type text default 'invoice',
  invoice_date date, due_date date, po_number text, terms text, sub_total numeric, total_due numeric, ar_status text, raw jsonb default '{}');
create table vendor_invoice_lines (id uuid primary key default gen_random_uuid(), invoice_id uuid, invoice_number text, item_number text, item_description text,
  ship_qty numeric, price_uom text default 'EA', price_per_uom numeric, extended_price numeric);
create table price_agreements (id uuid primary key default gen_random_uuid(), vendor_id uuid, vendor_branch_id uuid, agreement_number text,
  effective_date date, expiry_date date, is_active boolean default true, renewal_mode text default 'evergreen');
create table price_agreement_items (id uuid primary key default gen_random_uuid(), agreement_id uuid, raw_item_number text, raw_description_normalized text,
  negotiated_price numeric, price_uom text default 'EA');
create table mv_invoice_pricing_office (invoice_number text, office_id uuid);

-- The pricing engine is out of scope here: agreed prices are given directly.
create table priced_line (line_id uuid primary key, negotiated_price numeric, uom_mismatch boolean default false, negotiated_agreement_id int);
create view v_invoice_audit_line as
  select l.id as line_id, l.invoice_number, l.item_number, l.item_description, l.quantity, l.uom, l.price_per_uom as unit_price, l.extended_price,
         p.negotiated_price, round((l.price_per_uom - p.negotiated_price) * abs(l.quantity), 2) as variance_ext, p.uom_mismatch, p.negotiated_agreement_id,
         true as is_auditable, false as priced_by_expired_agreement
  from abc_invoice_lines l join priced_line p on p.line_id = l.id
  union all
  select l.id, l.invoice_number, l.item_number, l.item_description, l.ship_qty, l.price_uom, l.price_per_uom, l.extended_price,
         p.negotiated_price, round((l.price_per_uom - p.negotiated_price) * abs(l.ship_qty), 2), p.uom_mismatch, null, true, false
  from vendor_invoice_lines l join priced_line p on p.line_id = l.id;
create view mv_invoice_audit_line as select * from v_invoice_audit_line;
create view v_invoice_audit_invoice as
  select invoice_number, invoice_date, is_credit_memo from abc_invoices
  union all select invoice_number, invoice_date, total_due < 0 from vendor_invoices;
create view v_invoice_audit_invoice_vendor as
  select invoice_number, 'abc-supply'::text as vendor_slug from abc_invoices
  union all select i.invoice_number, v.slug from vendor_invoices i join vendors v on v.id = i.vendor_id;

create table credit_memo_requests (id uuid primary key default gen_random_uuid(), invoice_number text not null, status text not null default 'draft',
  expected_credit numeric not null default 0, line_count int not null default 0, packet jsonb not null default '{}', assigned_to text not null default 'Lucinda',
  approved_by text, approved_at timestamptz, sent_by text, sent_at timestamptz, received_by text, received_at timestamptz, external_credit_memo_number text,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  request_kind text not null default 'requested', vendor_slug text not null default 'abc-supply', unique (vendor_slug, invoice_number, request_kind));
create table credit_memo_receipts (cm_invoice_number text primary key, vendor_slug text not null default 'abc-supply', cm_total numeric, cm_invoice_date date,
  matched_request_id uuid references credit_memo_requests(id), original_invoice_number text, expected_credit numeric, match_state text not null,
  review_status text not null default 'pending', reviewed_by text, reviewed_at timestamptz, review_note text, created_at timestamptz not null default now());
create table invoice_line_reaudit (id bigint generated always as identity primary key, run_label text not null, invoice_number text not null, line_id text,
  item_number text, item_description text, quantity numeric, uom text, invoiced_price numeric, office_id uuid, office_name text, agreement_id text,
  agreement_number text, agreement_effective date, agreement_expiry date, match_method text, office_price numeric, variance_ext numeric,
  classification text not null check (classification in ('discrepancy','valid','no_price','uom_review','engine_resolved')),
  created_at timestamptz not null default now(), reviewed_by text, reviewed_at timestamptz, vendor_slug text not null default 'abc-supply',
  unique (run_label, invoice_number, line_id));
create table invoice_line_audit (id uuid primary key default gen_random_uuid(), invoice_line_id uuid, invoice_number text not null, item_number text,
  audit_status text not null check (audit_status in ('passed','pending','disputed')), decision text, approved_by text not null, approval_note text,
  source text not null check (source in ('auto_match','manual','backfill','credit-memo-reconcile','pipeline_v2')),
  decided_at timestamptz not null default clock_timestamp(), decided_by text, created_at timestamptz not null default now(), vendor_slug text not null default 'abc-supply');
create view v_invoice_line_audit_current as select distinct on (invoice_line_id) * from invoice_line_audit order by invoice_line_id, decided_at desc, created_at desc;
create table dashboard_action_log (id uuid primary key default gen_random_uuid(), work_key text not null, department text not null, workflow text not null,
  action_type text not null, decision text, actor_id text not null, actor_type text not null, actor_display_name text, payload jsonb not null default '{}',
  source_table text, source_pk text);
create table invoice_register_export (invoice_number text primary key);
create table invoice_payment_processed (invoice_number text, vendor_slug text, status text);
