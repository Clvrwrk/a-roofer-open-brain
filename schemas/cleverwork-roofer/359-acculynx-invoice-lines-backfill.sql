-- 359 — AccuLynx invoice lines: one-time replay of archived invoice details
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
-- The 2 invoices with no archived body (texas job 049ca928-a35f-4c77-881e-2b78b19bfb54,
-- last walked 2026-11-02, unchanged, off the board) are not walk candidates, so the
-- second statement clears walked_at on any job like it. acculynx_job_walk_candidates()
-- then returns it as first_sight and the next hourly walk fetches and writes its lines.
--
-- Verify after applying, per invoice (not just a total):
--   -- every invoice with an archived body has exactly as many lines as that body has items
--   with latest as (
--     select distinct on (api_endpoint) substring(api_endpoint from '^/invoices/([^/?]+)$') invoice_id, payload
--     from acculynx_raw where resource_type = 'invoice_lines' and http_status = 200
--       and api_endpoint ~ '^/invoices/[^/?]+$' order by api_endpoint, fetched_at desc)
--   select l.invoice_id,
--          (select count(*) from jsonb_array_elements(l.payload->'sections') s,
--                  jsonb_array_elements(s->'items') i where coalesce(i->>'id','') <> '') as archived_items,
--          (select count(*) from acculynx_invoice_lines x where x.invoice_id = l.invoice_id) as stored_lines
--   from latest l
--   where (select count(*) from jsonb_array_elements(l.payload->'sections') s,
--                 jsonb_array_elements(s->'items') i where coalesce(i->>'id','') <> '')
--      <> (select count(*) from acculynx_invoice_lines x where x.invoice_id = l.invoice_id);
--   -- expect 0 rows
--   -- and, after the next hourly walk, no invoice is left without lines or an archived body:
--   select inv.id, inv.job_id from acculynx_invoices inv
--   where not exists (select 1 from acculynx_invoice_lines x where x.invoice_id = inv.id)
--     and not exists (select 1 from acculynx_raw r where r.resource_type = 'invoice_lines'
--                     and r.http_status = 200 and r.api_endpoint = '/invoices/' || inv.id);
--   -- expect 0 rows
-- Rollback (lines only exist because of this file and the sync fix):
--   update acculynx_invoice_lines set archived_at = now(), archive_reason = 'mig 359 rollback'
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

-- Queue jobs whose invoices have no archived detail body for a fresh walk (see header).
-- Only clears walked_at; nothing else on the job changes. Once the walk archives the
-- body, the condition is false, so a re-run changes nothing.
UPDATE public.acculynx_jobs aj
   SET walked_at = NULL
 WHERE aj.archived_at IS NULL
   AND aj.walked_at IS NOT NULL
   AND EXISTS (
     SELECT 1
       FROM public.acculynx_invoices inv
      WHERE inv.job_id = aj.id
        AND NOT EXISTS (
          SELECT 1 FROM public.acculynx_raw r
           WHERE r.resource_type = 'invoice_lines'
             AND r.http_status = 200
             AND r.api_endpoint = '/invoices/' || inv.id
        )
   );
