-- Invoice audit weekly run, exact matching, alerts and proposed holds (migrations 355 and 357).
begin;
create function pg_temp.assert(ok boolean, label text) returns void language plpgsql as
$$begin if ok is distinct from true then raise exception 'FAIL: %', label; end if; end$$;
create function pg_temp.abc_line(inv text, item text, qty numeric, price numeric, agreed numeric, mismatch boolean default false) returns uuid language sql as
$$with l as (insert into abc_invoice_lines (invoice_number, item_number, item_description, quantity, price_per_uom, extended_price)
              values (inv, item, item, qty, price, qty * price) returning id),
       p as (insert into priced_line select id, agreed, mismatch, 1 from l where agreed is not null or mismatch)
  select id from l$$;
create function pg_temp.req(inv text) returns credit_memo_requests language sql as $$select * from credit_memo_requests where invoice_number = inv and request_kind = 'requested'$$;

insert into vendors (slug) values ('abc-supply'), ('srs');
insert into office (name) values ('Pensacola, FL');
insert into abc_price_agreements values (1, 'PE-1', '2026-01-01', null);
insert into abc_invoices (invoice_number, invoice_date, total_amount) values
  ('100-001', '2026-12-01', 1000), ('101-001', '2026-12-01', 1000), ('102-001', '2026-12-01', 1000), ('103-001', '2026-12-01', 1000),
  ('104-001', '2026-12-01', 1000), ('105-001', '2026-12-01', 1000), ('106-001', '2026-12-01', 1000), ('107-001', '2026-12-01', 1000);
insert into mv_invoice_pricing_office select invoice_number, (select id from office) from abc_invoices where invoice_number <> '103-001';

select pg_temp.abc_line('100-001', 'OVER', 10, 12, 10), pg_temp.abc_line('100-001', 'UNDER', 10, 9, 10);
select pg_temp.abc_line('101-001', 'NEG', -1, 12, 10), pg_temp.abc_line('101-001', 'UOM', 1, 12, null, true);
select pg_temp.abc_line('102-001', 'PARTRET', 10, 12, 10);
select pg_temp.abc_line('103-001', 'NOOFFICE', 10, 12, 10);
select pg_temp.abc_line('104-001', 'HELD', 10, 12, 10);
select pg_temp.abc_line('105-001', 'A', 10, 12, 10), pg_temp.abc_line('105-001', 'B', 5, 6, 5);
select pg_temp.abc_line('106-001', 'TOT', 10, 12, 10);
select pg_temp.abc_line('107-001', 'LATE', 10, 12, 10);
-- 4 of 10 went back at the billed price; ABC writes the reference without zero padding.
insert into abc_invoices values ('900-001', '2026-12-05', -52, true, '102-1');
select pg_temp.abc_line('900-001', 'PARTRET', -4, 12, 10);
-- A person took this one out of the vendor email.
insert into credit_memo_requests (invoice_number, packet) values ('104-001', '{"unapproved_by":"Lucinda"}');
-- SRS, cited through the vendor's own price list.
insert into vendor_branches (vendor_id, pricing_territory_office_id) select id, (select id from office) from vendors where slug = 'srs';
insert into vendor_invoices (vendor_id, vendor_branch_id, invoice_number, invoice_date, sub_total, total_due)
  select v.id, b.id, n, '2026-12-01', 100, 108 from vendors v join vendor_branches b on b.vendor_id = v.id, unnest(array['S1','S2']) n where v.slug = 'srs';
insert into vendor_invoice_lines (invoice_id, invoice_number, item_number, item_description, ship_qty, price_per_uom, extended_price)
  select id, invoice_number, case invoice_number when 'S1' then 'SI' else 'SX' end, 'Shingle', 2, 20, 40 from vendor_invoices;
insert into priced_line (line_id, negotiated_price) select id, 15 from vendor_invoice_lines;
insert into price_agreements (vendor_id, vendor_branch_id, agreement_number, effective_date)
  select vendor_id, id, 'SRS-1', d from vendor_branches, unnest(array['2026-01-01','2026-06-01']::date[]) d;
insert into price_agreement_items (agreement_id, raw_item_number, negotiated_price)
  select id, 'SI', case when effective_date = '2026-06-01' then 15 else 14 end from price_agreements;

-- QXO has no agreements at all: valid as billed, never an exception.
insert into vendors (slug) values ('qxo');
insert into vendor_invoices (vendor_id, invoice_number, invoice_date, sub_total, total_due) select id, 'Q1', '2026-12-01', 40, 43 from vendors where slug = 'qxo';
insert into vendor_invoice_lines (invoice_id, invoice_number, item_number, item_description, ship_qty, price_per_uom, extended_price)
  select id, 'Q1', 'QX', 'Membrane', 2, 20, 40 from vendor_invoices where invoice_number = 'Q1';
insert into priced_line (line_id) select id from vendor_invoice_lines where item_number = 'QX';

select credit_memo_weekly_run();
select pg_temp.assert((select audit_status = 'passed' and decision = 'valid' and approval_note like 'QXO has no price agreements%' from v_invoice_line_audit_current where item_number = 'QX'), 'QXO line passes as billed');
select pg_temp.assert((pg_temp.req('100-001')).status = 'approved' and (pg_temp.req('100-001')).expected_credit = 20 and (pg_temp.req('100-001')).line_count = 1, 'over-agreement line joins an approved request');
select pg_temp.assert((select audit_status = 'passed' and decision = 'valid' from v_invoice_line_audit_current where item_number = 'UNDER'), 'under-agreement line passes');
select pg_temp.assert(not exists (select 1 from invoice_line_audit where item_number in ('NEG','UOM','NOOFFICE','HELD','SX','PARTRET') and invoice_number <> '102-001'), 'exceptions get no decision');
select pg_temp.assert((select jsonb_array_length(exceptions) from credit_memo_weekly_runs) = 5, 'every exception is reported');
select pg_temp.assert((pg_temp.req('102-001')).expected_credit = 12, 'returned goods are netted out');
select pg_temp.assert((select quantity = 6 from invoice_line_reaudit where item_number = 'PARTRET'), 'claimed quantity excludes returns');
select pg_temp.assert((pg_temp.req('104-001')).status = 'draft', 'a person''s un-approval stands');
select pg_temp.assert((select agreement_number = 'SRS-1' and agreement_effective = '2026-06-01' from invoice_line_reaudit where item_number = 'SI'), 'SRS claim cites the version in force');
select pg_temp.assert(not exists (select 1 from credit_memo_requests where status = 'sent'), 'nothing is ever sent');

-- It compounds: a later invoice joins, and re-running changes nothing already there.
insert into abc_invoices (invoice_number, invoice_date, total_amount) values ('108-001', '2026-12-10', 500);
insert into mv_invoice_pricing_office select '108-001', id from office;
select pg_temp.abc_line('108-001', 'NEW', 1, 12, 10);
create temp table before as select id, expected_credit from credit_memo_requests;
create temp table ledger as select count(*) n from invoice_line_audit;
select credit_memo_weekly_run();
select pg_temp.assert((pg_temp.req('108-001')).status = 'approved', 'new finding joins the open request');
select pg_temp.assert(not exists (select 1 from before b join credit_memo_requests q using (id) where q.expected_credit <> b.expected_credit), 'earlier findings unchanged');
select pg_temp.assert((select count(*) from invoice_line_audit) = (select n + 1 from ledger), 're-run writes only the new decision');
select credit_memo_claims_sync('102-001');
select pg_temp.assert((pg_temp.req('102-001')).expected_credit = 12, 'the 15-minute sync keeps the netted amount');

-- Matching. Every request below has been sent by a person.
update credit_memo_requests set status = 'sent', sent_at = '2026-12-11', sent_by = 'Lucinda' where status = 'approved';
insert into abc_invoices values
  ('910-001', '2026-12-12', -21.60, true, '106-1'),   -- $20 plus tax: equals the request before tax
  ('911-001', '2026-12-12', -30, true, '105-1'),      -- credit and rebill of A and B, plus an unrelated return
  ('912-001', '2026-12-12', -50, true, '100-1'),      -- ordinary return of an unclaimed item
  ('913-001', '2026-12-12', -7, true, '107-1'),       -- touches the claimed line, wrong amount
  ('914-001', '2026-12-12', -2.20, true, null);       -- names nothing; $2.00 for the one item on 108-001
select pg_temp.abc_line('910-001', 'TOT', -10, 2, null);
select pg_temp.abc_line('911-001', 'A', -10, 12, null), pg_temp.abc_line('911-001', 'A', 10, 10, null),
       pg_temp.abc_line('911-001', 'B', -5, 6, null), pg_temp.abc_line('911-001', 'B', 5, 5, null), pg_temp.abc_line('911-001', 'Z', -1, 5, null);
select pg_temp.abc_line('912-001', 'UNDER', -1, 9, null);
select pg_temp.abc_line('913-001', 'LATE', -10, 12, null), pg_temp.abc_line('913-001', 'LATE', 10, 11.3, null);
select pg_temp.abc_line('914-001', 'NEW', -1, 2, null);
-- A leftover from the old closest-by-amount linking, and a review a person already made.
insert into credit_memo_receipts (cm_invoice_number, match_state, matched_request_id) values ('912-001', 'amount_mismatch', (pg_temp.req('107-001')).id);
insert into credit_memo_receipts (cm_invoice_number, match_state, review_status, reviewed_at) values ('913-001', 'amount_mismatch', 'rerequest', now());
select credit_memo_reconcile();
select pg_temp.assert((pg_temp.req('106-001')).status = 'received' and (pg_temp.req('106-001')).packet->>'match_basis' = 'invoice_total', 'pre-tax total matches');
select pg_temp.assert((pg_temp.req('105-001')).status = 'received' and (pg_temp.req('105-001')).packet->>'match_basis' = 'invoice_lines', 'price corrections match line by line');
select pg_temp.assert((pg_temp.req('108-001')).status = 'received' and (pg_temp.req('108-001')).packet->>'match_basis' = 'amount_items', 'unnamed memo matches on unique amount and items');
select pg_temp.assert((pg_temp.req('100-001')).status = 'sent' and (pg_temp.req('107-001')).status = 'sent' and (pg_temp.req('102-001')).status = 'sent', 'inexact credits never close a request');
select pg_temp.assert((select match_state = 'no_open_request' and review_status = 'none' and matched_request_id is null from credit_memo_receipts where cm_invoice_number = '912-001'), 'ordinary return is recorded, not queued');
select pg_temp.assert((select review_status = 'rerequest' from credit_memo_receipts where cm_invoice_number = '913-001'), 'a person''s review is not rewritten');
select pg_temp.assert((select bool_and(audit_status = 'passed' and decision = 'credit-received') from v_invoice_line_audit_current where invoice_number = '105-001'), 'claimed lines settle on receipt');
delete from credit_memo_receipts where cm_invoice_number = '913-001';
select credit_memo_reconcile();
select pg_temp.assert((select review_status = 'pending' from credit_memo_receipts where cm_invoice_number = '913-001'), 'wrong amount on a claimed line waits for a person');
select pg_temp.assert(not (credit_memo_reconcile()->'receipts' ? 'abc-supply:amount_mismatch'), 'reconcile is idempotent');

-- Alerts, measured from the send.
update credit_memo_requests set sent_at = now() - interval '47 hours' where invoice_number = '100-001';
update credit_memo_requests set sent_at = now() - interval '8 days' where invoice_number = '102-001';
update credit_memo_requests set sent_at = now() - interval '15 days' where invoice_number = '107-001';
update credit_memo_requests set sent_at = now() - interval '1 hour' where invoice_number = 'S1';
create temp table a as select * from jsonb_to_recordset(credit_memo_alerts_raise()) as x(alert_id uuid, stage text, invoice_number text, hold_status text, candidate text);
select pg_temp.assert((select array_agg(invoice_number || ' ' || stage order by invoice_number) from a) = array['102-001 7d','107-001 14d_critical'], 'one alert per request at its highest stage');
select pg_temp.assert((select hold_status = 'proposed' and candidate = '913-001' from a where invoice_number = '107-001'), '14 days proposes a hold and names the near miss');
select pg_temp.assert((select count(*) from invoice_payment_holds) = 1, 'only 14 days proposes a hold');
update credit_memo_alerts set notified_at = now();
select pg_temp.assert(credit_memo_alerts_raise() = '[]'::jsonb, 'a delivered alert does not repeat');
update credit_memo_requests set sent_at = now() - interval '49 hours' where invoice_number = '100-001';
select pg_temp.assert(credit_memo_alerts_raise()->0->>'stage' = '48h', '48 hour stage');

-- A hold takes effect only when a named person confirms it.
select pg_temp.assert(exists (select 1 from v_inv_processed_weekly where invoice_number = '107-001'), 'proposed hold does not stop payment');
do $$ begin perform invoice_payment_hold_decide((select id from credit_memo_requests where invoice_number = '107-001'), 'confirmed', ' '); raise exception 'FAIL: hold without a name';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; end $$;
select invoice_payment_hold_decide((pg_temp.req('107-001')).id, 'confirmed', 'Lucinda');
select pg_temp.assert(not exists (select 1 from v_inv_processed_weekly where invoice_number = '107-001'), 'confirmed hold leaves the payment file');
update credit_memo_requests set status = 'received' where invoice_number = '107-001';
select credit_memo_reconcile();
select pg_temp.assert((select status = 'released' from invoice_payment_holds), 'the credit releases the hold');
select pg_temp.assert(not has_function_privilege('anon', 'credit_memo_weekly_run()', 'execute') and not has_table_privilege('authenticated', 'invoice_payment_holds', 'select'), 'service role only');
select 'PASS: invoice audit weekly run, matching, alerts, holds';
rollback;
