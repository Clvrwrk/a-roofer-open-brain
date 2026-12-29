#!/usr/bin/env node
/**
 * PEC-1120 — fail closed on v1 ds / legacy package citations in agent authority docs.
 * Zero npm dependencies.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const AUTHORITY_REL = [
  "AGENTS.md",
  "CLAUDE.md",
  "CONVENTIONS.md",
  "README.md",
  "config/brand/README.md",
];

const LEGACY_REL = [
  "docs/40-dashboard-design-system.md",
  "docs/45-communications-dashboard-design-note.md",
  "deployment/remote/dashboard/Design.md",
  "standards/design/v1.md",
  "proposals/a3-rea-reverse-engineering.md",
];

const SUPERSEDED_BANNER =
  "> Superseded by https://ds-v2.proexteriorsus.net/";

/** @type {{ re: RegExp, label: string }[]} */
const FORBIDDEN = [
  {
    re: /(?<!ds-v2\.)ds\.proexteriorsus\.net/g,
    label: "ds.proexteriorsus.net (use ds-v2.proexteriorsus.net)",
  },
  {
    re: /@proexteriors\/design-system/g,
    label: "@proexteriors/design-system (retired; use ds-v2 agent-rules)",
  },
];

function walkCursorRules(dir) {
  /** @type {string[]} */
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walkCursorRules(p).forEach((r) => out.push(r));
    else if (name.endsWith(".mdc") || name.endsWith(".md")) out.push(p);
  }
  return out;
}

function rel(p) {
  return relative(ROOT, p).replaceAll("\\", "/");
}

/**
 * @param {string} file
 * @param {string} text
 */
function findForbidden(file, text) {
  /** @type {{ file: string; line: number; label: string; snippet: string }[]} */
  const hits = [];
  const lines = text.split("\n");
  for (const { re, label } of FORBIDDEN) {
    re.lastIndex = 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (re.test(line)) {
        hits.push({
          file,
          line: i + 1,
          label,
          snippet: line.trim().slice(0, 120),
        });
      }
      re.lastIndex = 0;
    }
  }
  return hits;
}

function main() {
  /** @type {typeof findForbidden extends (...args: any) => infer R ? R : never} */
  let failures = [];

  const cursorDir = join(ROOT, ".cursor", "rules");
  const authorityFiles = [
    ...AUTHORITY_REL.map((r) => join(ROOT, r)),
    ...walkCursorRules(cursorDir),
  ];

  for (const abs of authorityFiles) {
    let text;
    try {
      text = readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    failures = failures.concat(findForbidden(rel(abs), text));
  }

  for (const r of LEGACY_REL) {
    const abs = join(ROOT, r);
    let text;
    try {
      text = readFileSync(abs, "utf8");
    } catch {
      failures.push({
        file: r,
        line: 0,
        label: "missing legacy doc expected for PEC-1120 banner check",
        snippet: r,
      });
      continue;
    }
    if (!text.includes(SUPERSEDED_BANNER)) {
      failures.push({
        file: r,
        line: 1,
        label: `missing superseded banner (${SUPERSEDED_BANNER})`,
        snippet: "(first lines)",
      });
    }
  }

  if (failures.length === 0) {
    console.log(
      "verify-ds-v2-doc-authority: OK — authority docs cite ds-v2 only; legacy pointers carry superseded banner.",
    );
    process.exit(0);
  }

  console.error("verify-ds-v2-doc-authority: FAILED\n");
  for (const f of failures) {
    const where = f.line ? `${f.file}:${f.line}` : f.file;
    console.error(`  ${where}: ${f.label}`);
    console.error(`    ${f.snippet}`);
  }
  process.exit(1);
}

main();