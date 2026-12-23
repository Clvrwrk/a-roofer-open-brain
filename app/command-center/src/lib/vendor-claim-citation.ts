// Office + agreement behind a non-ABC claim line (SRS and every vendor_invoices vendor).
//
// mv_invoice_audit_line prices these lines from price_agreements but carries no agreement
// id for them (`NULL::integer AS negotiated_agreement_id`, migration 279), and the ABC
// office map has no rows for their invoices. Without this lookup a claim line becomes
// money with no citation — the defect migration 248 backfilled once by hand.
//
// Same rules as the view's vendor arm: same PE pricing office, active, effective by the
// invoice date, lapsed only when renewal_mode is `expires`, and superseded only by a newer
// version that prices the same item. One extra rule: the agreement must explain the price
// the engine used. When nothing does, the agreement stays null and the daily sweep reports
// it; a guessed citation would be worse. The view's third match arm (colour key) lives in a
// SQL function, so lines matched only that way are left uncited too.

export interface VendorClaimCitation {
  officeId: string | null;
  officeName: string | null;
  agreementId: string | null;
  agreementNumber: string | null;
  agreementEffective: string | null;
  agreementExpiry: string | null;
}

const NONE: VendorClaimCitation = {
  officeId: null, officeName: null, agreementId: null,
  agreementNumber: null, agreementEffective: null, agreementExpiry: null,
};

const day = (v: unknown): string | null => (v ? String(v).slice(0, 10) : null);
const cents4 = (v: unknown): number => Math.round(Number(v) * 10_000);

async function rows(query: PromiseLike<{ data: unknown; error?: { message: string } | null }>): Promise<any[]> {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data as any[] | null) ?? [];
}

export async function resolveVendorClaimCitation(
  client: any,
  line: { lineId: string; negotiatedPrice: number | string },
): Promise<VendorClaimCitation> {
  const [src] = await rows(client.from("vendor_invoice_lines").select("invoice_id, item_number, item_description, price_uom").eq("id", line.lineId).limit(1));
  if (!src) return NONE;
  // By id, not by invoice number: invoice numbers are not unique across vendors (docs/87).
  const [invoice] = await rows(client.from("vendor_invoices").select("vendor_id, vendor_branch_id, invoice_date").eq("id", src.invoice_id).limit(1));
  if (!invoice?.vendor_branch_id) return NONE;
  const [branch] = await rows(client.from("vendor_branches").select("pricing_territory_office_id").eq("id", invoice.vendor_branch_id).limit(1));
  const officeId: string | null = branch?.pricing_territory_office_id ?? null;
  if (!officeId) return NONE;

  const [offices, branches] = await Promise.all([
    rows(client.from("office").select("name").eq("id", officeId).limit(1)),
    rows(client.from("vendor_branches").select("id").eq("pricing_territory_office_id", officeId)),
  ]);
  const officeOnly: VendorClaimCitation = { ...NONE, officeId, officeName: offices[0]?.name ?? null };

  const invoiceDate = day(invoice.invoice_date);
  const agreements = (await rows(
    client.from("price_agreements")
      .select("id, agreement_number, effective_date, expiry_date, renewal_mode")
      .eq("vendor_id", invoice.vendor_id)
      .in("vendor_branch_id", branches.map((b) => b.id))
      .not("is_active", "is", false),
  )).filter((a) => {
    const effective = day(a.effective_date);
    const expiry = day(a.expiry_date);
    if (!invoiceDate) return true;
    if (effective && effective > invoiceDate) return false;
    return !(a.renewal_mode === "expires" && expiry && expiry < invoiceDate);
  });
  if (!agreements.length) return officeOnly;

  // Two plain equality reads: descriptions hold commas and quotes that would break an or() filter.
  const ids = agreements.map((a) => a.id);
  const itemsWhere = (column: string, value: string | null) =>
    value
      ? rows(client.from("price_agreement_items").select("agreement_id, negotiated_price, price_uom").in("agreement_id", ids).eq(column, value))
      : Promise.resolve([]);
  const [byNumber, byDescription] = await Promise.all([
    itemsWhere("raw_item_number", src.item_number ?? null),
    itemsWhere("raw_description_normalized", src.item_description ? String(src.item_description).toLowerCase() : null),
  ]);
  const matches = [...byNumber.map((i) => ({ ...i, rank: 1 })), ...byDescription.map((i) => ({ ...i, rank: 2 }))];

  const pricesItem = new Set(matches.map((m) => m.agreement_id));
  const versionKey = (a: any) => a.agreement_number ?? `PA-${a.id}`;
  const inForce = agreements.filter((a) => pricesItem.has(a.id) && !agreements.some((b) =>
    pricesItem.has(b.id) && versionKey(b) === versionKey(a) &&
    day(b.effective_date) !== null && day(a.effective_date) !== null && day(b.effective_date)! > day(a.effective_date)!));

  const [best] = inForce
    .flatMap((agreement) => matches
      .filter((m) => m.agreement_id === agreement.id
        && (m.price_uom ?? null) === (src.price_uom ?? null)
        && cents4(m.negotiated_price) === cents4(line.negotiatedPrice))
      .map((m) => ({ agreement, rank: m.rank })))
    .sort((x, y) => x.rank - y.rank || (day(y.agreement.effective_date) ?? "").localeCompare(day(x.agreement.effective_date) ?? ""));
  if (!best) return officeOnly;

  return {
    ...officeOnly,
    agreementId: String(best.agreement.id),
    agreementNumber: best.agreement.agreement_number ?? null,
    agreementEffective: day(best.agreement.effective_date),
    agreementExpiry: day(best.agreement.expiry_date),
  };
}
