// acculynx-sync — lib/mappers.ts (Phase 7, plan 07-05 Task 2)
//
// Explicit raw(camelCase) -> typed snake_case field maps for the six job-walk
// sub-resource tables. Mirrors resources/jobs.ts mapJob() conventions:
//   - `?? null` defaults for every mapped column
//   - explicit key list (NEVER `...raw` spread into the typed row)
//   - the untyped `raw` jsonb column always carries the full original body
//   - unknown camelCase API keys are dropped — they exist only inside `raw`
//
// Column lists are authoritative per schemas/cleverwork-roofer/169-acculynx-resource-tables-ddl.sql.
// D-14 (capture-first, map-second): these mappers project FROM the raw body that
// job-walk.ts archives to acculynx_raw BEFORE calling any of these functions.

// deno-lint-ignore-file no-explicit-any

/** Shared per-row stamping context (account_key/market/last_seen_by_api/synced_at). */
export interface MapperCtx {
  account_key: string;
  market: string;
  now: string;
  job_id?: string;
  invoice_id?: string;
}

/**
 * Normalizes a raw API date-ish value for a `timestamptz` column: AccuLynx sends `""` (empty
 * string) for several date fields on voided/incomplete records (e.g. `dueDate`/`invoiceDate` on
 * void invoices — confirmed via 07-09 live-DB probe, job 03813301-8644-4553-af7f-ee151ea2e719),
 * which Postgres rejects with "invalid input syntax for type timestamp with time zone" — the
 * `?? null` idiom used elsewhere in this file only catches null/undefined, not `""`. Use this
 * wrapper for every date/timestamp field mapped from a raw AccuLynx body.
 */
function nullableDate(value: unknown): string | null {
  if (typeof value === "string" && value.trim() === "") return null;
  return (value as string | null | undefined) ?? null;
}

/**
 * Map a raw /jobs/{id}/contacts item to acculynx_job_contacts columns.
 * id and contact_id are sourced from the API item's id / contact.id.
 */
export function mapJobContact(raw: any, ctx: MapperCtx): Record<string, unknown> {
  return {
    id: raw?.id ?? null,
    job_id: ctx.job_id ?? null,
    contact_id: raw?.contact?.id ?? raw?.contactId ?? null,
    is_primary: raw?.isPrimary ?? null,
    relation_to_primary: raw?.relationToPrimary ?? null,
    account_key: ctx.account_key,
    market: ctx.market,
    last_seen_by_api: ctx.now,
    synced_at: ctx.now,
    raw,
  };
}

/**
 * F2: the live API nests the section totals under `worksheetSectionTotals` (prod: 7,419 rows, every parsed total column
 * NULL before this fix). Read the nested value first, then the legacy top-level key; only finite numbers count.
 */
function totals(raw: any, key: string): number | null {
  for (const v of [raw?.worksheetSectionTotals?.[key], raw?.[key]]) {
    if (typeof v === "number" && Number.isFinite(v)) return v;
  }
  return null;
}

const UUIDISH = /^[0-9a-f-]{8,64}$/i;
/**
 * F2: the API path of the worksheet a financials body links (`worksheet._link`, pinned to api.acculynx.com/api/v2), or
 * `/financials/{id}/worksheet` from its id. Null when there is no worksheet.
 */
export function worksheetPath(raw: any): string | null {
  const link = raw?.worksheet?._link;
  if (typeof link === "string") {
    try {
      const u = new URL(link);
      // The link says /financial/{id}/worksheet, which answers 404 in prod (2026-11-01, 19 of 19 jobs); the documented
      // getWorksheetById is /financials/{id}/worksheet, so keep the link's id and use the plural path.
      const m = u.pathname.match(/^\/api\/v2\/financials?\/([0-9a-f-]+)\/worksheet$/i);
      return u.protocol === "https:" && u.host === "api.acculynx.com" && m ? `/financials/${m[1]}/worksheet` : null;
    } catch {
      return null;
    }
  }
  // getWorksheetById takes the financials id. Live bodies carry the same value in both places (4,972 of 4,972 on
  // 2026-12-16, docs/132); prefer the documented one and keep worksheet.id as the fallback.
  if (!raw?.worksheet) return null;
  const id = [raw?.id, raw.worksheet.id].find((v) => typeof v === "string" && UUIDISH.test(v));
  return id ? `/financials/${id}/worksheet` : null;
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown) => (typeof v === "string" && v !== "" ? v : null);
/**
 * F2: one acculynx_job_worksheet_items row per worksheet line (section, line, trade, amount); a section with no lines
 * still gets one `item_key = 'section'` row so its total is kept. A body without `sections` maps to [].
 */
export function mapWorksheetItems(raw: any, ctx: MapperCtx): Record<string, unknown>[] {
  if (!raw || !Array.isArray(raw.sections)) return [];
  const head = {
    job_id: ctx.job_id ?? str(raw.jobId),
    financial_id: str(raw.id),
    worksheet_state: str(raw.currentState),
    worksheet_total: num(raw.totalPrice),
  };
  const rows: Record<string, unknown>[] = [];
  for (const s of raw.sections) {
    if (!s || typeof s.id !== "string") continue;
    const sec = { section_id: s.id, section_type: str(s.sectionType), section_total: num(s.totalPrice) };
    const stamp = { account_key: ctx.account_key, market: ctx.market, synced_at: ctx.now };
    const items = Array.isArray(s.items) ? s.items.filter((i: any) => i && typeof i.id === "string") : [];
    if (!items.length) {
      rows.push({ ...head, ...sec, item_key: "section", item_name: null, price: null, total_price: null, parent_item_id: null, sort_order: null, trade_id: null, ...stamp });
    }
    for (const i of items) {
      rows.push({
        ...head, ...sec, item_key: i.id, item_name: str(i.itemName), price: num(i.price), total_price: num(i.totalPrice),
        parent_item_id: str(i.parentItemId), sort_order: num(i.hierarchySortOrder), trade_id: str(i.tradeId), ...stamp,
      });
    }
  }
  return rows;
}

/**
 * Map a raw /jobs/{id}/financials body to acculynx_job_financials columns (job_id PK).
 * Anchored on the KS-11 ground truth: approvedJobValue 30368.48 -> approved_job_value 30368.48,
 * balanceDue 17532.48 -> balance_due 17532.48.
 */
export function mapJobFinancials(raw: any, ctx: MapperCtx): Record<string, unknown> {
  return {
    job_id: ctx.job_id ?? null,
    approved_job_value: raw?.approvedJobValue ?? null,
    balance_due: raw?.balanceDue ?? null,
    worksheet_total: totals(raw, "worksheetTotal"),
    change_order_total: totals(raw, "changeOrderTotal"),
    insurance_claim_total: totals(raw, "insuranceClaimTotal"),
    upgrade_total: totals(raw, "upgradeTotal"),
    discount_total: totals(raw, "discountTotal"),
    supplement_total: totals(raw, "supplementTotal"),
    work_not_doing_total: totals(raw, "workNotDoingTotal"),
    amendments: raw?.amendments ?? null,
    account_key: ctx.account_key,
    market: ctx.market,
    last_seen_by_api: ctx.now,
    synced_at: ctx.now,
    raw,
  };
}

/** Map a raw /jobs/{id}/insurance body to acculynx_job_insurance columns (job_id PK). */
export function mapJobInsurance(raw: any, ctx: MapperCtx): Record<string, unknown> {
  return {
    job_id: ctx.job_id ?? null,
    insurance_company_id: raw?.insuranceCompany?.id ?? null,
    insurance_company_name: raw?.insuranceCompany?.name ?? null,
    custom_insurance_company_name: raw?.customInsuranceCompanyName ?? null,
    damage_location: raw?.damageLocation ?? null,
    date_of_loss: nullableDate(raw?.dateOfLoss),
    claim_filed: raw?.claimFiled ?? null,
    claim_filed_date: nullableDate(raw?.claimFiledDate),
    claim_number: raw?.claimNumber ?? null,
    has_paperwork: raw?.hasPaperwork ?? null,
    account_key: ctx.account_key,
    market: ctx.market,
    last_seen_by_api: ctx.now,
    synced_at: ctx.now,
    raw,
  };
}

/** Map a raw /jobs/{id}/milestone-history item to acculynx_job_milestone_history columns.
 *  `id` is intentionally omitted: the LIVE column is `bigint GENERATED ALWAYS AS IDENTITY`
 *  (confirmed via information_schema against prod rnhmvcpsvtqjlffpsayu, 07-09 live-DB probe —
 *  this differs from the 169 migration file's plain `bigint primary key`, an example of the
 *  CLAUDE.md "verify against the live DB, not migration files" lesson). Postgres rejects any
 *  explicit non-DEFAULT value for a GENERATED ALWAYS column. Dedup instead relies on the
 *  existing natural unique index (job_id, milestone_name, milestone_date).
 *
 *  Real-field-first, invented-name fallback (07-09 live-fix, second bug in the same field):
 *  the real AccuLynx milestone-history item shape is `{date, name}` (confirmed live via
 *  acculynx_raw payload for job 7993f5eb-...), not the originally-assumed `{milestoneDate,
 *  milestoneName}` -- the exact "design-time-assumed vs. real API field name" mismatch
 *  documented in 07-08's webhook topic-routing fix. `name`/`date` are read first; the
 *  original assumed names are kept as harmless fallbacks in case another AccuLynx surface
 *  ever really does send the invented shape. */
export function mapMilestoneHistoryItem(raw: any, ctx: MapperCtx): Record<string, unknown> {
  return {
    job_id: ctx.job_id ?? null,
    milestone_name: raw?.name ?? raw?.milestoneName ?? null,
    // milestone_date is NOT NULL at the DB level; no `""` case has been observed for this
    // field (unlike invoice_date/dueDate), so it is left as `?? null` deliberately (no
    // nullableDate wrap) — if AccuLynx ever sends "" here, the NOT NULL constraint should
    // fail loudly via recordWalkError() rather than have this mapper silently invent a null
    // value for a required column.
    milestone_date: raw?.date ?? raw?.milestoneDate ?? null,
    account_key: ctx.account_key,
    market: ctx.market,
    last_seen_by_api: ctx.now,
    synced_at: ctx.now,
  };
}

/** Map a raw /jobs/{id}/invoices list item (invoice header stub) to acculynx_invoices columns. */
export function mapInvoiceHeader(raw: any, ctx: MapperCtx): Record<string, unknown> {
  return {
    id: raw?.id ?? null,
    job_id: ctx.job_id ?? null,
    invoice_number: raw?.invoiceNumber ?? null,
    invoice_sequence: raw?.invoiceSequence ?? null,
    invoice_name: raw?.invoiceName ?? null,
    // invoice_date is timestamptz (nullable) -> normalize AccuLynx's `""` on void invoices.
    invoice_date: nullableDate(raw?.invoiceDate),
    // due_date is `text` at the DB level (confirmed live, 07-09 probe) -- "" passes through
    // fine as a text value; no normalization needed/applied here.
    due_date: raw?.dueDate ?? null,
    current_invoice_state: raw?.currentInvoiceState ?? null,
    total_price: raw?.totalPrice ?? null,
    balance_due: raw?.balanceDue ?? null,
    created_date: nullableDate(raw?.createdDate),
    sort_index: raw?.sortIndex ?? null,
    account_key: ctx.account_key,
    market: ctx.market,
    last_seen_by_api: ctx.now,
    synced_at: ctx.now,
    raw,
  };
}

/**
 * acculynx_invoice_lines rows for a GET /invoices/{invoiceId} body. getInvoiceById nests line items under
 * `sections[].items` (there is no top-level lineItems/items); the section id and `invoiceWorkSheetSectionType` are
 * carried onto each line. Confirmed on 2,751 archived live items, 2026-12-16 (docs/132). Items without an id are
 * skipped: id is the primary key.
 */
export function invoiceLineRows(detail: any, ctx: MapperCtx): Record<string, unknown>[] {
  const sections = Array.isArray(detail?.sections) ? detail.sections : [];
  return sections.flatMap((section: any) =>
    (Array.isArray(section?.items) ? section.items : [])
      .filter((item: any) => typeof item?.id === "string" && item.id !== "")
      .map((item: any) => ({
        ...mapInvoiceLine(item, ctx),
        section_id: section?.id ?? null,
        // Live bodies spell it invoiceWorkSheetSectionType (2,538 of 2,538 sections, 2026-12-16); the API
        // reference spells it invoiceWorksheetSectionType. Accept both.
        section_type: section?.invoiceWorkSheetSectionType ?? section?.invoiceWorksheetSectionType ?? null,
      }))
  );
}

/** Map a raw /invoices/{invoiceId} line item to acculynx_invoice_lines columns. */
export function mapInvoiceLine(raw: any, ctx: MapperCtx): Record<string, unknown> {
  return {
    id: raw?.id ?? null,
    invoice_id: ctx.invoice_id ?? null,
    section_id: raw?.sectionId ?? null,
    section_type: raw?.sectionType ?? null,
    item_name: raw?.itemName ?? null,
    price: raw?.price ?? null,
    total_price: raw?.totalPrice ?? null,
    hierarchy_sort_order: raw?.hierarchySortOrder ?? null,
    reference_type: raw?.referenceType ?? null,
    account_key: ctx.account_key,
    market: ctx.market,
    last_seen_by_api: ctx.now,
    synced_at: ctx.now,
    raw,
  };
}
