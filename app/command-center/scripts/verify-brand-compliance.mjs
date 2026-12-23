#!/usr/bin/env node
/**
 * Zero-dependency ds-v2 brand & UI debt verifier for Command Center (PEC-1111).
 *
 * Always fails closed on:
 * - Retired brand reds (ds-v2 agent-rules §2)
 * - Cross/P faith emblem outside faith-programs/ (agent-rules §4b)
 *
 * Ratchet (0 new regressions vs committed baseline):
 * - Legacy hex color literals
 * - Plus Jakarta Sans
 * - Raw <button> without class / Astro class:
 *
 * Official assets (--strict-brand-assets or STRICT_BRAND_ASSETS=1; CI default since PEC-1118):
 * - Official ds-v2 favicon/logo paths and head links
 *
 * Usage:
 *   node scripts/verify-brand-compliance.mjs [--update-baseline] [--strict-brand-assets] [--json]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(SCRIPT_DIR, "..");
const BASELINE_PATH = path.join(SCRIPT_DIR, "brand-compliance-baseline.json");

const RETIRED_REDS = ["#bd1831", "#be1e2d", "#c51f37", "#ed4a61"];
const DS_V2_OFFICIAL_FAVICON_PATHS = [
  "/favicon.ico",
  "/logo/favicon.svg",
  "/logo/favicon-16.png",
  "/logo/favicon-32.png",
  "/logo/favicon-48.png",
  "/logo/favicon-96.png",
  "/logo/favicon-180.png",
  "/logo/favicon-192.png",
  "/logo/favicon-512.png",
];
const DS_V2_OFFICIAL_LOGO_PATHS = [
  "/logo/logo-horizontal-light.svg",
  "/logo/logo-horizontal-dark.svg",
];
const LEGACY_FAVICON_HREFS = ["/favicon.svg"];
const LEGACY_LOGO_PATHS = ["/pro-exteriors-logo.svg", "/brand-mark.svg"];

const SCAN_DIRS = ["src", "public", "runtime", "scripts"];
const SCAN_EXT = new Set([
  ".astro", ".tsx", ".ts", ".jsx", ".js", ".css", ".html", ".htm", ".svg", ".mdx",
]);
const SKIP_DIR = new Set(["node_modules", "dist", ".astro", "coverage", ".git"]);

const RATCHET_KINDS = new Set(["legacyHex", "plusJakarta", "unclassedButton"]);

function parseArgs(argv) {
  const out = {
    updateBaseline: false,
    strictBrandAssets: process.env.STRICT_BRAND_ASSETS === "1",
    json: false,
    root: APP_ROOT,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--update-baseline") out.updateBaseline = true;
    else if (a === "--strict-brand-assets") out.strictBrandAssets = true;
    else if (a === "--json") out.json = true;
    else if (a === "--root") out.root = path.resolve(argv[++i]);
    else if (a === "-h" || a === "--help") out.help = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  return out;
}

function walkFiles(dir, acc = []) {
  let st;
  try {
    st = fs.statSync(dir);
  } catch {
    return acc;
  }
  if (!st.isDirectory()) return acc;
  for (const name of fs.readdirSync(dir)) {
    if (SKIP_DIR.has(name)) continue;
    const p = path.join(dir, name);
    const s = fs.statSync(p);
    if (s.isDirectory()) walkFiles(p, acc);
    else if (SCAN_EXT.has(path.extname(name).toLowerCase())) acc.push(p);
  }
  return acc;
}

function rel(file, root) {
  return path.relative(root, file).split(path.sep).join("/");
}

function lineNumber(text, index) {
  return text.slice(0, index).split("\n").length;
}

function findingId(kind, file, line, detail) {
  return `${kind}:${file}:${line}:${detail}`;
}

function collectFindings(root) {
  const hard = [];
  const ratchet = [];
  const addHard = (kind, file, line, detail, message) => {
    hard.push({ kind, file, line, detail, message, id: findingId(kind, file, line, detail) });
  };
  const addRatchet = (kind, file, line, detail) => {
    // legacyHex ids omit line numbers so baseline stays valid when CSS shifts (PEC-1118).
    const id =
      kind === "legacyHex"
        ? `${kind}:${file}:0:${detail}`
        : findingId(kind, file, line, detail);
    ratchet.push({ kind, file, line, detail, id });
  };

  const files = SCAN_DIRS.flatMap((d) => walkFiles(path.join(root, d)));

  for (const file of files) {
    const r = rel(file, root);
    const text = fs.readFileSync(file, "utf8");
    const lower = text.toLowerCase();

    for (const hex of RETIRED_REDS) {
      let idx = 0;
      while ((idx = lower.indexOf(hex, idx)) !== -1) {
        const line = lineNumber(text, idx);
        addHard("retiredRed", r, line, hex, `Retired brand red ${hex} (ds-v2 agent-rules §2)`);
        idx += hex.length;
      }
    }

    const isFaithProgramsPath = /(^|\/)faith-programs\//.test(r);

    if (!isFaithProgramsPath) {
      const faithName = /(?:^|\/)(?:faith[-_]?mark|cross[-_]?p|pro[-_]?ministries[-_]?emblem)/i;
      if (faithName.test(r)) {
        addHard(
          "faithEmblem",
          r,
          1,
          "path",
          "Cross/P faith emblem asset must live only under faith-programs/ (agent-rules §4b)",
        );
      }
      const faithContent = [
        /\bfaith[-_]?mark\b/i,
        /\bCross\/P\b/,
        /pro[-_]?ministries[-_]?emblem/i,
      ];
      for (const re of faithContent) {
        const m = re.exec(text);
        if (m) {
          const line = lineNumber(text, m.index);
          addHard(
            "faithEmblem",
            r,
            line,
            m[0],
            "Cross/P faith emblem reference outside faith-programs/ (agent-rules §4b)",
          );
        }
      }
    }

    // Vendored ds-v2 token source (PEC-1118) — canonical hex literals, not UI debt.
    const skipLegacyHexRatchet = r === "src/styles/pe-tokens.css";

    if (
      !skipLegacyHexRatchet &&
      (path.extname(file).toLowerCase() === ".css" || /\.(astro|tsx|jsx|ts|js)$/.test(file))
    ) {
      const hexRe = /#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g;
      let hm;
      while ((hm = hexRe.exec(text))) {
        const line = lineNumber(text, hm.index);
        addRatchet("legacyHex", r, line, hm[0].toLowerCase());
      }
    }

    if (/plus\s+jakarta\s+sans|plusjakarta/i.test(text)) {
      const m = /plus\s+jakarta\s+sans|plusjakarta/i.exec(text);
      const line = lineNumber(text, m.index);
      addRatchet("plusJakarta", r, line, m[0]);
    }

    if (/\.(astro|tsx|jsx|html|htm|mdx)$/.test(file)) {
      const btnRe = /<button\b([^>]*)>/gi;
      let bm;
      while ((bm = btnRe.exec(text))) {
        const attrs = bm[1] || "";
        if (/\bclass\s*=/.test(attrs) || /\bclass:/.test(attrs)) continue;
        const line = lineNumber(text, bm.index);
        addRatchet("unclassedButton", r, line, "<button>");
      }
    }
  }

  return { hard, ratchet };
}

function normHref(h) {
  if (!h) return "";
  let s = h.trim().replace(/[?#].*$/, "");
  s = s.replace(/^https?:\/\/[^/]+/i, "");
  if (!s.startsWith("/")) s = `/${s}`;
  return s;
}

function parseLinkHrefs(text) {
  const hrefs = [];
  const re = /<link\b[^>]*>/gi;
  let m;
  while ((m = re.exec(text))) {
    const hrefM = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(m[0]);
    if (hrefM) hrefs.push(normHref(hrefM[1] ?? hrefM[2]));
  }
  return hrefs;
}

function checkStrictBrandAssets(root, hard) {
  const markupFiles = walkFiles(path.join(root, "src")).filter((f) =>
    /\.(astro|tsx|jsx|html|ts|js)$/.test(f),
  );
  const headish = markupFiles.filter((f) => /layout|AppShell|denied|_document/i.test(f));
  const linkHrefs = headish.flatMap((f) => parseLinkHrefs(fs.readFileSync(f, "utf8")));
  for (const legacy of LEGACY_FAVICON_HREFS) {
    if (linkHrefs.includes(normHref(legacy))) {
      hard.push({
        kind: "legacyFavicon",
        file: headish.map((f) => rel(f, root)).join(","),
        line: 0,
        detail: legacy,
        message: `Legacy favicon href ${legacy}; use ds-v2 /logo/favicon.svg and /favicon.ico (PEC-1118)`,
        id: findingId("legacyFavicon", "head", 0, legacy),
      });
    }
  }
  for (const req of DS_V2_OFFICIAL_FAVICON_PATHS) {
    const disk = path.join(root, "public", req.replace(/^\//, ""));
    if (!fs.existsSync(disk) || fs.statSync(disk).size === 0) {
      hard.push({
        kind: "missingOfficialAsset",
        file: `public${req}`,
        line: 0,
        detail: req,
        message: `Missing official ds-v2 asset public${req}`,
        id: findingId("missingOfficialAsset", req, 0, "missing"),
      });
    }
  }
  const hasOfficialLogoRef = markupFiles.some((f) => {
    const t = fs.readFileSync(f, "utf8");
    return DS_V2_OFFICIAL_LOGO_PATHS.some((p) => t.includes(p));
  });
  if (!hasOfficialLogoRef) {
    for (const legacy of LEGACY_LOGO_PATHS) {
      const disk = path.join(root, "public", legacy.replace(/^\//, ""));
      if (fs.existsSync(disk)) {
        hard.push({
          kind: "legacyLogo",
          file: `public${legacy}`,
          line: 0,
          detail: legacy,
          message: `Legacy logo ${legacy} still present; migrate to ds-v2 ${DS_V2_OFFICIAL_LOGO_PATHS.join(" or ")} (PEC-1118)`,
          id: findingId("legacyLogo", legacy, 0, "present"),
        });
      }
    }
  }
}

function loadBaseline() {
  if (!fs.existsSync(BASELINE_PATH)) return { version: 1, ratchet: [] };
  return JSON.parse(fs.readFileSync(BASELINE_PATH, "utf8"));
}

function validateBaselineShrink(previousIds, nextIds) {
  const prev = new Set(previousIds);
  for (const id of nextIds) {
    if (!prev.has(id)) {
      throw new Error(
        `Baseline may only shrink: new allowance ${id} was not in the previous baseline`,
      );
    }
  }
}

export function verify(options = {}) {
  const root = path.resolve(options.root ?? APP_ROOT);
  const strictBrandAssets =
    options.strictBrandAssets ?? process.env.STRICT_BRAND_ASSETS === "1";
  const { hard, ratchet } = collectFindings(root);

  if (strictBrandAssets) {
    checkStrictBrandAssets(root, hard);
  }

  const baseline = loadBaseline();
  const baselineIds = new Set(baseline.ratchet ?? []);
  const ratchetIds = ratchet.map((f) => f.id);
  const regressions = ratchet.filter((f) => !baselineIds.has(f.id));

  const errors = [
    ...hard.map((f) => f.message + ` (${f.file}:${f.line})`),
    ...regressions.map(
      (f) =>
        `New ${f.kind} regression: ${f.detail} (${f.file}:${f.line}) — fix or run with --update-baseline only after removing other debt`,
    ),
  ];

  return {
    ok: errors.length === 0,
    errors,
    hard,
    ratchet,
    regressions,
    strictBrandAssets,
    root,
    baselinePath: BASELINE_PATH,
    ratchetCounts: {
      total: ratchet.length,
      baselined: ratchet.length - regressions.length,
      regressions: regressions.length,
    },
  };
}

function writeBaseline(ratchetIds, previous) {
  if (previous?.ratchet?.length) validateBaselineShrink(previous.ratchet, ratchetIds);
  const payload = {
    version: 1,
    description:
      "Allowed legacy UI debt for Command Center pre–PEC-1118; ratchet may only shrink (remove ids when fixed).",
    ds_v2: "https://ds-v2.proexteriorsus.net/agent-rules.md",
    updated: new Date().toISOString().slice(0, 10),
    ratchet: [...ratchetIds].sort(),
  };
  fs.writeFileSync(BASELINE_PATH, `${JSON.stringify(payload, null, 2)}\n`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
      console.log(`Usage: node scripts/verify-brand-compliance.mjs [--update-baseline] [--strict-brand-assets] [--json]`);
      process.exit(0);
    }
  const result = verify({
    root: args.root,
    strictBrandAssets: args.strictBrandAssets,
  });

  if (args.updateBaseline) {
    const previous = loadBaseline();
    const ids = result.ratchet.map((f) => f.id);
    writeBaseline(ids, previous);
    console.log(`Updated baseline: ${ids.length} ratchet finding(s) at ${BASELINE_PATH}`);
    if (!args.json) {
      console.log(
        `BRAND COMPLIANCE BASELINE UPDATED (strictBrandAssets=${result.strictBrandAssets})`,
      );
    }
    process.exit(0);
  }

  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const e of result.errors) console.error(`BRAND COMPLIANCE FAIL: ${e}`);
    if (result.ok) {
      console.log(
        `BRAND COMPLIANCE PASS (${result.ratchetCounts.total} ratcheted, ${result.ratchetCounts.regressions} new, strictBrandAssets=${result.strictBrandAssets})`,
      );
    } else {
      console.error(`BRAND COMPLIANCE FAILED: ${result.errors.length} error(s)`);
    }
  }
  process.exit(result.ok ? 0 : 1);
  } catch (e) {
    console.error(`BRAND COMPLIANCE ERROR: ${e.message}`);
    process.exit(2);
  }
}