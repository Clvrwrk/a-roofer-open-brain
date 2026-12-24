import { test } from "node:test";
import assert from "node:assert/strict";
import { checkAtRiskColumn, checkDeployDrift, checkReceivedCredits, createReader, latestMain, publicAssetExists } from "../lib-site-sweep-checks.mjs";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const collect = () => {
  const findings = [];
  return { findings, add: (severity, area, message) => findings.push({ severity, area, message }) };
};
const invoice = (invoice_number, at_risk, credit_memo_amount) => ({ invoice_number, at_risk, credit_memo_amount });

/** `invoices` maps an invoice number to its view row, or to { error }. */
function reader({ received = [], receivedCount, disputed = [], invoices = {}, errors = {} }) {
  const paths = [];
  const q = async (path) => {
    paths.push(path);
    const table = path.split("?")[0];
    if (errors[table]) return { error: errors[table] };
    if (table === "credit_memo_requests") return { count: receivedCount ?? received.length, rows: received.map((n) => ({ invoice_number: n })) };
    if (table === "v_invoice_line_audit_current") return { count: disputed.length, rows: disputed.map((n) => ({ invoice_number: n })) };
    const row = invoices[decodeURIComponent(path.match(/invoice_number=eq\.([^&]+)/)?.[1] ?? "")];
    if (row?.error) return row;
    return { count: row ? 1 : 0, rows: row ? [row] : [] };
  };
  return { q, paths };
}

test("received credits: reads only their invoices, once each, never the whole view", async () => {
  const { q, paths } = reader({ received: ["A", "B", "A"], invoices: { A: invoice("A", 0, 5), B: invoice("B", 0, 7) } });
  const { findings, add } = collect();
  await checkReceivedCredits(q, add);
  assert.deepEqual(findings, []);
  const viewReads = paths.filter((p) => p.startsWith("v_invoice_audit_invoice"));
  assert.equal(viewReads.length, 2);
  assert.ok(viewReads.every((p) => p.includes("invoice_number=eq.")));
});

test("received credits: names an invoice whose credit did not settle the lines", async () => {
  const { q } = reader({ received: ["A", "B"], invoices: { A: invoice("A", "0.00", "5.00"), B: invoice("B", "100.96", "0.00") } });
  const { findings, add } = collect();
  await checkReceivedCredits(q, add);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].severity, "error");
  assert.match(findings[0].message, /^1 received credit memo\(s\) still counted as money owed.*B \$100\.96/);
});

test("received credits: one failed read is an error and does not hide the others", async () => {
  const { q } = reader({ received: ["A", "B"], invoices: { A: { error: "500 statement timeout" }, B: invoice("B", 3, 0) } });
  const { findings, add } = collect();
  await checkReceivedCredits(q, add);
  assert.deepEqual(findings.map((f) => f.severity), ["error", "error"]);
  assert.match(findings[0].message, /failed for 1 invoice\(s\).*A: 500 statement timeout/);
  assert.match(findings[1].message, /B \$3/);
});

test("received credits: a failed or truncated list is an error", async () => {
  for (const options of [{ errors: { credit_memo_requests: "503" } }, { received: ["A"], receivedCount: 501, invoices: { A: invoice("A", 0, 5) } }]) {
    const { findings, add } = collect();
    await checkReceivedCredits(reader(options).q, add);
    assert.equal(findings.length, 1);
    assert.equal(findings[0].severity, "error");
  }
});

test("received credits: recovered money reading $0 on every invoice is an error", async () => {
  const { q } = reader({ received: ["A"], invoices: { A: invoice("A", 0, 0) } });
  const { findings, add } = collect();
  await checkReceivedCredits(q, add);
  assert.match(findings[0].message, /credit_memo_amount is \$0/);
});

test("at_risk column: stops at the first non-zero invoice", async () => {
  const { q, paths } = reader({ disputed: ["A", "B", "C"], invoices: { A: invoice("A", 0, 0), B: invoice("B", 9, 0), C: invoice("C", 9, 0) } });
  const { findings, add } = collect();
  await checkAtRiskColumn(q, add);
  assert.deepEqual(findings, []);
  assert.equal(paths.length, 3);
});

test("at_risk column: all zero is dead, unreadable is a failed check, no disputes is quiet", async () => {
  const run = async (options) => {
    const { findings, add } = collect();
    await checkAtRiskColumn(reader(options).q, add);
    return findings;
  };
  assert.match((await run({ disputed: ["A"], invoices: { A: invoice("A", 0, 0) } }))[0].message, /structurally dead/);
  assert.match((await run({ disputed: ["A"], invoices: { A: { error: "500" } } }))[0].message, /check failed/);
  assert.match((await run({ errors: { v_invoice_line_audit_current: "500" } }))[0].message, /check failed/);
  assert.deepEqual(await run({}), []);
});

test("reader: returns the exact count, and an error for a refused or failed request", async () => {
  const make = (fetchImpl) => createReader({ url: "https://db.example", key: "k", fetchImpl });
  const ok = await make(async () => new Response('[{"a":1}]', { status: 206, headers: { "content-range": "0-0/12" } }))("t", 1);
  assert.deepEqual(ok, { count: 12, rows: [{ a: 1 }] });
  assert.match((await make(async () => new Response("57014 timeout", { status: 500 }))("t")).error, /^500 57014/);
  assert.match((await make(async () => { throw new Error("offline"); })("t")).error, /offline/);
});

test("latestMain: fetches before it reads the ref", () => {
  const calls = [];
  const main = latestMain("/repo", (_cmd, args) => { calls.push(args[0]); return Buffer.from(args[0] === "rev-parse" ? "abcdef1234\n" : ""); });
  assert.deepEqual(calls, ["fetch", "rev-parse"]);
  assert.deepEqual(main, { head: "abcdef1234" });
});

test("latestMain: a failed fetch never falls back to the stale ref or leaks git output", () => {
  const main = latestMain("/repo", () => { throw Object.assign(new Error("fatal: https://user:secret@host"), { status: 128 }); });
  assert.deepEqual(main, { error: "git exited 128" });
});

test("deploy drift: warns on a mismatch or a skipped check, and is quiet on a match", () => {
  const run = (commit, main) => { const { findings, add } = collect(); checkDeployDrift(commit, main, add); return findings; };
  assert.deepEqual(run("abcdef1", { head: "abcdef1234" }), []);
  assert.match(run("1111111", { head: "abcdef1234" })[0].message, /deploy drift/);
  assert.match(run("abcdef1", { error: "git exited 128" })[0].message, /skipped/);
  assert.match(run("", { head: "abcdef1234" })[0].message, /skipped/);
});

test("a link to a file in public/ is a real target; a missing file or a path escape is not", () => {
  const pub = mkdtempSync(join(tmpdir(), "sweep-public-"));
  mkdirSync(join(pub, "logo"));
  writeFileSync(join(pub, "logo", "favicon-16.png"), "");
  assert.equal(publicAssetExists(pub, "/logo/favicon-16.png"), true);
  assert.equal(publicAssetExists(pub, "/logo/favicon-16.png?v=2#x"), true);
  assert.equal(publicAssetExists(pub, "/logo/favicon-99.png"), false);
  assert.equal(publicAssetExists(pub, "/logo"), false);
  assert.equal(publicAssetExists(pub, "/../etc/passwd"), false);
  assert.equal(publicAssetExists(pub, "/"), false);
});
