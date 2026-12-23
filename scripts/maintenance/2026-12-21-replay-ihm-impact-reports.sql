-- One-off, re-runnable: project IHM impact reports that never reached ihm_impact_reports.
-- Run only after the fixed ihm-webhook-receiver is deployed, and only with Chris's go-ahead.
--
-- Cause: the receiver used ON CONFLICT (recon_marker_report_id) against a PARTIAL unique
-- index, which Postgres rejects. Before Oct 2026 the error was ignored and the raw row was
-- marked processed with no typed row (21 rows). Since then the raw row stays unprocessed
-- (2 rows), which holds the HailRecon light red. Same field mapping as the receiver.
-- For each report id, the finished version (with a PDF or URL) wins over a queued notice.
BEGIN;

WITH src AS (
  SELECT DISTINCT ON ((r.payload->>'reconMarkerReport_id'))
         r.id AS raw_id, r.payload,
         CASE WHEN jsonb_typeof(r.payload->'reportPdf') = 'object' THEN length(r.payload->'reportPdf'->>'data')
              WHEN jsonb_typeof(r.payload->'reportPdf') = 'string' THEN length(r.payload->>'reportPdf')
              ELSE 0 END AS pdf_len
    FROM public.ihm_webhook_raw r
   WHERE r.webhook_type = 'impact_report' AND r.verified
     AND NOT EXISTS (SELECT 1 FROM public.ihm_impact_reports i WHERE i.raw_id = r.id)
     AND NOT EXISTS (SELECT 1 FROM public.ihm_impact_reports i
                      WHERE i.recon_marker_report_id = (r.payload->>'reconMarkerReport_id')::bigint)
   ORDER BY (r.payload->>'reconMarkerReport_id'),
            (r.payload ? 'reportPdf' OR r.payload ? 'reportUrl' OR r.payload ? 'report_url') DESC,
            r.received_at DESC
)
INSERT INTO public.ihm_impact_reports
  (raw_id, recon_marker_id, recon_marker_report_id, user_email, user_name, street, city, state, zip_code,
   lat, lng, report_url, marker_status, locked, report_pdf_len, has_pdf, external_key, payload)
SELECT raw_id, (payload->>'reconMarker_id')::int, (payload->>'reconMarkerReport_id')::bigint,
       payload->>'userEmail', payload->>'userName', payload->>'street', payload->>'city', payload->>'state', payload->>'zipCode',
       (payload->>'lat')::numeric, (payload->>'long')::numeric, coalesce(payload->>'reportUrl', payload->>'report_url'),
       payload->>'markerStatus', (payload->>'locked')::timestamptz, pdf_len, pdf_len > 0, payload->>'externalKey',
       payload - 'reportPdf'
  FROM src;

UPDATE public.ihm_webhook_raw r SET processed = true
 WHERE r.webhook_type = 'impact_report' AND r.verified AND NOT r.processed
   AND EXISTS (SELECT 1 FROM public.ihm_impact_reports i
                WHERE i.recon_marker_report_id = (r.payload->>'reconMarkerReport_id')::bigint);

COMMIT;

-- Applied to production 2026-12-21 15:20 UTC: 15 typed rows inserted (one per report id;
-- queued and finished webhooks share an id), raw 177701 and 178095 marked processed.
-- After the run every verified impact_report raw row has a typed row.
