/**
 * Network-bound checks for scripts/site-quality-sweep.mjs (docs/92), kept apart from
 * the runner so they can be tested without a repo walk, a network, or a database.
 *
 * Rule for every check here: a check that could not run says so. An unread answer must
 * never look like a clean one.
 */
import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";

const VIEW = "v_invoice_audit_invoice";
const RECEIVED_LIMIT = 500;
const DISPUTED_LIMIT = 500;
const DEAD_COLUMN_PROBES = 40;
const READ_CONCURRENCY = 4;

/** PostgREST reader: exact count from Content-Range, `rows` holds at most `sample` rows. */
export function createReader({ url, key, fetchImpl = fetch }) {
  const base = `${url}/rest/v1/`;
  const headers = { apikey: key, authorization: `Bearer ${key}`, accept: "application/json" };
  return async (path, sample = 0) => {
    try {
      const res = await fetchImpl(base + path, {
        headers: { ...headers, prefer: "count=exact", range: `0-${Math.max(sample - 1, 0)}` },
      });
      if (!res.ok) return { error: `${res.status} ${(await res.text()).slice(0, 160)}` };
      const total = Number(String(res.headers.get("content-range") || "").split("/")[1]);
      return { count: Number.isFinite(total) ? total : 0, rows: sample ? await res.json() : [] };
    } catch (e) {
      return { error: String(e) };
    }
  };
}

const distinctInvoices = (rows) => [...new Set(rows.map((r) => r.invoice_number).filter(Boolean))];

// v_invoice_audit_invoice re-prices every invoice it returns. Reading all of it runs into
// the 8 s statement_timeout; `invoice_number=eq.` is pushed down to that invoice's own rows.
// The earlier `in.(...)` list timed out too (docs/109 F16), hence one read per invoice.
const readInvoice = (q, invoiceNumber) =>
  q(`${VIEW}?invoice_number=eq.${encodeURIComponent(invoiceNumber)}&select=invoice_number,at_risk,credit_memo_amount`, 5);

async function readInvoices(q, invoiceNumbers) {
  const rows = [];
  const failures = [];
  for (let i = 0; i < invoiceNumbers.length; i += READ_CONCURRENCY) {
    const batch = invoiceNumbers.slice(i, i + READ_CONCURRENCY);
    const results = await Promise.all(batch.map((n) => readInvoice(q, n)));
    results.forEach((r, j) => {
      if (r.error) failures.push(`${batch[j]}: ${r.error}`);
      else rows.push(...r.rows);
    });
  }
  return { rows, failures };
}

/** Received credits whose claim lines never settled, and recovered money that shows as $0. */
export async function checkReceivedCredits(q, add) {
  const received = await q("credit_memo_requests?status=eq.received&select=invoice_number&order=received_at.desc", RECEIVED_LIMIT);
  if (received.error) {
    add("error", "db", `received-credit check failed: ${received.error}`);
    return;
  }
  if (received.count > received.rows.length)
    add("error", "db", `received-credit check is incomplete: read ${received.rows.length} of ${received.count} received credit memos`);

  const { rows, failures } = await readInvoices(q, distinctInvoices(received.rows));
  if (failures.length)
    add("error", "db", `received-credit check failed for ${failures.length} invoice(s) (e.g. ${failures[0]})`);

  const stranded = rows.filter((r) => Number(r.at_risk) > 0);
  if (stranded.length)
    add("error", "db", `${stranded.length} received credit memo(s) still counted as money owed — mark-received did not settle the lines (e.g. ${stranded.slice(0, 5).map((r) => `${r.invoice_number} $${r.at_risk}`).join(", ")})`);

  // Only a complete read can show that the column is $0 on every one of them.
  if (rows.length && !failures.length && rows.every((r) => !(Number(r.credit_memo_amount) > 0)))
    add("error", "db", `credit_memo_amount is $0 on all ${rows.length} invoice(s) with a received credit memo — recovered money is invisible`);
}

/** at_risk reading $0 while disputed lines exist: $0 looks like success. Stops at the first non-zero. */
export async function checkAtRiskColumn(q, add) {
  const disputed = await q("v_invoice_line_audit_current?audit_status=eq.disputed&select=invoice_number&order=decided_at.desc", DISPUTED_LIMIT);
  if (disputed.error) {
    add("error", "db", `at_risk column check failed: ${disputed.error}`);
    return;
  }
  const invoices = distinctInvoices(disputed.rows).slice(0, DEAD_COLUMN_PROBES);
  if (!invoices.length) return;
  const failures = [];
  for (const n of invoices) {
    const r = await readInvoice(q, n);
    if (r.error) failures.push(`${n}: ${r.error}`);
    else if (r.rows.some((row) => Number(row.at_risk) > 0)) return;
  }
  if (failures.length)
    add("error", "db", `at_risk column check failed: ${failures.length} of ${invoices.length} invoice reads failed (e.g. ${failures[0]})`);
  else
    add("error", "db", `at_risk is $0 on the ${invoices.length} most recently disputed invoice(s) — the column has gone structurally dead`);
}

/** Head of main as GitHub has it now. The host checkout only moves when someone pulls it. */
export function latestMain(cwd, exec = execFileSync) {
  const git = (...args) =>
    exec("git", args, {
      cwd,
      timeout: 60_000,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    }).toString().trim();
  try {
    git("fetch", "--quiet", "origin", "+refs/heads/main:refs/remotes/origin/main");
    return { head: git("rev-parse", "refs/remotes/origin/main") };
  } catch (e) {
    // git's stderr can quote the remote URL, credentials included, so it is never forwarded.
    return { error: `git exited ${e?.status ?? e?.code ?? "abnormally"}` };
  }
}

export function checkDeployDrift(buildCommit, main, add) {
  if (main.error) {
    add("warn", "live", `deploy-drift check skipped — could not fetch origin/main (${main.error})`);
    return;
  }
  if (!buildCommit) {
    add("warn", "live", "deploy-drift check skipped — /healthz reports no buildCommit");
    return;
  }
  const deployed = String(buildCommit).slice(0, 7);
  const head = main.head.slice(0, 7);
  if (deployed !== head) add("warn", "live", `deployed buildCommit ${deployed} != origin/main ${head} — deploy drift`);
}

/** True when an internal link names a file served from the app's public/ folder. */
export function publicAssetExists(publicDir, link, stat = statSync) {
  const path = String(link).split("?")[0].split("#")[0];
  if (!path.startsWith("/") || path === "/" || path.split("/").includes("..")) return false;
  try {
    return stat(join(publicDir, path)).isFile();
  } catch {
    return false;
  }
}
