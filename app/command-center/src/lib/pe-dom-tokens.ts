/** Read resolved ds-v2 token values from the document (PEC-1119). */

export function peCssVar(name: string, el: Element = document.documentElement): string {
  const v = getComputedStyle(el).getPropertyValue(name).trim();
  return v || name;
}

/** CVD-safe stacked-bar / catalog palette (light mode roles; re-read on theme change). */
export function peVizStackPalette(count = 10, root: Element = document.documentElement): string[] {
  const names = [
    "--pe-color-viz-light-1",
    "--pe-color-viz-light-2",
    "--pe-color-viz-light-3",
    "--pe-color-viz-light-4",
    "--pe-color-status-light-good",
    "--pe-color-status-light-warning",
    "--pe-color-status-light-info",
    "--pe-color-status-light-serious",
    "--pe-color-status-light-critical",
    "--pe-color-viz-light-other",
  ];
  const out = names.slice(0, count).map((n) => peCssVar(n, root));
  while (out.length < count) out.push(peCssVar("--pe-color-viz-light-other", root));
  return out;
}

export function peConfettiColors(root: Element = document.documentElement): string[] {
  return [
    peCssVar("--pe-color-viz-light-3", root),
    peCssVar("--pe-color-status-light-good", root),
    peCssVar("--pe-wayfinding", root),
    peCssVar("--pe-color-viz-light-1", root),
    peCssVar("--pe-color-viz-light-2", root),
  ];
}