#!/usr/bin/env node
// Credit memo notices to accounting (docs/133). Daily, from scripts/site-sweep.sh.
//   Tuesday   the vendor requests are ready to verify and send
//   any day   sent requests with no credit memo after 48 h, 7 d and 14 d (critical)
// The database decides what is due and remembers what was delivered; this only posts it. A failed
// post leaves the notice undelivered, so the next run sends it.
//
//   node scripts/credit-memo-alerts.mjs --dry-run   # print the messages, post and record nothing
import { pathToFileURL } from "node:url";

// #accounting-credit-memos, by id (Chris, 2026-12-22). Not read from the environment: the agent
// host's SLACK_ACCOUNTING_CREDIT_MEMOS_CHANNEL_ID points at #all-pe-command-center.
const CHANNEL = "C0BD4EW4RU4";
const SITE = "https://cc.proexteriorsus.net";
const VENDOR = { "abc-supply": "ABC Supply", srs: "SRS Distribution", qxo: "QXO" };
const STAGE = {
  "14d_critical": { title: ":rotating_light: *CRITICAL: no credit memo after 14 days*", order: 0 },
  "7d": { title: ":warning: *No credit memo after 7 days*", order: 1 },
  "48h": { title: "*No credit memo after 48 hours*", order: 2 },
};
const money = (n) => `$${Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const name = (slug) => VENDOR[slug] ?? slug;

// One message per stage and vendor, so a backlog reads as one alert.
export function alertMessages(alerts, listMax = 15) {
  const groups = new Map();
  for (const a of alerts) {
    const key = `${a.stage}|${a.vendor_slug}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(a);
  }
  return [...groups.values()]
    .sort((x, y) => STAGE[x[0].stage].order - STAGE[y[0].stage].order || x[0].vendor_slug.localeCompare(y[0].vendor_slug))
    .map((rows) => {
      const { stage, vendor_slug } = rows[0];
      const total = rows.reduce((sum, r) => sum + Number(r.expected_credit), 0);
      const lines = [`${STAGE[stage].title}`, `${name(vendor_slug)}: ${rows.length} request${rows.length === 1 ? "" : "s"}, ${money(total)}`];
      for (const r of [...rows].sort((x, y) => y.expected_credit - x.expected_credit).slice(0, listMax)) {
        const near = r.candidate ? ` (credit ${r.candidate} arrived for a different amount)` : "";
        lines.push(`• ${r.invoice_number}: ${money(r.expected_credit)}, sent ${String(r.sent_at).slice(0, 10)}${near}`);
      }
      if (rows.length > listMax) lines.push(`• and ${rows.length - listMax} more`);
      if (stage === "14d_critical") {
        const open = rows.filter((r) => r.hold_status === "proposed" && !r.already_released_to_pay).length;
        const paid = rows.filter((r) => r.already_released_to_pay).length;
        if (open) lines.push(`Proposed: hold payment on ${open} original invoice${open === 1 ? "" : "s"} until the credit arrives. No hold is in place until a person in accounting confirms it.`);
        if (paid) lines.push(`${paid} original invoice${paid === 1 ? " has" : "s have"} already gone out for payment, so a hold cannot stop ${paid === 1 ? "it" : "them"}.`);
      }
      lines.push(`<${SITE}/accounting/credit-memos/sent?vendor=${encodeURIComponent(vendor_slug)}|Open sent requests>`);
      return { text: lines.join("\n"), alertIds: rows.map((r) => r.alert_id) };
    });
}

export function weeklyMessage(run) {
  const open = Object.entries(run.summary?.open_requests ?? {}).sort();
  if (!open.length) return null;
  return [
    "*Credit memo requests are ready to verify and send*",
    ...open.map(([slug, v]) => `• ${name(slug)}: ${v.invoices} invoice${v.invoices === 1 ? "" : "s"}, ${money(v.credit)}: <${SITE}/accounting/credit-memos/weekly?vendor=${encodeURIComponent(slug)}|open request>`),
    ...(run.exceptions?.length ? [`${run.exceptions.length} line${run.exceptions.length === 1 ? "" : "s"} could not be decided automatically and ${run.exceptions.length === 1 ? "is" : "are"} still in Invoice Audit.`] : []),
    "Mark each request sent after it goes out. New findings keep adding to it until then.",
  ].join("\n");
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: KEY } = process.env;
  const token = (process.env.CASEY_MORGAN_BOT_TOKEN || process.env.SLACK_BOT_TOKEN || "").trim();
  if (!SUPABASE_URL || !KEY) throw new Error("missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY");
  if (!token && !dryRun) throw new Error("missing CASEY_MORGAN_BOT_TOKEN / SLACK_BOT_TOKEN");

  const sb = async (path, init = {}) => {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
      ...init,
      headers: { apikey: KEY, authorization: `Bearer ${KEY}`, "content-type": "application/json", ...init.headers },
    });
    if (!res.ok) throw new Error(`${path.split("?")[0]}: ${res.status} ${await res.text()}`);
    const body = await res.text();
    return body ? JSON.parse(body) : null;
  };
  const delivered = (table, ids) => sb(`${table}?id=in.(${ids.join(",")})`, {
    method: "PATCH", headers: { prefer: "return=minimal" }, body: JSON.stringify({ notified_at: new Date().toISOString() }),
  });
  const post = async (text) => {
    if (dryRun) return console.log(`${text}\n`);
    const res = await fetch("https://slack.com/api/chat.postMessage", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({ channel: CHANNEL, text, unfurl_links: false }),
    });
    const body = await res.json();
    if (!body.ok) throw new Error(`slack: ${body.error}`);
  };

  const runs = await sb("credit_memo_weekly_runs?select=id,summary,exceptions&notified_at=is.null&order=started_at.desc");
  if (runs.length) {
    const text = weeklyMessage(runs[0]);
    if (text) await post(text);
    if (!dryRun) await delivered("credit_memo_weekly_runs", runs.map((r) => r.id));
  }
  const messages = alertMessages(await sb("rpc/credit_memo_alerts_raise", { method: "POST", body: "{}" }));
  for (const m of messages) {
    await post(m.text);
    if (!dryRun) await delivered("credit_memo_alerts", m.alertIds);
  }
  console.log(`credit-memo-alerts: ${runs.length ? "weekly notice, " : ""}${messages.length} alert message(s)${dryRun ? " (dry run)" : ""}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(`credit-memo-alerts: ${error.message}`); process.exit(1); });
}
