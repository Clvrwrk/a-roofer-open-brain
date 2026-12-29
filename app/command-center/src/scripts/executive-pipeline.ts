import {
  Chart,
  BarController,
  BarElement,
  LineController,
  LineElement,
  PointElement,
  CategoryScale,
  LinearScale,
  Tooltip,
  Legend,
} from "chart.js";

// Tree-shaken registration — only the controllers/elements this dashboard uses
// (RESEARCH.md Code Examples), keeping the bundle near Chart.js's ~60KB minimal
// footprint rather than the ~110KB full build.
Chart.register(BarController, BarElement, LineController, LineElement, PointElement, CategoryScale, LinearScale, Tooltip, Legend);

// ---------------------------------------------------------------------------
// Types (mirrors app/command-center/src/lib/executive-pipeline.ts)
// ---------------------------------------------------------------------------

type QueueName = "leads" | "prospects" | "approved" | "invoiced" | "closed";

interface FunnelStage {
  milestone: string;
  count: number;
  value: number;
}

interface FunnelStageWithSplit extends FunnelStage {
  collected: number;
  arOutstanding: number;
}

interface MarginCoverage {
  jobsWithCostData: number;
  totalJobsInSlice: number;
  coveragePct: number;
}

interface MarginByDimensionRow {
  dimension: string;
  marginPct: number;
  avgDollarProfit: number;
  coverage: MarginCoverage;
  caption: string;
}

interface LeaderboardRow {
  salesperson: string;
  soldCount: number;
  soldValue: number;
  arBalance: number;
  closeRateSnapshot: number;
}

interface LeaderboardRowWithSplit extends LeaderboardRow {
  collected: number;
  arOutstanding: number;
}

// Fix round item 4 (2026-07-02): the 7-pill trailing-7-day row's shape (mirrors
// TransitionPill/Trailing7dPillsV2 in executive-pipeline.ts exactly).
interface TransitionPill {
  count: number;
  value: number;
  secondaryValue: number | null;
  source: "history" | "fallback" | "none";
  coverageNote: string;
}

interface Trailing7dTotals {
  leadToProspect: TransitionPill;
  prospectToApproved: TransitionPill;
  approvedToInvoiced: TransitionPill;
  invoicedToClosed: TransitionPill;
  totalOutstandingAr: number;
  highestArAgingDays: number;
  highestArAgingJobId: string | null;
  totalMoniesCollectedThisWeek: number;
}

interface FreshnessBadge {
  accountKey: string;
  tone: "ready" | "review" | "critical";
  lastSyncAt: string | null;
  label: string;
}

interface CloseRateResult {
  leadCount: number;
  soldCount: number;
  closeRate: number;
  soldValue: number;
  qualifier: string;
}

interface QueueValue {
  queue: QueueName;
  count: number;
  value: number | null;
}

interface LocationRollupRow {
  accountKey: string;
  pipelineValue: number;
  soldValue: number;
  soldCount: number;
  leadCount: number;
  arValue: number;
  queues: QueueValue[];
  closeRateSnapshot: number;
}

interface SegmentSplit {
  residential: number;
  commercial: number;
}

interface AverageTicketResult {
  residential: { avgTicket: number; count: number };
  commercial: { avgTicket: number; count: number };
}

interface ExecutivePipelineDashboard {
  status: "live" | "degraded" | "unconfigured";
  generatedAt: string;
  errors: string[];
  filters: { window: string; accountKey: string; commercialResidential: string; rep: string };
  window: { start: string; end: string; label: string };
  funnel: FunnelStage[];
  funnelWithSplit: FunnelStageWithSplit[];
  closeRate: CloseRateResult;
  newLeadsCount: number;
  marginByRegion: MarginByDimensionRow[];
  marginByOffice: MarginByDimensionRow[];
  marginByCommercialResidential: MarginByDimensionRow[];
  marginByRep: MarginByDimensionRow[];
  leaderboard: LeaderboardRow[];
  leaderboardWithSplit: LeaderboardRowWithSplit[];
  trailing7d: Trailing7dTotals;
  locationRollup: LocationRollupRow[];
  arTotal: number;
  highestArAgingJob: { jobId: string; jobNumber: string | null; accountKey: string } | null;
  freshness: FreshnessBadge[];
  pipelineValueTotal: number;
  pipelineValueSplit: SegmentSplit;
  soldValueSplit: SegmentSplit;
  jobsSoldSplit: SegmentSplit;
  newLeadsSplit: SegmentSplit;
  closeRateSplit: SegmentSplit;
  /** AR-truth fix (2026-07-03, fix 4): job-count-weighted overall snapshot close rate. */
  closeRateSnapshotOverall: number;
  marginPctSplit: SegmentSplit;
  marginCoverageSplit: SegmentSplit;
  averageTicket: AverageTicketResult;
  signed7d: { count: number; value: number; countSplit: SegmentSplit };
  knownReps: string[];
}

interface JobDrillRow {
  acculynxJobId: string | null;
  jobName: string;
  accountKey: string;
  milestone: string;
  contractAmount: number;
  salesperson: string;
  outstandingAr: number;
}

interface DashboardConfig {
  acculynxJobBaseUrl: string;
}

// ---------------------------------------------------------------------------
// Embedded-JSON hydration (Pattern 1 — SSR-first-paint + client-JSON-hydration)
// ---------------------------------------------------------------------------

function readEmbeddedJson<T>(id: string, fallback: T): T {
  const node = document.getElementById(id);
  if (!node || !node.textContent) return fallback;
  try {
    return JSON.parse(node.textContent) as T;
  } catch {
    return fallback;
  }
}

const EMPTY_SPLIT: SegmentSplit = { residential: 0, commercial: 0 };

let currentDashboard = readEmbeddedJson<ExecutivePipelineDashboard>("dashboard-data", {
  status: "unconfigured",
  generatedAt: new Date().toISOString(),
  errors: [],
  filters: { window: "mtd", accountKey: "all", commercialResidential: "all", rep: "all" },
  window: { start: "", end: "", label: "" },
  funnel: [],
  funnelWithSplit: [],
  closeRate: { leadCount: 0, soldCount: 0, closeRate: 0, soldValue: 0, qualifier: "" },
  newLeadsCount: 0,
  marginByRegion: [],
  marginByOffice: [],
  marginByCommercialResidential: [],
  marginByRep: [],
  leaderboard: [],
  leaderboardWithSplit: [],
  trailing7d: {
    leadToProspect: { count: 0, value: 0, secondaryValue: null, source: "none", coverageNote: "No jobs in this window" },
    prospectToApproved: { count: 0, value: 0, secondaryValue: 0, source: "none", coverageNote: "No jobs in this window" },
    approvedToInvoiced: { count: 0, value: 0, secondaryValue: 0, source: "none", coverageNote: "No jobs in this window" },
    invoicedToClosed: { count: 0, value: 0, secondaryValue: 0, source: "none", coverageNote: "No jobs in this window" },
    totalOutstandingAr: 0,
    highestArAgingDays: 0,
    highestArAgingJobId: null,
    totalMoniesCollectedThisWeek: 0,
  },
  locationRollup: [],
  arTotal: 0,
  highestArAgingJob: null,
  freshness: [],
  pipelineValueTotal: 0,
  pipelineValueSplit: { ...EMPTY_SPLIT },
  soldValueSplit: { ...EMPTY_SPLIT },
  jobsSoldSplit: { ...EMPTY_SPLIT },
  newLeadsSplit: { ...EMPTY_SPLIT },
  closeRateSplit: { ...EMPTY_SPLIT },
  closeRateSnapshotOverall: 0,
  marginPctSplit: { ...EMPTY_SPLIT },
  marginCoverageSplit: { ...EMPTY_SPLIT },
  averageTicket: { residential: { avgTicket: 0, count: 0 }, commercial: { avgTicket: 0, count: 0 } },
  signed7d: { count: 0, value: 0, countSplit: { ...EMPTY_SPLIT } },
  knownReps: [],
});

const config = readEmbeddedJson<DashboardConfig>("dashboard-config", {
  // Real AccuLynx deep-link host (my.acculynx.com/jobs/{jobId}); the old
  // proexteriors.acculynx.com subdomain does not resolve. This default is only used if
  // the embedded config is missing — the SSR value from pipeline.astro is authoritative.
  acculynxJobBaseUrl: "https://my.acculynx.com/jobs",
});

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

function formatCurrency(value: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(value);
}

// Checkpoint round 3, item 5: compact currency for chart ticks/data-labels and any
// secondary big number (queue values on account bars) — mirrors the pure
// formatCompactCurrency() in executive-pipeline.ts exactly so SSR and client-side
// re-renders never disagree on formatting.
function formatCompactCurrency(value: number): string {
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);

  if (abs >= 1_000_000) {
    const millions = abs / 1_000_000;
    const rounded = Math.round(millions * 10) / 10;
    const label = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
    return `${sign}$${label}M`;
  }

  if (abs >= 1_000) {
    const thousands = Math.round(abs / 1_000);
    return `${sign}$${thousands}K`;
  }

  return `${sign}$${Math.round(abs)}`;
}

/** Read ds-v2 chart role tokens from `:root` (pe-tokens.css) — avoids hard-coded hex in TS. */
function peChartPalette(): readonly [string, string, string, string, string] {
  const root = document.documentElement;
  const get = (name: string) => getComputedStyle(root).getPropertyValue(name).trim();
  return [
    get("--pe-chart-1"),
    get("--pe-chart-2"),
    get("--pe-color-viz-light-3"),
    get("--pe-wayfinding"),
    get("--pe-chart-highlight"),
  ];
}

function onAccentLabelColor(): string {
  return getComputedStyle(document.documentElement).getPropertyValue("--pe-on-accent").trim();
}

// ---------------------------------------------------------------------------
// Chart.js mounts (client-side only — Pitfall 6). Canvases live inside a
// fixed-height `.epl-chart-wrap` div (CSS-constrained), so responsive +
// maintainAspectRatio:false cannot grow the surrounding card unboundedly
// (checkpoint rework directive 5 — the cards-never-stop-expanding bug).
// Checkpoint round 3, item 5: axis ticks and tooltip labels use compact
// currency ($5K/$50K/$500K/$1M) — never full precision.
// Checkpoint round 4, item 1: both charts are STACKED bars split into
// "Collected" (primary color) and "AR outstanding" (danger red), with a
// small inline custom plugin drawing white, centered dollar labels on each
// segment — Chart.js core has no data-labels support and this dashboard adds
// zero new dependencies (rule-12 surface stays closed) rather than pulling in
// chartjs-plugin-datalabels.
// ---------------------------------------------------------------------------

let funnelChart: Chart | null = null;
let leaderboardChart: Chart | null = null;

const COMPACT_CURRENCY_TICK = {
  callback(value: unknown) {
    return typeof value === "number" ? formatCompactCurrency(value) : value;
  },
};

const COMPACT_CURRENCY_TOOLTIP = {
  callbacks: {
    label(context: { dataset: { label?: string }; parsed: { x?: number; y?: number } }) {
      const raw = context.parsed.x ?? context.parsed.y ?? 0;
      const label = context.dataset.label ? `${context.dataset.label}: ` : "";
      return `${label}${formatCompactCurrency(raw)}`;
    },
  },
};

// Minimum segment thickness (px, along the bar's length axis) a label must have to
// draw — anything smaller (including a genuine $0 segment, e.g. today's all-zero AR
// in production) is skipped so text never overflows/overlaps a sliver segment. This
// keeps the chart rendering cleanly today (AR segment is zero-width everywhere) and
// automatically "comes alive" with a legible label once real balance_due data lands.
const MIN_LABEL_SEGMENT_PX = 24;
// Minimum segment thickness (perpendicular to the bar's length axis — i.e. the bar's
// own width/height) below which a label is also skipped, so a label never renders on
// a bar too thin to hold text vertically/horizontally.
const MIN_LABEL_BAR_THICKNESS_PX = 14;

/** Inline custom Chart.js plugin (afterDatasetsDraw): draws a white, centered dollar
 * label on every stacked-bar segment whose pixel size is large enough to hold text,
 * and whose underlying value is non-zero (checkpoint round 4, item 1 — "skip drawing
 * a label when a segment is too small to fit text or its value is $0"). Reads the
 * segment's raw dollar value from `dataset.data[index]` (the same value already
 * charted), so the label text always matches the bar it is drawn on. */
const stackedSegmentLabelPlugin = {
  id: "stackedSegmentLabel",
  afterDatasetsDraw(chart: Chart) {
    const { ctx } = chart;
    const indexAxis = chart.options.indexAxis === "y" ? "y" : "x";

    ctx.save();
    ctx.font = "700 11px Inter, ui-sans-serif, system-ui, sans-serif";
    ctx.fillStyle = onAccentLabelColor();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    for (const dataset of chart.data.datasets) {
      const datasetIndex = chart.data.datasets.indexOf(dataset);
      const meta = chart.getDatasetMeta(datasetIndex);
      if (meta.hidden) continue;

      meta.data.forEach((element, index) => {
        const rawValue = Number(dataset.data[index] ?? 0);
        if (!Number.isFinite(rawValue) || rawValue <= 0) return; // skip $0 segments

        const props = element.getProps(["x", "y", "base", "width", "height"], true) as {
          x: number;
          y: number;
          base: number;
          width: number;
          height: number;
        };

        const lengthPx = indexAxis === "y" ? Math.abs(props.x - props.base) : Math.abs(props.base - props.y);
        const thicknessPx = indexAxis === "y" ? props.height : props.width;
        if (lengthPx < MIN_LABEL_SEGMENT_PX || thicknessPx < MIN_LABEL_BAR_THICKNESS_PX) return;

        const centerX = indexAxis === "y" ? (props.x + props.base) / 2 : props.x;
        const centerY = indexAxis === "y" ? props.y : (props.y + props.base) / 2;

        ctx.fillText(formatCompactCurrency(rawValue), centerX, centerY);
      });
    }

    ctx.restore();
  },
};
Chart.register(stackedSegmentLabelPlugin);

function mountFunnelChart(stages: FunnelStageWithSplit[]) {
  const canvas = document.getElementById("pipeline-funnel-chart") as HTMLCanvasElement | null;
  if (!canvas) return;

  const labels = stages.map((stage) => stage.milestone);
  const collectedData = stages.map((stage) => stage.collected);
  const arData = stages.map((stage) => stage.arOutstanding);

  const [collectedColor, , , , arColor] = peChartPalette();

  if (funnelChart) {
    funnelChart.data.labels = labels;
    funnelChart.data.datasets[0].data = collectedData;
    funnelChart.data.datasets[1].data = arData;
    funnelChart.data.datasets[0].backgroundColor = collectedColor;
    funnelChart.data.datasets[1].backgroundColor = arColor;
    funnelChart.update();
    return;
  }

  funnelChart = new Chart(canvas, {
    type: "bar",
    data: {
      labels,
      datasets: [
        { label: "Collected", data: collectedData, backgroundColor: collectedColor, stack: "value" },
        { label: "AR outstanding", data: arData, backgroundColor: arColor, stack: "value" },
      ],
    },
    options: {
      indexAxis: "y",
      responsive: true,
      maintainAspectRatio: false,
      scales: { x: { stacked: true, ticks: COMPACT_CURRENCY_TICK }, y: { stacked: true } },
      plugins: { legend: { display: true, position: "bottom" }, tooltip: COMPACT_CURRENCY_TOOLTIP },
    },
  });
}

function mountLeaderboardChart(rows: LeaderboardRowWithSplit[]) {
  const canvas = document.getElementById("pipeline-leaderboard-chart") as HTMLCanvasElement | null;
  if (!canvas) return;

  const top = rows.slice(0, 8);
  const labels = top.map((row) => row.salesperson);
  const collectedData = top.map((row) => row.collected);
  const arData = top.map((row) => row.arOutstanding);

  const [collectedColor, , , , arColor] = peChartPalette();

  if (leaderboardChart) {
    leaderboardChart.data.labels = labels;
    leaderboardChart.data.datasets[0].data = collectedData;
    leaderboardChart.data.datasets[1].data = arData;
    leaderboardChart.data.datasets[0].backgroundColor = collectedColor;
    leaderboardChart.data.datasets[1].backgroundColor = arColor;
    leaderboardChart.update();
    return;
  }

  leaderboardChart = new Chart(canvas, {
    type: "bar",
    data: {
      labels,
      datasets: [
        { label: "Collected", data: collectedData, backgroundColor: collectedColor, stack: "value" },
        { label: "AR outstanding", data: arData, backgroundColor: arColor, stack: "value" },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: { x: { stacked: true }, y: { stacked: true, ticks: COMPACT_CURRENCY_TICK } },
      plugins: { legend: { display: true, position: "bottom" }, tooltip: COMPACT_CURRENCY_TOOLTIP },
    },
  });
}

function mountCharts(dashboard: ExecutivePipelineDashboard) {
  mountFunnelChart(dashboard.funnelWithSplit);
  mountLeaderboardChart(dashboard.leaderboardWithSplit);
}

// ---------------------------------------------------------------------------
// KPI-click -> scroll/highlight the relevant location rows (D-09 primary
// breakdown lives in the per-location expandable rows now, not a separate
// drill-down panel — checkpoint rework directive 6).
// ---------------------------------------------------------------------------

const locationsSection = document.querySelector<HTMLElement>("[data-locations-section]");

function highlightLocations() {
  if (!locationsSection) return;
  locationsSection.scrollIntoView({ behavior: "smooth", block: "start" });
  locationsSection.setAttribute("data-flash", "true");
  window.setTimeout(() => locationsSection.removeAttribute("data-flash"), 900);
}

const kpiCards = Array.from(document.querySelectorAll<HTMLElement>("[data-kpi]"));
for (const card of kpiCards) {
  card.addEventListener("click", () => highlightLocations());
  card.style.cursor = "pointer";
}

// ---------------------------------------------------------------------------
// Per-location on-demand job table (D-09 drill-down) — extends the .iv-office
// expandable-row pattern: expanding a row fetches its job-level table from
// /api/executive/pipeline.json?jobs=1&location=...&type=...&rep=... and renders it
// via DOM nodes (textContent only — T-07-05, never innerHTML with AccuLynx free text).
// ---------------------------------------------------------------------------

const locationDetailsList = Array.from(document.querySelectorAll<HTMLDetailsElement>("[data-location-row]"));
const loadedLocations = new Set<string>();

// Fix round item 2 (2026-07-02): only positive-value jobs are ever included in `jobs`
// (the loader already filters $0-value rows out — see jobRowsForLocation). This
// renders an honest "N zero-value jobs hidden" caption so the visible row count never
// silently disagrees with what the location's queue counts imply, rather than just
// shrinking the list with no explanation.
function renderZeroValueCaption(wrap: HTMLElement, hiddenZeroValueCount: number) {
  if (hiddenZeroValueCount <= 0) return;
  const caption = document.createElement("p");
  caption.className = "epl-jobs-hidden-caption";
  caption.textContent = `${hiddenZeroValueCount} zero-value job${hiddenZeroValueCount === 1 ? "" : "s"} hidden`;
  wrap.append(caption);
}

function renderJobsTable(wrap: HTMLElement, jobs: JobDrillRow[], hiddenZeroValueCount: number) {
  wrap.replaceChildren();

  if (jobs.length === 0) {
    const empty = document.createElement("p");
    empty.className = "epl-jobs-empty";
    empty.textContent = "No jobs match these filters";
    wrap.append(empty);
    renderZeroValueCaption(wrap, hiddenZeroValueCount);
    return;
  }

  // Round 3, item E: fixed table-layout so headings always align with their data
  // columns, regardless of free-text job/rep content length.
  const table = document.createElement("table");
  table.className = "epl-jobs-table";

  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  // Job, Stage, Rep, Value, Outstanding AR, AccuLynx link (item E's exact column set).
  const COLUMN_HEADERS: Array<{ label: string; numeric?: boolean }> = [
    { label: "Job" },
    { label: "Stage" },
    { label: "Rep" },
    { label: "Value", numeric: true },
    { label: "Outstanding AR", numeric: true },
    { label: "AccuLynx" },
  ];
  for (const column of COLUMN_HEADERS) {
    const th = document.createElement("th");
    th.scope = "col";
    th.textContent = column.label;
    if (column.numeric) th.className = "num";
    headRow.append(th);
  }
  thead.append(headRow);
  table.append(thead);

  const tbody = document.createElement("tbody");
  for (const job of jobs) {
    const tr = document.createElement("tr");
    if (job.acculynxJobId) tr.dataset.acculynxJobId = job.acculynxJobId; // for AR-aging deep-link scroll-to-job

    const jobCell = document.createElement("td");
    jobCell.textContent = job.jobName;

    const stageCell = document.createElement("td");
    stageCell.textContent = job.milestone;

    const repCell = document.createElement("td");
    repCell.textContent = job.salesperson;

    const valueCell = document.createElement("td");
    valueCell.className = "num";
    valueCell.textContent = formatCurrency(job.contractAmount);

    const arCell = document.createElement("td");
    arCell.className = "num";
    arCell.textContent = job.outstandingAr > 0 ? formatCurrency(job.outstandingAr) : "—";

    const linkCell = document.createElement("td");
    if (job.acculynxJobId) {
      const link = document.createElement("a");
      link.href = `${config.acculynxJobBaseUrl}/${job.acculynxJobId}`;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "Open in AccuLynx";
      linkCell.append(link);
    } else {
      linkCell.textContent = "—";
    }

    tr.append(jobCell, stageCell, repCell, valueCell, arCell, linkCell);
    tbody.append(tr);
  }
  table.append(tbody);

  const tableWrap = document.createElement("div");
  tableWrap.className = "epl-jobs-table-wrap";
  tableWrap.append(table);
  wrap.append(tableWrap);
  renderZeroValueCaption(wrap, hiddenZeroValueCount);
}

async function loadLocationJobs(details: HTMLDetailsElement) {
  const accountKey = details.dataset.accountKey;
  if (!accountKey) return;

  const wrap = details.querySelector<HTMLElement>("[data-jobs-wrap]");
  if (!wrap) return;

  if (loadedLocations.has(accountKey)) return;
  loadedLocations.add(accountKey);

  const loading = document.createElement("p");
  loading.className = "epl-jobs-loading";
  loading.textContent = "Loading jobs…";
  wrap.replaceChildren(loading);

  try {
    const params = new URLSearchParams({ jobs: "1", location: accountKey });
    if (currentDashboard.filters.commercialResidential && currentDashboard.filters.commercialResidential !== "all") {
      params.set("type", currentDashboard.filters.commercialResidential);
    }
    if (currentDashboard.filters.rep && currentDashboard.filters.rep !== "all") {
      params.set("rep", currentDashboard.filters.rep);
    }
    // Round 3, item E: the drill-down obeys the SAME unified window as the rest of
    // the dashboard (item A) — always pass the current window token through.
    if (currentDashboard.filters.window) {
      params.set("window", currentDashboard.filters.window);
    }
    const response = await fetch(`/api/executive/pipeline.json?${params.toString()}`, {
      headers: { accept: "application/json" },
    });
    if (!response.ok) {
      loadedLocations.delete(accountKey);
      wrap.replaceChildren();
      const failed = document.createElement("p");
      failed.className = "epl-jobs-empty";
      failed.textContent = "Jobs are unavailable right now — try again shortly.";
      wrap.append(failed);
      return;
    }
    const result = (await response.json()) as { status: string; jobs: JobDrillRow[]; hiddenZeroValueCount?: number };
    renderJobsTable(wrap, result.jobs ?? [], result.hiddenZeroValueCount ?? 0);
  } catch {
    loadedLocations.delete(accountKey);
    wrap.replaceChildren();
    const failed = document.createElement("p");
    failed.className = "epl-jobs-empty";
    failed.textContent = "Jobs are unavailable right now — try again shortly.";
    wrap.append(failed);
  }
}

for (const details of locationDetailsList) {
  details.addEventListener("toggle", () => {
    if (details.open) void loadLocationJobs(details);
  });
}

// Highest AR Aging deep-link (2026-07-07): clicking the job link under the pill
// un-nests the relevant office row in the breakdown below and scrolls to that job.
function revealArAgingJob(accountKey: string, jobId: string | null) {
  if (!accountKey) return;
  const details = document.querySelector<HTMLDetailsElement>(
    `[data-location-row][data-account-key="${accountKey}"]`,
  );
  if (!details) return;
  details.open = true; // fires 'toggle' → loadLocationJobs fetches the job table
  details.scrollIntoView({ behavior: "smooth", block: "start" });
  if (!jobId) return;
  // The job table loads async — poll briefly for the row, then scroll + flash it.
  let attempts = 0;
  const findRow = () => {
    const row = details.querySelector<HTMLElement>(`tr[data-acculynx-job-id="${jobId}"]`);
    if (row) {
      row.scrollIntoView({ behavior: "smooth", block: "center" });
      row.classList.add("epl-job-flash");
      setTimeout(() => row.classList.remove("epl-job-flash"), 2600);
    } else if (attempts++ < 25) {
      setTimeout(findRow, 150);
    }
  };
  setTimeout(findRow, 200);
}

// Event delegation so the handler works for the SSR link AND any re-rendered link.
document.addEventListener("click", (event) => {
  const link = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-t7-ar-joblink]");
  if (!link) return;
  event.preventDefault();
  revealArAgingJob(link.dataset.accountKey ?? "", link.dataset.jobId ?? null);
});

// ---------------------------------------------------------------------------
// Global filter bar (D-13) — re-fetch /api/executive/pipeline.json on change
// ---------------------------------------------------------------------------

const filterForm = document.querySelector<HTMLFormElement>("[data-filter-bar]");
const kpiGrid = document.querySelector<HTMLElement>("[data-kpi-grid]");
const resetButton = document.querySelector<HTMLButtonElement>("[data-reset-filters]");
const statusText = document.querySelector<HTMLElement>("[data-status-text]");
const statusStrip = document.querySelector<HTMLElement>("[data-status-strip]");
const locationsList = document.querySelector<HTMLElement>("[data-locations-list]");

function currentFilterParams(): URLSearchParams {
  const params = new URLSearchParams();
  if (!filterForm) return params;
  const formData = new FormData(filterForm);
  for (const [key, value] of formData.entries()) {
    if (typeof value === "string" && value && value !== "all") {
      params.set(key, value);
    }
  }
  return params;
}

function updateKpiCard(kpi: string, value: string, sub?: string) {
  const valueEl = document.querySelector<HTMLElement>(`[data-kpi-val="${kpi}"]`);
  if (valueEl) valueEl.textContent = value;
  if (sub !== undefined) {
    const subEl = document.querySelector<HTMLElement>(`[data-kpi-sub="${kpi}"]`);
    if (subEl) subEl.textContent = sub;
  }
}

function updateKpiSplit(kpi: string, split: SegmentSplit, formatter: (value: number) => string) {
  const resEl = document.querySelector<HTMLElement>(`[data-kpi-split="${kpi}-residential"]`);
  if (resEl) resEl.textContent = formatter(split.residential);
  const comEl = document.querySelector<HTMLElement>(`[data-kpi-split="${kpi}-commercial"]`);
  if (comEl) comEl.textContent = formatter(split.commercial);
}

function updateStatusStrip(dashboard: ExecutivePipelineDashboard) {
  if (!statusText || !statusStrip) return;

  const readyBadges = dashboard.freshness.filter((badge) => badge.tone === "ready");
  const staleCount = dashboard.freshness.length - readyBadges.length;
  const oldest = dashboard.freshness.reduce<FreshnessBadge | null>((acc, badge) => {
    if (!badge.lastSyncAt) return acc;
    if (!acc || !acc.lastSyncAt) return badge;
    return new Date(badge.lastSyncAt) < new Date(acc.lastSyncAt) ? badge : acc;
  }, null);
  const oldestHours = oldest?.lastSyncAt ? Math.max(0, Math.floor((Date.now() - new Date(oldest.lastSyncAt).getTime()) / 3_600_000)) : null;

  const tone = staleCount === 0 ? "ready" : dashboard.freshness.some((b) => b.tone === "critical") ? "critical" : "review";
  statusStrip.setAttribute("data-tone", tone);

  statusText.textContent =
    dashboard.status === "live"
      ? `Data live${oldestHours !== null ? ` · oldest sync ${oldestHours}h ago` : ""}${
          staleCount > 0 ? ` · ${staleCount} location${staleCount === 1 ? "" : "s"} stale` : ""
        }`
      : "Data unavailable — showing the last successful load.";
}

function renderKpis(dashboard: ExecutivePipelineDashboard) {
  updateKpiCard("pipeline-value", formatCurrency(dashboard.pipelineValueTotal));
  updateKpiSplit("pipeline-value", dashboard.pipelineValueSplit, formatCompactCurrency);

  // 2026-07-07 forensic-audit fix: headline = sum of the close-date Res/Com split
  // (was closeRate.soldValue/soldCount — the old all-sold-stages number, which
  // contradicted the split and the Close Date definition).
  const soldValueHeadline = dashboard.soldValueSplit.residential + dashboard.soldValueSplit.commercial;
  updateKpiCard("sold-value", formatCurrency(soldValueHeadline), `${dashboard.window.label} · closed by close date`);
  updateKpiSplit("sold-value", dashboard.soldValueSplit, formatCompactCurrency);

  const jobsSoldHeadline = dashboard.jobsSoldSplit.residential + dashboard.jobsSoldSplit.commercial;
  updateKpiCard("jobs-sold", String(jobsSoldHeadline), `${dashboard.window.label} · jobs closed in period`);
  updateKpiSplit("jobs-sold", dashboard.jobsSoldSplit, (value) => String(value));

  // AR-truth fix (2026-07-03, fix 4): job-count-weighted overall snapshot rate from
  // the loader — never the unweighted Res/Com mean.
  const overallCloseRatePct = ((dashboard.closeRateSnapshotOverall ?? 0) * 100).toFixed(0);
  updateKpiCard("close-rate", `${overallCloseRatePct}%`);
  updateKpiSplit("close-rate", dashboard.closeRateSplit, (value) => `${(value * 100).toFixed(0)}%`);

  updateKpiCard("new-leads", String(dashboard.newLeadsCount));
  updateKpiSplit("new-leads", dashboard.newLeadsSplit, (value) => String(value));

  updateKpiCard("ar-outstanding", formatCurrency(dashboard.arTotal));

  const covered = dashboard.marginByRegion.reduce((sum, row) => sum + row.coverage.jobsWithCostData, 0);
  const total = dashboard.marginByRegion.reduce((sum, row) => sum + row.coverage.totalJobsInSlice, 0);
  const avgMargin =
    covered > 0 ? dashboard.marginByRegion.reduce((sum, row) => sum + row.marginPct * row.coverage.jobsWithCostData, 0) / covered : 0;
  updateKpiCard("margin", covered > 0 ? `${avgMargin.toFixed(0)}%` : "—", covered === 0 ? "No cost data available yet" : `${covered} of ${total} jobs have cost data`);
  // 2026-07-07: a segment with 0 cost-data coverage shows "—", not a misleading "0%".
  const marginResEl = document.querySelector<HTMLElement>(`[data-kpi-split="margin-residential"]`);
  if (marginResEl) marginResEl.textContent = dashboard.marginCoverageSplit.residential > 0 ? `${dashboard.marginPctSplit.residential.toFixed(0)}%` : "—";
  const marginComEl = document.querySelector<HTMLElement>(`[data-kpi-split="margin-commercial"]`);
  if (marginComEl) marginComEl.textContent = dashboard.marginCoverageSplit.commercial > 0 ? `${dashboard.marginPctSplit.commercial.toFixed(0)}%` : "—";

  // 2026-07-07 forensic-audit fix: blended overall (approved-count-weighted), not
  // residential-only — the prior `res || com` understated the overall average ticket.
  const avgTicketCount = dashboard.averageTicket.residential.count + dashboard.averageTicket.commercial.count;
  const averageTicketHeadline =
    avgTicketCount > 0
      ? (dashboard.averageTicket.residential.avgTicket * dashboard.averageTicket.residential.count +
          dashboard.averageTicket.commercial.avgTicket * dashboard.averageTicket.commercial.count) / avgTicketCount
      : 0;
  updateKpiCard("average-ticket", formatCurrency(averageTicketHeadline));
  updateKpiSplit(
    "average-ticket",
    { residential: dashboard.averageTicket.residential.avgTicket, commercial: dashboard.averageTicket.commercial.avgTicket },
    formatCompactCurrency,
  );

  // 2026-07-07: Signed (7d) — jobs signed (entered Approved) in the trailing 7 days.
  updateKpiCard("signed-7d", String(dashboard.signed7d.count), `${formatCurrency(dashboard.signed7d.value)} signed · last 7 days`);
  updateKpiSplit("signed-7d", dashboard.signed7d.countSplit, (value) => String(value));
}

// ---------------------------------------------------------------------------
// Trailing-7-day 7-pill row (fix round item 4, 2026-07-02) — a fixed always-current
// strip between the KPI grid and the charts. Text-node update only (dense pills never
// change count, unlike the location rows), obeys the D-13 filter bar, intentionally
// ignores the D-03 window-selector token.
// ---------------------------------------------------------------------------

const TRANSITION_PILL_KEYS = ["leadToProspect", "prospectToApproved", "approvedToInvoiced", "invoicedToClosed"] as const;
type TransitionPillKey = (typeof TRANSITION_PILL_KEYS)[number];

const TRANSITION_PILL_LABELS: Record<TransitionPillKey, { title: string; secondary: string | null }> = {
  leadToProspect: { title: "Lead → Prospect", secondary: null },
  prospectToApproved: { title: "Prospect → Approved", secondary: "collected" },
  approvedToInvoiced: { title: "Approved → Invoiced", secondary: "AR" },
  invoicedToClosed: { title: "Invoiced → Closed", secondary: "AR" },
};

function updateTransitionPill(key: TransitionPillKey, pill: TransitionPill) {
  const valueEl = document.querySelector<HTMLElement>(`[data-t7-val="${key}"]`);
  if (valueEl) valueEl.textContent = formatCurrency(pill.value);

  const labels = TRANSITION_PILL_LABELS[key];
  const subEl = document.querySelector<HTMLElement>(`[data-t7-sub="${key}"]`);
  if (subEl) {
    const jobsText = `${labels.title} · ${pill.count} job${pill.count === 1 ? "" : "s"}`;
    subEl.textContent = labels.secondary
      ? `${jobsText} · ${formatCompactCurrency(pill.secondaryValue ?? 0)} ${labels.secondary}`
      : jobsText;
  }

  const coverageEl = document.querySelector<HTMLElement>(`[data-t7-coverage="${key}"]`);
  if (coverageEl) coverageEl.textContent = pill.coverageNote;
}

function renderTrailing7d(dashboard: ExecutivePipelineDashboard) {
  for (const key of TRANSITION_PILL_KEYS) {
    updateTransitionPill(key, dashboard.trailing7d[key]);
  }

  const arEl = document.querySelector<HTMLElement>('[data-t7-val="totalOutstandingAr"]');
  if (arEl) arEl.textContent = formatCurrency(dashboard.trailing7d.totalOutstandingAr);

  const agingEl = document.querySelector<HTMLElement>('[data-t7-val="highestArAgingDays"]');
  if (agingEl) agingEl.textContent = `${dashboard.trailing7d.highestArAgingDays}d`;

  // Keep the Highest AR Aging job deep-link in sync on filter change (2026-07-07):
  // the oldest-open-invoice job differs per filter, so update/create/remove the link.
  const agingPill = agingEl?.closest(".epl-t7-pill") ?? null;
  if (agingPill) {
    let link = agingPill.querySelector<HTMLAnchorElement>("[data-t7-ar-joblink]");
    const job = dashboard.highestArAgingJob;
    if (job) {
      if (!link) {
        link = document.createElement("a");
        link.className = "epl-t7-joblink";
        link.setAttribute("data-t7-ar-joblink", "");
        link.title = "Open this job in the office breakdown below";
        agingPill.append(link);
      }
      link.dataset.accountKey = job.accountKey;
      link.dataset.jobId = job.jobId;
      link.href = `#office-${job.accountKey}`;
      link.textContent = job.jobNumber ? `Job ${job.jobNumber}` : "View job";
    } else if (link) {
      link.remove();
    }
  }

  const collectedEl = document.querySelector<HTMLElement>('[data-t7-val="totalMoniesCollectedThisWeek"]');
  if (collectedEl) collectedEl.textContent = formatCurrency(dashboard.trailing7d.totalMoniesCollectedThisWeek);
}

// Checkpoint round 3, item 3/7: the per-location account bar rows carry queue
// values + a snapshot close rate that change on every filter/poll refresh, so they
// need a full DOM rebuild (unlike the flat KPI text nodes above). Rebuilds preserve
// each row's open/closed <details> state and DOES NOT touch the lazy-loaded jobs
// table inside an already-open row (that table is refreshed separately by
// refetchDashboard's loadLocationJobs call for open rows).
const QUEUE_LABELS: Record<QueueName, string> = {
  leads: "Leads",
  prospects: "Prospects",
  approved: "Approved",
  invoiced: "Invoiced",
  closed: "Closed",
};
const QUEUE_ORDER: QueueName[] = ["leads", "prospects", "approved", "invoiced", "closed"];

function renderLocationRows(dashboard: ExecutivePipelineDashboard) {
  if (!locationsList) return;

  const marginByAccount = new Map(dashboard.marginByRegion.map((row) => [row.dimension, row]));
  const rollupByAccount = new Map(dashboard.locationRollup.map((row) => [row.accountKey, row]));
  const freshnessByAccount = new Map(dashboard.freshness.map((badge) => [badge.accountKey, badge]));

  const openState = new Map<string, boolean>();
  for (const details of locationDetailsList) {
    if (details.dataset.accountKey) openState.set(details.dataset.accountKey, details.open);
  }

  for (const details of locationDetailsList) {
    const accountKey = details.dataset.accountKey;
    if (!accountKey) continue;

    const rollup = rollupByAccount.get(accountKey);
    const margin = marginByAccount.get(accountKey);
    const freshness = freshnessByAccount.get(accountKey);
    const stale = freshness ? freshness.tone !== "ready" : false;

    // Round 3, item D: the stale marker lives INSIDE .epl-location-name (after the
    // account-name text span), not as a sibling grid cell — the account-bar grid has
    // exactly 5 fixed columns (chev, name, queues, mini, bar) and an extra sibling
    // would silently misalign every other row's columns.
    const staleMarker = details.querySelector<HTMLElement>(".epl-stale-marker");
    if (stale && !staleMarker) {
      const marker = document.createElement("span");
      marker.className = "epl-stale-marker";
      marker.textContent = "stale";
      details.querySelector(".epl-location-name-text")?.after(marker);
    } else if (!stale && staleMarker) {
      staleMarker.remove();
    }

    const queuesByName = new Map((rollup?.queues ?? []).map((q) => [q.queue, q]));
    const queuesWrap = details.querySelector<HTMLElement>(".epl-queues");
    if (queuesWrap) {
      queuesWrap.replaceChildren();
      for (const queue of QUEUE_ORDER) {
        const q = queuesByName.get(queue);
        const count = q?.count ?? 0;
        const value = q?.value ?? (queue === "leads" ? null : 0);

        const span = document.createElement("span");
        span.className = "epl-queue";
        span.dataset.queue = queue;

        const strong = document.createElement("strong");
        strong.textContent = value === null ? String(count) : formatCompactCurrency(value);

        const label = document.createElement("span");
        label.textContent = `${QUEUE_LABELS[queue]}${value !== null ? ` (${count})` : ""}`;

        span.append(strong, label);
        queuesWrap.append(span);
      }
    }

    const closeRatePct = (((rollup?.closeRateSnapshot ?? 0) * 100)).toFixed(0);
    const marginPct = margin?.marginPct ?? 0;
    const coverageLabel = margin
      ? margin.coverage.jobsWithCostData > 0
        ? `${margin.coverage.jobsWithCostData}/${margin.coverage.totalJobsInSlice}`
        : "no cost data"
      : "no data";
    const marginDisplay = coverageLabel === "no cost data" || coverageLabel === "no data" ? "—" : `${marginPct.toFixed(0)}%`;

    const miniItems = details.querySelectorAll<HTMLElement>(".epl-mini > div");
    if (miniItems[0]) {
      const strong = miniItems[0].querySelector("strong");
      if (strong) strong.textContent = `${closeRatePct}%`;
    }
    if (miniItems[1]) {
      const strong = miniItems[1].querySelector("strong");
      const span = miniItems[1].querySelector("span");
      if (strong) strong.textContent = marginDisplay;
      if (span) span.textContent = `Margin · ${coverageLabel}`;
    }
    if (miniItems[2]) {
      const strong = miniItems[2].querySelector("strong");
      if (strong) strong.textContent = formatCurrency(rollup?.arValue ?? 0);
    }

    const barFill = details.querySelector<HTMLElement>(".epl-bar-fill");
    if (barFill) barFill.style.width = `${Math.max(0, Math.min(100, marginPct))}%`;
    const bar = details.querySelector<HTMLElement>(".epl-bar");
    if (bar) bar.title = `${marginPct.toFixed(0)}% margin`;

    // Preserve open/closed state — never force-collapse on a filter change/poll.
    details.open = openState.get(accountKey) ?? details.open;
  }
}

async function refetchDashboard(params: URLSearchParams, options: { preserveDrilldown?: boolean } = {}) {
  if (kpiGrid) kpiGrid.setAttribute("aria-busy", "true");

  try {
    const response = await fetch(`/api/executive/pipeline.json?${params.toString()}`, {
      headers: { accept: "application/json" },
    });
    if (!response.ok) return;

    const dashboard = (await response.json()) as ExecutivePipelineDashboard;
    currentDashboard = dashboard;
    mountCharts(dashboard);
    renderKpis(dashboard);
    renderTrailing7d(dashboard);
    updateStatusStrip(dashboard);
    renderLocationRows(dashboard);

    // Silent poll and filter changes both re-render in place; the poll path
    // (preserveDrilldown) must NOT reset the user's active filters or close an
    // open drill-down (D-11 / UI-SPEC Auto-refresh & filter-change UX). Filter
    // changes DO invalidate the per-location job cache since the filter (type/rep)
    // affects which jobs a location row would show.
    if (!options.preserveDrilldown) {
      loadedLocations.clear();
      for (const details of locationDetailsList) {
        if (details.open) void loadLocationJobs(details);
      }
    } else {
      // Poll path: refresh the job table of any already-open row in place (the
      // aggregate KPIs/queues just changed above; the open drill-down should stay
      // current too), without resetting which rows are open.
      for (const details of locationDetailsList) {
        if (details.open && details.dataset.accountKey) {
          loadedLocations.delete(details.dataset.accountKey);
          void loadLocationJobs(details);
        }
      }
    }
  } catch {
    // Network/parse failure: leave the last-good render in place (never crash the tab).
  } finally {
    if (kpiGrid) kpiGrid.removeAttribute("aria-busy");
  }
}

if (filterForm) {
  filterForm.addEventListener("change", () => {
    void refetchDashboard(currentFilterParams());
  });
}

if (resetButton) {
  resetButton.addEventListener("click", () => {
    if (!filterForm) return;
    filterForm.reset();
    for (const select of Array.from(filterForm.querySelectorAll<HTMLSelectElement>("select[data-filter]"))) {
      if (select.name === "window") continue; // window keeps its own default, not forced to "all"
      select.value = "all";
    }
    void refetchDashboard(currentFilterParams());
  });
}

// ---------------------------------------------------------------------------
// Silent auto-refresh poll (D-11) — conservative 5-minute cadence
// ---------------------------------------------------------------------------

const POLL_INTERVAL_MS = 5 * 60_000;

setInterval(() => {
  void refetchDashboard(currentFilterParams(), { preserveDrilldown: true });
}, POLL_INTERVAL_MS);

// ---------------------------------------------------------------------------
// Initial mount
// ---------------------------------------------------------------------------

mountCharts(currentDashboard);
renderTrailing7d(currentDashboard);
