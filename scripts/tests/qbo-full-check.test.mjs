// The nightly QuickBooks full check, end to end: the real script against made-up records.
// PEC-1180 / BOS-02: the mirror must hold exactly the ids QuickBooks returns, and a record
// removed in QuickBooks must be gone from the current list after one run.
// Run: node --test scripts/tests/qbo-full-check.test.mjs
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const ROOT = resolve(fileURLToPath(import.meta.url), "../../..");
const SCRIPT = "integrations/bridges/quickbooks/mirror-backfill.mjs";
const FAKE = join(ROOT, "scripts/tests/fixtures/qbo-fake-services.mjs");
const REALM = "test-realm";
const ENTITIES = { Invoice: "qbo_invoices", Bill: "qbo_bills", Vendor: "qbo_vendors" };
const ids = (prefix, n) => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`);

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "qbo-check-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "state.json");
  const read = () => JSON.parse(readFileSync(file, "utf8"));
  const write = (s) => writeFileSync(file, JSON.stringify(s));
  write({ quickbooks: { Invoice: ids("I", 250), Bill: ids("B", 120), Vendor: ids("V", 101) }, tables: {}, queries: [] });
  const check = (root = ROOT) =>
    run(process.execPath, ["--import", FAKE, join(root, SCRIPT), "--mode=thursday", "--only=invoices,bills,vendors"], {
      cwd: root,
      env: {
        PATH: process.env.PATH, HOME: dir, QBO_FAKE_STATE: file,
        SUPABASE_URL: "https://supabase.test", SUPABASE_SERVICE_ROLE_KEY: "test",
        QUICKBOOKS_PROD_CLIENT_ID: "test", QUICKBOOKS_PROD_CLIENT_SECRET: "test",
        QUICKBOOKS_PROD_REFRESH_TOKEN: "test", QUICKBOOKS_PROD_REALM_ID: REALM,
        QUICKBOOKS_ACCESS_MODE: "read_only", QUICKBOOKS_WRITE_ENABLED: "false",
      },
    });
  // What v_qbo_*_current shows.
  const current = (table) =>
    Object.values(read().tables[table] || {}).filter((r) => r.missing_since == null && r.qbo_deleted_at == null);
  return { dir, read, write, check, current };
}

function assertSameIds(env) {
  for (const [entity, table] of Object.entries(ENTITIES)) {
    const wanted = new Set(env.read().quickbooks[entity]);
    const held = new Set(env.current(table).map((r) => r.qbo_id));
    assert.deepEqual([...wanted].filter((id) => !held.has(id)), [], `${entity}: missing ids`);
    assert.deepEqual([...held].filter((id) => !wanted.has(id)), [], `${entity}: extra ids`);
  }
}

test("the mirror holds exactly the ids QuickBooks returns, and each row says when it was confirmed", async (t) => {
  const env = setup(t);
  const before = new Date().toISOString();
  await env.check();
  assertSameIds(env);
  for (const table of Object.values(ENTITIES)) {
    for (const row of env.current(table)) assert.ok(row.last_seen_at >= before, `${table} ${row.qbo_id} not confirmed`);
  }
});

test("a record removed in QuickBooks is gone after one run, kept for history, and back if it returns", async (t) => {
  const env = setup(t);
  await env.check();
  const all = env.read().quickbooks.Invoice;

  env.write({ ...env.read(), quickbooks: { ...env.read().quickbooks, Invoice: all.filter((id) => id !== "I57") } });
  await env.check();
  assertSameIds(env);
  assert.ok(env.read().tables.qbo_invoices[`${REALM}|I57`].missing_since, "the removed row is kept, marked missing");

  env.write({ ...env.read(), quickbooks: { ...env.read().quickbooks, Invoice: all } });
  await env.check();
  assertSameIds(env);
});

test("a broken QuickBooks answer does not empty the list", async (t) => {
  const env = setup(t);
  await env.check();
  env.write({ ...env.read(), quickbooks: { Invoice: ["I1"], Bill: [], Vendor: [] } });
  await env.check();
  assert.equal(env.current("qbo_invoices").length, 250);
  assert.equal(env.current("qbo_bills").length, 120);
  assert.equal(env.current("qbo_vendors").length, 101);
});

test("the check still runs from a linked checkout", async (t) => {
  const env = setup(t);
  const link = join(env.dir, "checkout");
  symlinkSync(ROOT, link);
  const { stdout } = await env.check(link);
  assert.match(stdout, /company_gate=OK/);
  assertSameIds(env);
});
