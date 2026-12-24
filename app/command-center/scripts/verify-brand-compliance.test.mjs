import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { verify } from "./verify-brand-compliance.mjs";

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "brand-compliance-mini");

test("verify passes on clean mini fixture without strict assets", () => {
  const res = verify({ root: FIXTURE, strictBrandAssets: false });
  assert.equal(res.ok, true);
});

test("verify fails on retired red", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "brand-"));
  const src = path.join(dir, "src");
  fs.mkdirSync(src, { recursive: true });
  fs.writeFileSync(path.join(src, "bad.css"), ".x { color: #BE1E2D; }");
  const res = verify({ root: dir, strictBrandAssets: false });
  assert.equal(res.ok, false);
  assert.ok(res.hard.some((f) => f.kind === "retiredRed"));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("strictBrandAssets flags legacy favicon reference", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "brand-"));
  const src = path.join(dir, "src", "layouts");
  fs.mkdirSync(src, { recursive: true });
  fs.mkdirSync(path.join(dir, "public"), { recursive: true });
  fs.writeFileSync(
    path.join(src, "AppShell.astro"),
    '<html><head><link rel="icon" href="/favicon.svg" /></head></html>',
  );
  const res = verify({ root: dir, strictBrandAssets: true });
  assert.equal(res.ok, false);
  assert.ok(res.hard.some((f) => f.kind === "legacyFavicon" || f.kind === "missingOfficialAsset"));
  fs.rmSync(dir, { recursive: true, force: true });
});