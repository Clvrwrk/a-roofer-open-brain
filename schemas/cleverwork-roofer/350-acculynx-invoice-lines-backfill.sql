-- 350 — AccuLynx invoice lines: one-time replay of archived invoice details
--
-- Additive and idempotent: INSERT ... ON CONFLICT (id) DO NOTHING. Nothing is updated or
-- deleted, and a second run inserts nothing.
--
-- Why (docs/132, 2026-12-16): the sync read invoice line items from a top-level
-- `lineItems` field that getInvoiceById never returns; items live under
-- `sections[].items`. acculynx_invoice_lines therefore held 0 rows for 2,084 invoices.
-- The edge-function fix only writes lines for invoices it fetches again, and an
-- unchanged, already-walked job is not walked again (321-acculynx-job-walk-candidates),
-- so existing invoices would stay without lines. Every invoice detail the sync fetched
-- is archived in acculynx_raw (resource_type 'invoice_lines'); this replays the latest
-- successful body per invoice through the same mapping as lib/mappers.ts invoiceLineRows():
--   id, invoice_id, section_id, section_type (invoiceWorkSheetSectionType, the live
--   spelling, or invoiceWorksheetSectionType, the documented one), item_name, price,
--   total_price, hierarchy_sort_order, reference_type, raw = the item, account_key and
--   market from the invoice header.
--
-- Dry run against prod, 2026-12-16: 6,051 rows for 2,082 of 2,084 invoices (2 have no
-- archived body and fill on their next walk); item ids unique; no row lacks an account
-- or a section type. Section totals equal the invoice header on 1,797 invoices; the
-- other 285 differ at the section level in AccuLynx itself, which is what the
-- reconciliation views (179, 181) are there to surface.
--
-- Verify after applying:
--   select count(*), count(distinct invoice_id) from acculynx_invoice_lines;  -- >= 6,051 / 2,082
-- Rollback (lines only exist because of this file and the sync fix):
--   update acculynx_invoice_lines set archived_at = now(), archive_reason = 'mig 350 rollback'
--   where archive_reason is null;   -- archive, never delete (hard rule 1)

WITH latest AS (
  SELECT DISTINCT ON (api_endpoint)
    substring(api_endpoint FROM '^/invoices/([^/?]+)$') AS invoice_id,
    payload,
    fetched_at
  FROM public.acculynx_raw
  WHERE resource_type = 'invoice_lines'
    AND http_status = 200
    AND api_endpoint ~ '^/invoices/[^/?]+$'
  ORDER BY api_endpoint, fetched_at DESC
)
INSERT INTO public.acculynx_invoice_lines (
  id, invoice_id, section_id, section_type, item_name, price, total_price,
  hierarchy_sort_order, reference_type, raw, account_key, market,
  last_seen_by_api, synced_at
)
SELECT
  i ->> 'id',
  l.invoice_id,
  s ->> 'id',
  coalesce(s ->> 'invoiceWorkSheetSectionType', s ->> 'invoiceWorksheetSectionType'),
  i ->> 'itemName',
  (i ->> 'price')::numeric,
  (i ->> 'totalPrice')::numeric,
  (i ->> 'hierarchySortOrder')::int,
  i ->> 'referenceType',
  i,
  inv.account_key,
  inv.market,
  l.fetched_at,
  now()
FROM latest l
JOIN public.acculynx_invoices inv ON inv.id = l.invoice_id
CROSS JOIN LATERAL jsonb_array_elements(
  CASE WHEN jsonb_typeof(l.payload -> 'sections') = 'array' THEN l.payload -> 'sections' ELSE '[]'::jsonb END
) s
CROSS JOIN LATERAL jsonb_array_elements(
  CASE WHEN jsonb_typeof(s -> 'items') = 'array' THEN s -> 'items' ELSE '[]'::jsonb END
) i
WHERE coalesce(i ->> 'id', '') <> ''
ON CONFLICT (id) DO NOTHING;
