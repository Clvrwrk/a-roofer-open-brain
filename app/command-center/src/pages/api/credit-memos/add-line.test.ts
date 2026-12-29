import { beforeEach, describe, expect, it, vi } from "vitest";
const { createClient } = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock("@lib/supabase.server", () => ({ createServerSupabaseClient: createClient }));
vi.mock("@lib/invoice-audit", () => ({ invalidateInvoiceAuditSummaryCache: vi.fn() }));
vi.mock("@lib/access-control", () => ({
  actorCanAccessDepartment: () => true,
  hasPermission: () => true,
  buildUnauthorizedResponse: () => new Response(null, { status: 401 }),
}));
import { POST } from "./add-line";

type Row = Record<string, any>;
let db: Record<string, Row[]>;
let failing: Set<string>;

// Just enough of the PostgREST builder to run the real filters over in-memory rows.
function from(table: string) {
  let result = db[table] ?? [];
  let written: Row[] | null = null;
  let patch: Row | null = null;
  const settle = () => {
    if (failing.has(table)) return { data: null, error: { message: `${table} unavailable` } };
    if (patch) result.forEach((r) => Object.assign(r, patch));
    return { data: written ?? result, error: null };
  };
  const api: any = {
    select: () => api,
    order: () => api,
    limit: (n: number) => { result = result.slice(0, n); return api; },
    eq: (c: string, v: any) => { result = result.filter((r) => r[c] === v); return api; },
    in: (c: string, v: any[]) => { result = result.filter((r) => v.includes(r[c])); return api; },
    not: (c: string, _op: string, v: any) => { result = result.filter((r) => r[c] !== v); return api; },
    update: (p: Row) => { patch = p; return api; },
    insert: (r: Row) => { written = [{ id: 900, ...r }]; (db[table] ??= []).push(written[0]); return api; },
    single: async () => { const s = settle(); return { ...s, data: s.data?.[0] ?? null }; },
    maybeSingle: async () => { const s = settle(); return { ...s, data: s.data?.[0] ?? null }; },
    then: (ok: any, bad: any) => Promise.resolve(settle()).then(ok, bad),
  };
  return api;
}

const agreement = (id: string, over: Row = {}): Row => ({
  id, vendor_id: "srs-id", vendor_branch_id: "b-wichita", agreement_number: "BOOK-1", is_active: true,
  effective_date: "2026-06-23", expiry_date: "2026-07-23", renewal_mode: "evergreen", ...over,
});
const item = (agreementId: string, over: Row = {}): Row => ({
  agreement_id: agreementId, raw_item_number: "CAPS", raw_description_normalized: "plastic caps, 1\"",
  negotiated_price: 19.75, price_uom: "BX", ...over,
});

function seedSrs() {
  db = {
    mv_invoice_audit_line: [{ line_id: "L1", invoice_number: "INV-1", item_number: "CAPS", item_description: "Plastic Caps, 1\"", quantity: 2, uom: "BX", unit_price: 29.25, negotiated_price: 19.75, variance_ext: 19, uom_mismatch: false, negotiated_agreement_id: null }],
    v_invoice_audit_invoice_vendor: [{ invoice_number: "INV-1", vendor_slug: "srs" }],
    vendor_invoices: [{ id: "vi-1", invoice_number: "INV-1", doc_type: "invoice", vendor_id: "srs-id", vendor_branch_id: "b-wichita", invoice_date: "2026-08-20" }],
    vendor_invoice_lines: [{ id: "L1", invoice_id: "vi-1", item_number: "CAPS", item_description: "Plastic Caps, 1\"", price_uom: "BX" }],
    vendor_branches: [
      { id: "b-wichita", pricing_territory_office_id: "o-wichita" },
      { id: "b-dallas", pricing_territory_office_id: "o-dallas" },
    ],
    office: [{ id: "o-wichita", name: "Wichita, KS" }, { id: "o-dallas", name: "Richardson, TX" }],
    price_agreements: [agreement("a-1")],
    price_agreement_items: [item("a-1")],
  };
}

const addLine = async (invoiceNumber = "INV-1", lineId = "L1") => {
  const request = new Request("https://example.test/api/credit-memos/add-line", { method: "POST", body: JSON.stringify({ invoiceNumber, lineId }) });
  const response = await POST({ request, locals: { actor: { displayName: "Reviewer" } } } as any);
  return { response, claim: db.invoice_line_reaudit?.[0] };
};

beforeEach(() => {
  failing = new Set();
  seedSrs();
  createClient.mockReturnValue({ client: { from }, config: { missing: [] } });
});

describe("credit-memo claim citation for vendor_invoices vendors", () => {
  it("records the office and agreement on a new SRS claim line", async () => {
    const { response, claim } = await addLine();
    expect(response.status).toBe(200);
    expect(claim).toMatchObject({
      vendor_slug: "srs", office_id: "o-wichita", office_name: "Wichita, KS", agreement_id: "a-1",
      agreement_number: "BOOK-1", agreement_effective: "2026-06-23", agreement_expiry: "2026-07-23",
    });
  });

  it("records them when it refreshes a line that is already in the run", async () => {
    db.invoice_line_reaudit = [{ id: 5, run_label: "audit_ui", invoice_number: "INV-1", vendor_slug: "srs", line_id: "L1", office_id: null, agreement_id: null, classification: "no_price" }];
    const { claim } = await addLine();
    expect(db.invoice_line_reaudit).toHaveLength(1);
    expect(claim).toMatchObject({ id: 5, classification: "discrepancy", office_id: "o-wichita", agreement_id: "a-1" });
  });

  it("matches on the description when the agreement has no such item number", async () => {
    db.price_agreement_items = [item("a-1", { raw_item_number: "OTHER" })];
    expect((await addLine()).claim).toMatchObject({ agreement_id: "a-1" });
  });

  it.each([
    ["belongs to another office", [agreement("a-1", { vendor_branch_id: "b-dallas" })], [item("a-1")]],
    ["is inactive", [agreement("a-1", { is_active: false })], [item("a-1")]],
    ["starts after the invoice date", [agreement("a-1", { effective_date: "2026-11-02" })], [item("a-1")]],
    ["lapsed under renewal_mode=expires", [agreement("a-1", { renewal_mode: "expires" })], [item("a-1")]],
    ["has a different price", [agreement("a-1")], [item("a-1", { negotiated_price: 18 })]],
    ["prices another unit", [agreement("a-1")], [item("a-1", { price_uom: "EA" })]],
    ["was superseded for this item", [agreement("a-1"), agreement("a-2", { effective_date: "2026-08-01" })], [item("a-1"), item("a-2", { negotiated_price: 21 })]],
  ])("saves the office but cites no agreement when the only candidate %s", async (_why, agreements, items) => {
    db.price_agreements = agreements;
    db.price_agreement_items = items;
    const { response, claim } = await addLine();
    expect(response.status).toBe(200);
    expect(claim).toMatchObject({ office_id: "o-wichita", agreement_id: null, agreement_number: null });
  });

  it("keeps the older version when the newer one does not price the item", async () => {
    db.price_agreements = [agreement("a-1"), agreement("a-2", { effective_date: "2026-08-01" })];
    expect((await addLine()).claim).toMatchObject({ agreement_id: "a-1" });
  });

  it("still saves the claim when the lookup fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    failing.add("price_agreements");
    const { response, claim } = await addLine();
    expect(response.status).toBe(200);
    expect(claim).toMatchObject({ office_id: null, agreement_id: null });
    expect(log).toHaveBeenCalled();
  });
});

describe("credit-memo claim citation for ABC", () => {
  it("still comes from the ABC office map and agreement table", async () => {
    db = {
      mv_invoice_audit_line: [{ line_id: "L2", invoice_number: "INV-2", item_number: "X", item_description: "X", quantity: 1, uom: "EA", unit_price: 12, negotiated_price: 10, variance_ext: 2, uom_mismatch: false, negotiated_agreement_id: 42 }],
      v_invoice_audit_invoice_vendor: [{ invoice_number: "INV-2", vendor_slug: "abc-supply" }],
      abc_invoices: [{ invoice_number: "INV-2", is_credit_memo: false }],
      mv_invoice_pricing_office: [{ invoice_number: "INV-2", office_id: "o-dallas" }],
      office: [{ id: "o-dallas", name: "Richardson, TX" }],
      abc_price_agreements: [{ id: 42, agreement_number: "ABC-42", effective_date: "2026-01-01", expiry_date: null }],
    };
    expect((await addLine("INV-2", "L2")).claim).toMatchObject({ office_id: "o-dallas", agreement_id: "42", agreement_number: "ABC-42" });
  });
});
