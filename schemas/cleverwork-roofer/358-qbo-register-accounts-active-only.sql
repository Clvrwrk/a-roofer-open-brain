-- 358 — QuickBooks register catalog: active accounts only
--
-- Additive and idempotent (CREATE OR REPLACE VIEW, same columns, one added filter).
--
-- Why: until 2026-12-16 the QBO mirror (integrations/bridges/quickbooks/mirror-backfill.mjs)
-- queried Account, Customer, Vendor and Class without a filter, and QuickBooks then returns
-- active rows only, so qbo_accounts held 217 accounts, all active. docs/132 changes the
-- query to `where Active in (true, false)` so the mirror keeps inactive history too.
--
-- v_qbo_register_accounts was written when every row was active. It feeds:
--   * refresh_qbo_register_views() — one qbo_registers."<name>" view per register; an
--     inactive account sharing a name with an active one would merge into that view;
--   * scripts/analytics/build_pack.py and scripts/build-cpa-bank-decision-pack.py — bank,
--     credit card and notes-payable totals summed from current_balance.
-- Filtering here gives every consumer exactly the input set it had before the change.
-- The inactive rows stay in qbo_accounts for history; nothing is deleted.
--
-- Apply BEFORE the host checkout pulls the mirror change. Rollback: re-run the view
-- definition from 189-qbo-register-views.sql (no filter); with no inactive rows mirrored
-- the two definitions return the same rows.

CREATE OR REPLACE VIEW public.v_qbo_register_accounts AS
SELECT
  a.realm_id,
  a.qbo_id              AS account_ref,
  a.name                AS account_name,
  a.fully_qualified_name,
  a.account_type,
  a.account_sub_type,
  a.classification,
  a.active,
  a.current_balance,
  CASE
    WHEN a.account_type = 'Bank' THEN 'bank'
    WHEN a.account_type = 'Credit Card' THEN 'credit_card'
    WHEN a.account_sub_type = 'LineOfCredit' THEN 'line_of_credit'
    WHEN a.account_type = 'Long Term Liability'
         AND a.account_sub_type = 'NotesPayable' THEN 'notes_payable'
    WHEN a.account_type = 'Other Current Liability'
         AND a.account_sub_type IN ('LoanPayable', 'OtherCurrentLiabilities')
         AND (
           a.name ILIKE '%loan%'
           OR a.name ILIKE '%mca%'
           OR a.name ILIKE '%loc%'
         ) THEN 'short_term_financing'
    ELSE 'other'
  END                   AS register_kind
FROM public.qbo_accounts a
WHERE a.active IS NOT FALSE
  AND (
    a.account_type IN ('Bank', 'Credit Card')
    OR a.account_sub_type = 'LineOfCredit'
    OR (a.account_type = 'Long Term Liability' AND a.account_sub_type = 'NotesPayable')
    OR (
      a.account_type = 'Other Current Liability'
      AND a.account_sub_type IN ('LoanPayable', 'OtherCurrentLiabilities')
      AND (
        a.name ILIKE '%loan%'
        OR a.name ILIKE '%mca%'
        OR a.name ILIKE '%loc%'
      )
    )
  );

COMMENT ON VIEW public.v_qbo_register_accounts IS
  'Register-eligible ACTIVE QBO GL accounts (inactive history stays in qbo_accounts, mig 358). account_name matches QBO register name 1:1. PEC-109.';
