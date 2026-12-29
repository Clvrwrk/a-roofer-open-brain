import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const LOADER = resolve(import.meta.dirname, "../../integrations/bridges/ingest-vendor-invoice-csv.mjs");

/** Run the real loader on a CSV against a fake PostgREST and return what it wrote. */
async function load(vendor, rows) {
  const posts = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => { body += d; });
    req.on("end", () => {
      const url = decodeURIComponent(req.url);
      let reply = [];
      if (url.includes("/vendors?")) reply = [{ id: "v1", slug: vendor }];
      else if (url.includes("/vendor_branches?")) reply = [{ id: "b-wichita", phone: "(316) 555-0100" }];
      else if (req.method === "POST") {
        const payload = JSON.parse(body || "{}");
        posts.push({ table: url.split("/v1/")[1].split("?")[0], payload });
        reply = [{ id: "row-1" }];
      }
      res.end(JSON.stringify(reply));
    });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const dir = mkdtempSync(join(tmpdir(), "vendor-csv-"));
  try {
    const cols = Object.keys(rows[0]);
    const csv = [cols, ...rows.map((r) => cols.map((c) => r[c] ?? ""))]
      .map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\n");
    const file = join(dir, "detail.csv");
    writeFileSync(file, csv);
    await promisify(execFile)(process.execPath, [LOADER, `--vendor=${vendor}`, `--file=${file}`], {
      env: { ...process.env, SUPABASE_URL: `http://127.0.0.1:${server.address().port}`, SUPABASE_SERVICE_ROLE_KEY: "fake", NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1" },
    });
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
  return (table) => posts.filter((p) => p.table === table).map((p) => p.payload);
}

const qxoHeader = {
  DOC_TYPE: "CREDIT MEMO", INVOICE_NUMBER: "CM1", ACCOUNT_NUMBER: "1", DISPLAY_INVOICE_DATE: "08/05/26",
  WAREHOUSE_ADDRESS: "WICHITA BRANCH QXO 1 MAIN ST WICHITA, KS Telephone: 316-555-0100",
  DISPLAY_SUB_TOTAL: "402.13-", DISPLAY_SALES_TAX: "24.13-", DISPLAY_RESTOCK_FEE: "80.42", DISPLAY_SHIP_COST: ".00",
  DISPLAY_TOTAL_DUE: "1,345.84-", PRODUCT_CODE_COL: "", DESC_COL: "", UM_COL: "", QTY_COL: "", NET_PRICE_COL: "", NET_AMOUNT_COL: "",
};

test("a QXO credit keeps its negative amounts, original invoice and branch", async () => {
  const wrote = await load("qxo", [
    { ...qxoHeader, DESC_COL: "Reference Invoice No.UY1" },
    { ...qxoHeader, PRODUCT_CODE_COL: "ITEM", DESC_COL: "CHANNEL", UM_COL: "PC", QTY_COL: "40-", NET_PRICE_COL: "6.9700", NET_AMOUNT_COL: "278.80-" },
  ]);
  const [invoice] = wrote("vendor_invoices");
  assert.equal(invoice.sub_total, -402.13);
  assert.equal(invoice.sales_tax, -24.13);
  assert.equal(invoice.restock_fee, 80.42);
  assert.equal(invoice.total_due, -1345.84);
  assert.equal(invoice.vendor_branch_id, "b-wichita");
  assert.equal(invoice.raw.original_invoice_number, "UY1");
  const [[line]] = wrote("vendor_invoice_lines");
  assert.equal(line.ship_qty, -40);
  assert.equal(line.extended_price, -278.8);
});

test("an unknown QXO warehouse phone leaves the branch out instead of guessing", async () => {
  const wrote = await load("qxo", [{ ...qxoHeader, WAREHOUSE_ADDRESS: "X Telephone: 770-555-0199", PRODUCT_CODE_COL: "I", QTY_COL: "1", NET_PRICE_COL: "1", NET_AMOUNT_COL: "1.00" }]);
  assert.equal("vendor_branch_id" in wrote("vendor_invoices")[0], false);
});

test("an SRS return line does not record a negative unit conversion", async () => {
  const wrote = await load("srs", [{
    DOC_TYPE: "CREDIT", INVOICE_NUMBER: "0000000001-001", ACCOUNT_NUMBER: "1", INVOICE_DATE: "12/22/26", TOTAL_DUE: "-173.33",
    DESC_COL: "SHINGLE", QTY_ORDER_COL: "-5", QTY_SHIP_COL: "-5", UM_ORDER_COL: "BD", QTY_CONVERTED_COL: "-1.67 /SQ", ITEM_UNIT_PRICE_COL: "104.00 /SQ", NET_AMOUNT_COL: "-173.33",
  }]);
  const [evidence] = wrote("vendor_item_uom_map");
  assert.ok(evidence.units_per_price_uom > 0, `got ${evidence.units_per_price_uom}`);
});
