// Stand-in for QuickBooks and Supabase, loaded with `node --import` by qbo-full-check.test.mjs.
// Every record here is made up. State is one JSON file ($QBO_FAKE_STATE), so a second run of
// the real script sees what the first one saved. Nothing leaves this process.
import { readFileSync, writeFileSync } from "node:fs";

const file = process.env.QBO_FAKE_STATE;
const load = () => JSON.parse(readFileSync(file, "utf8"));
const save = (s) => writeFileSync(file, JSON.stringify(s));
const json = (body, status = 200, headers = {}) =>
  new Response(body === null ? null : JSON.stringify(body), { status, headers });

const matches = (row, key, test) => {
  const [op, ...rest] = test.split(".");
  const value = rest.join(".");
  if (op === "eq") return String(row[key]) === value;
  if (op === "is") return value === "null" && row[key] == null;
  if (op === "lt") return row[key] != null && row[key] < value;
  throw new Error(`fake Supabase: filter ${test} not supported`);
};

function quickbooks(url, state) {
  const path = url.pathname.split("/").slice(4).join("/");
  if (path.startsWith("companyinfo")) return json({ CompanyInfo: { Id: "1", CompanyName: "Pro Exteriors (test)" } });
  if (path === "cdc") return json({ CDCResponse: [{ QueryResponse: [{}] }] });
  if (path === "query") {
    const sql = url.searchParams.get("query");
    state.queries.push(sql);
    const [, entity] = sql.match(/from (\w+)/i);
    const start = Number(sql.match(/startposition (\d+)/i)[1]);
    const size = Number(sql.match(/maxresults (\d+)/i)[1]);
    const ids = (state.quickbooks[entity] || []).slice(start - 1, start - 1 + size);
    const rows = ids.map((Id) => ({ Id, DisplayName: `Test ${Id}`, DocNumber: Id, MetaData: {} }));
    return json({ QueryResponse: rows.length ? { [entity]: rows } : {} });
  }
  return json({ Header: {}, Rows: {} });
}

function supabase(url, init, state) {
  const name = url.pathname.split("/rest/v1/")[1];
  const method = (init.method || "GET").toUpperCase();
  if (name.startsWith("rpc/")) {
    const body = JSON.parse(init.body || "{}");
    if (name !== "rpc/qbo_mark_missing") return json(0);
    // Same rule as public.qbo_mark_missing in migration 348.
    let flagged = 0;
    for (const row of Object.values(state.tables[body.p_table] || {})) {
      if (row.realm_id === body.p_realm && row.missing_since == null && (row.last_seen_at || row.fetched_at) < body.p_run_started) {
        row.missing_since = new Date().toISOString();
        flagged += 1;
      }
    }
    return json(flagged);
  }
  const table = (state.tables[name] ||= {});
  if (method === "POST") {
    const keys = (url.searchParams.get("on_conflict") || "id").split(",");
    for (const row of [].concat(JSON.parse(init.body))) {
      const id = keys.map((k) => row[k]).join("|");
      table[id] = { ...table[id], ...row };
    }
    return json(null, 201);
  }
  const rows = Object.values(table).filter((row) =>
    [...url.searchParams].every(([k, v]) => ["select", "limit", "order"].includes(k) || matches(row, k, v)),
  );
  if (method === "HEAD") return json(null, 200, { "content-range": `0-0/${rows.length}` });
  return json(rows);
}

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(String(input));
  if (url.hostname === "oauth.platform.intuit.com") return json({ access_token: "test", refresh_token: "test" });
  const state = load();
  let res;
  if (url.hostname === "quickbooks.api.intuit.com") {
    if ((init.method || "GET") !== "GET") throw new Error("the check tried to change QuickBooks");
    res = quickbooks(url, state);
  } else if (url.hostname === "supabase.test") {
    res = supabase(url, init, state);
  } else {
    throw new Error(`unexpected request to ${url.hostname}`);
  }
  save(state);
  return res;
};
