// Impact-report projection.
//
// ihm_impact_reports has a PARTIAL unique index on recon_marker_report_id
// (WHERE recon_marker_report_id IS NOT NULL). PostgREST's upsert sends
// ON CONFLICT (recon_marker_report_id) without that predicate, which Postgres
// rejects ("no unique or exclusion constraint matching the ON CONFLICT
// specification"), so every impact report failed to project. Read first, then
// insert or update, instead of relying on ON CONFLICT.
//
// IHM sends two webhooks per report: a "queued" notification (no PDF, no URL)
// and then the finished report (reportPdf and/or reportUrl). The finished
// report must replace the queued row; a late or repeated queued notification
// must never overwrite a finished one.

export type ImpactRow = Record<string, unknown> & { recon_marker_report_id?: unknown; has_pdf?: boolean; report_url?: unknown };

export function isFinishedReport(row: ImpactRow): boolean {
  return row.has_pdf === true || (typeof row.report_url === "string" && row.report_url.length > 0);
}

/** Pure: what to do with an incoming row given the existing row (if any). */
export function impactWriteAction(existing: ImpactRow | null, incoming: ImpactRow): "insert" | "update" | "skip" {
  if (!existing) return "insert";
  if (isFinishedReport(incoming)) return "update";
  return "skip";
}

// deno-lint-ignore no-explicit-any
export async function writeImpactReport(sb: any, row: ImpactRow): Promise<"insert" | "update" | "skip"> {
  const reportId = row.recon_marker_report_id;
  let existing: ImpactRow | null = null;
  if (reportId !== undefined && reportId !== null) {
    const { data, error } = await sb.from("ihm_impact_reports")
      .select("id,has_pdf,report_url").eq("recon_marker_report_id", reportId).limit(1).maybeSingle();
    if (error) throw new Error("impact_report_lookup_failed");
    existing = data ?? null;
  }
  const action = impactWriteAction(existing, row);
  if (action === "insert") await sb.from("ihm_impact_reports").insert(row).throwOnError();
  if (action === "update") await sb.from("ihm_impact_reports").update(row).eq("recon_marker_report_id", reportId).throwOnError();
  return action;
}
