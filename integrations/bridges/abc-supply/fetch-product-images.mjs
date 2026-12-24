#!/usr/bin/env node
// fetch-product-images.mjs — fetch ABC product images and store them in the public product-images
// bucket for the price-list image chip (Chris). Source = abc_product_catalog.images[0].href
// (the ABC image endpoint). Default scope = the GPA item set; --all = the price-seed set
// (v_price_seed_item); --purchased = every item number on an ABC invoice line. --limit=N caps the run;
// --dry-run reports the scope and stops before calling ABC.
// Idempotent (skips items that already have image_storage_path unless --force).

import { existsSync, readFileSync } from "node:fs";
// Process environment first (`op run`, the agent host); a repo-root .env fills any gaps.
const ENV = new URL("../../../.env", import.meta.url);
const env = {};
if (existsSync(ENV)) for (const l of readFileSync(ENV, "utf8").split("\n")) { const m = l.match(/^([A-Z0-9_]+)=(.*)$/); if (m) env[m[1]] = m[2].trim(); }
Object.assign(env, process.env);
const args = new Set(process.argv.slice(2));
const ALL = args.has("--all"), FORCE = args.has("--force"), PURCHASED = args.has("--purchased");
const LIMIT = Number([...args].find((a) => a.startsWith("--limit="))?.split("=")[1]) || Infinity;

const SB = (env.PUBLIC_SUPABASE_URL || env.SUPABASE_URL).replace(/\/$/, "");
const KEY = env.SUPABASE_SERVICE_ROLE_KEY;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };
const AUTH = env.ABC_SUPPLY_AUTH_BASE_URL || "https://auth.partners.abcsupply.com/oauth2/ausvvp0xuwGKLenYy357";
const CLIENT_ID = env.ABC_SUPPLY_CLIENT_ID, CLIENT_SECRET = env.ABC_SUPPLY_CLIENT_SECRET;

async function abcToken() {
  const r = await fetch(`${AUTH}/v1/token`, {
    method: "POST",
    headers: { Authorization: `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString("base64")}`, "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ grant_type: "client_credentials", scope: "product.read" }),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error("token failed " + r.status);
  return j.access_token;
}

// items in scope with an image href and no stored image yet.
async function getJson(path) {
  const r = await fetch(`${SB}/rest/v1/${path}`, { headers: H });
  if (!r.ok) throw new Error(`Supabase read failed ${r.status}: ${path.slice(0, 80)}`);
  return r.json();
}
// PostgREST caps a read at 1000 rows, so page on a stable order.
async function itemNumbers(source, order) {
  const out = new Set();
  for (let offset = 0; ; offset += 1000) {
    const rows = await getJson(`${source}?select=item_number&item_number=not.is.null&order=${order}&limit=1000&offset=${offset}`);
    for (const r of rows) out.add(r.item_number);
    if (rows.length < 1000) return [...out];
  }
}
const scope = PURCHASED ? "purchased" : ALL ? "all" : "gpa";
const numbers = PURCHASED ? await itemNumbers("abc_invoice_lines", "item_number")
  : await itemNumbers(ALL ? "v_price_seed_item" : "frequently_ordered_import", "item_number");
const items = [];
for (let i = 0; i < numbers.length; i += 100) {
  const list = numbers.slice(i, i + 100).map((n) => `"${n}"`).join(",");
  items.push(...await getJson(`abc_product_catalog?select=item_number,images,image_storage_path&images=not.is.null&item_number=in.(${encodeURIComponent(list)})`));
}
const todo = items.filter((i) => Array.isArray(i.images) && i.images[0]?.href && (FORCE || !i.image_storage_path)).slice(0, LIMIT);
console.log(`scope=${scope} · ${items.length} items, ${todo.length} to fetch`);

if (args.has("--dry-run")) process.exit(0);
if (!CLIENT_ID || !CLIENT_SECRET) throw new Error("ABC_SUPPLY_CLIENT_ID / ABC_SUPPLY_CLIENT_SECRET are not set");

const token = await abcToken();
let ok = 0, miss = 0;
const reasons = {};
const fail = (item, why) => { miss++; reasons[why] = (reasons[why] || 0) + 1; console.log(`  miss ${item}: ${why}`); };
// Four workers share one iterator, so each item is taken once.
const queue = todo.values();
const worker = async () => { for (const it of queue) {
  const href = it.images[0].href;
  try {
    const img = await fetch(href, { headers: { Authorization: `Bearer ${token}`, Accept: "image/png,*/*" } });
    if (!img.ok) { fail(it.item_number, `abc ${img.status}`); continue; }
    const buf = Buffer.from(await img.arrayBuffer());
    if (buf.length < 100) { fail(it.item_number, "empty image"); continue; }
    const ct = img.headers.get("content-type") || "image/png";
    if (!ct.startsWith("image/")) { fail(it.item_number, `not an image (${ct})`); continue; }
    const ext = ct.includes("jpeg") ? "jpg" : ct.includes("webp") ? "webp" : "png";
    const path = `${encodeURIComponent(it.item_number)}.${ext}`;
    const up = await fetch(`${SB}/storage/v1/object/product-images/${path}`, {
      method: "POST", headers: { ...H, "Content-Type": ct, "x-upsert": "true" }, body: buf,
    });
    if (!up.ok) { fail(it.item_number, `upload ${up.status}`); continue; }
    const saved = await fetch(`${SB}/rest/v1/abc_product_catalog?item_number=eq.${encodeURIComponent(it.item_number)}`, {
      method: "PATCH", headers: { ...H, "Content-Type": "application/json", Prefer: "return=minimal" },
      body: JSON.stringify({ image_storage_path: path }),
    });
    if (!saved.ok) { fail(it.item_number, `catalog update ${saved.status}`); continue; }
    ok++;
    if (ok % 20 === 0) console.log(`  ${ok}/${todo.length}`);
    await new Promise((r) => setTimeout(r, 80));
  } catch (e) { fail(it.item_number, e.name); }
} };
await Promise.all(Array.from({ length: 4 }, worker));
console.log(`done — stored ${ok}, missed ${miss}`, reasons);
