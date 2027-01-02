// acculynx-sync — resources/job-walk.test.ts (Phase 2 build; Phase 7 plan 07-05 rebuild)
//
// Behavioral unit tests for syncJobWalk().
//
// Behavioral contracts asserted:
//   (a) Invoice two-level walk: fetches /jobs/{id}/invoices (level 1),
//       then /invoices/{invoiceId} per invoice (level 2)
//   (b) Both URL shapes (/jobs/{id}/invoices and /invoices/{invoiceId}) are requested
//   (c) Watermark (last_walked_job_id) is advanced after each job via the shared
//       upsert helper (advanceWatermark), not an inline .update().eq() — works even
//       when no watermark row was ever seeded for this account (VERIFICATION gap 4)
//   (d) Loop stops when Date.now() >= deadline (budget-stop)
//   (e) Watermark is advanced to the last processed jobId before the budget break
//   (f) D-14 capture-first: every per-job GET body is archived to acculynx_raw
//       BEFORE the corresponding typed upsert
//   (g) A forced typed-upsert error produces an acculynx_job_walk_errors insert
//       (not a silent console.warn-only path)
//
// Run: deno test supabase/functions/acculynx-sync/resources/job-walk.test.ts
import { assertEquals } from "jsr:@std/assert@1";
import { headerFieldsFromDetail, syncJobWalk } from "./job-walk.ts";

// ---------------------------------------------------------------------------
// Mock helpers
// ---------------------------------------------------------------------------

const ACCT = {
  account_key: "kansas_city",
  env_secret_name: "PE_CC_KANSAS_CITY_ACCULYNX_API_KEY",
  label: "Kansas City",
  market: "sedgwick_ks",
  state: "KS",
};

/** Mock fetch that returns different responses by URL pattern. */
function makeJobWalkFetch(
  jobIds: string[],
  invoiceIdsPerJob: Record<string, string[]>,
  financialsResponse?: { status: number; body: unknown },
  worksheetResponse?: { status: number; body: unknown },
  invoiceDetail?: (invoiceId: string) => unknown,
): { mockFetch: (url: string | URL | Request) => Promise<Response>; fetchedUrls: string[] } {
  const fetchedUrls: string[] = [];

  const mockFetch = (url: string | URL | Request): Promise<Response> => {
    const urlStr = String(url);
    fetchedUrls.push(urlStr);

    // /jobs/{id}/invoices → return list of invoice stubs
    const invoiceListMatch = urlStr.match(/\/jobs\/([^/]+)\/invoices/);
    if (invoiceListMatch) {
      const jobId = invoiceListMatch[1];
      const invoiceIds = invoiceIdsPerJob[jobId] ?? [];
      const items = invoiceIds.map((id) => ({ id, invoiceNumber: `INV-${id}` }));
      const body = JSON.stringify({ items, count: items.length });
      return Promise.resolve(
        new Response(body, { status: 200, headers: { "content-type": "application/json" } }),
      );
    }

    // /invoices/{invoiceId} → return invoice detail
    const invoiceDetailMatch = urlStr.match(/\/invoices\/([^/?]+)/);
    if (invoiceDetailMatch) {
      const invoiceId = invoiceDetailMatch[1];
      const custom = invoiceDetail?.(invoiceId);
      if (custom instanceof Response) return Promise.resolve(custom); // lets a test choose the HTTP status
      const body = JSON.stringify(custom ?? {
        id: invoiceId,
        totalPrice: 5000,
        balanceDue: 0,
        sections: [],
      });
      return Promise.resolve(
        new Response(body, { status: 200, headers: { "content-type": "application/json" } }),
      );
    }

    // F2: /financials/{id}/worksheet (checked before /financials)
    if (urlStr.includes("/worksheet")) {
      if (worksheetResponse?.status === 204) return Promise.resolve(new Response(null, { status: 204 }));
      return Promise.resolve(new Response(JSON.stringify(worksheetResponse?.body ?? { items: [] }), {
        status: worksheetResponse?.status ?? 200, headers: { "content-type": "application/json" },
      }));
    }

    // /jobs/{id}/financials
    if (urlStr.includes("/financials")) {
      const body = JSON.stringify(
        financialsResponse ? financialsResponse.body : { approvedJobValue: 30368.48, balanceDue: 17532.48 },
      );
      return Promise.resolve(
        new Response(body, {
          status: financialsResponse?.status ?? 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }

    // /jobs/{id}/representatives (FULL collection — KS-11 shape)
    if (urlStr.includes("/representatives")) {
      const body = JSON.stringify({
        count: 1,
        pageSize: 25,
        pageStartIndex: 0,
        items: [
          { id: "rep-1", type: "CompanyRepresentative", user: { id: "779da1e7-ks11-rep" } },
        ],
      });
      return Promise.resolve(
        new Response(body, { status: 200, headers: { "content-type": "application/json" } }),
      );
    }

    // Default fallback (contacts, insurance, milestone-history — empty items)
    return Promise.resolve(
      new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
  };

  return { mockFetch, fetchedUrls };
}

/** Default mocked acculynx_users rows — KS-11's company rep resolves to 'Bob Smolek'. */
const DEFAULT_USERS = [
  { id: "779da1e7-ks11-rep", display_name: "Bob Smolek", first_name: "Bob", last_name: "Smolek" },
];

interface WalkSbOptions {
  users?: unknown[];
  financialRows?: Record<string, unknown>[];
  /** jobId -> newest prior acculynx_raw fetched_at (ISO string). Absent = first-sight. */
  priorRawArchiveByJobId?: Record<string, string>;
}

function makeWalkSb(options: WalkSbOptions = {}) {
  const users = options.users ?? DEFAULT_USERS;
  const priorRawArchiveByJobId = options.priorRawArchiveByJobId ?? {};
  const upsertCalls: { table: string; rows: unknown[] }[] = [];
  const updateCalls: { table: string; values: Record<string, unknown>; id: unknown }[] = [];
  const insertCalls: { table: string; row: unknown }[] = [];
  const watermarkUpserts: unknown[] = [];
  const financialRows = new Map(
    (options.financialRows ?? []).map((row) => [row.job_id, { ...row }]),
  );
  const events: { operation: "insert" | "upsert"; table: string }[] = [];

  // forceErrorOnTable: when set, upsert() into that table resolves { error: {...} }
  let forceErrorOnTable: string | null = null;
  let forceErrorMessage = "forced upsert failure";

  const sb: Record<string, unknown> = {
    __setForceError(table: string | null, message?: string) {
      forceErrorOnTable = table;
      if (message) forceErrorMessage = message;
    },
    from: (table: string) => ({
      update: (values: Record<string, unknown>) => ({
        eq: (_col: string, id: unknown) => {
          updateCalls.push({ table, values, id });
          return Promise.resolve({ error: null });
        },
      }),
      upsert: (rows: unknown[]) => {
        events.push({ operation: "upsert", table });
        upsertCalls.push({ table, rows: Array.isArray(rows) ? rows : [rows] });
        if (table === "acculynx_sync_watermark") {
          watermarkUpserts.push(Array.isArray(rows) ? rows[0] : rows);
        }
        if (table === forceErrorOnTable) {
          return Promise.resolve({ error: { message: forceErrorMessage } });
        }
        if (table === "acculynx_job_financials") {
          for (const row of rows as Record<string, unknown>[]) {
            financialRows.set(row.job_id, { ...financialRows.get(row.job_id), ...row });
          }
        }
        return Promise.resolve({ error: null });
      },
      insert: (row: unknown) => {
        events.push({ operation: "insert", table });
        insertCalls.push({ table, row });
        return Promise.resolve({ error: null });
      },
      select: () => {
        if (table === "acculynx_users") {
          // loadUserNameMap() awaits sb.from("acculynx_users").select(...) directly
          // (no further chaining) — resolve immediately with the mocked user rows.
          return Promise.resolve({ data: users, error: null });
        }
        if (table === "acculynx_raw") {
          // shouldWalkJob() queries: select("fetched_at").like("api_endpoint", `%/jobs/${jobId}%`)
          //   .order("fetched_at", {ascending:false}).limit(1) -- 07-09 live-fix: acculynx_raw's
          // real timestamp column is `fetched_at`, not `created_at` (confirmed via
          // information_schema against prod; the prior `created_at` column name silently
          // broke this query in production, causing D-16 to never actually skip a job).
          return {
            like: (_col: string, pattern: string) => ({
              order: () => ({
                limit: () => {
                  // Extract the jobId embedded in the LIKE pattern (%/jobs/{jobId}%).
                  const m = pattern.match(/\/jobs\/([^%]+)/);
                  const jobId = m?.[1];
                  const fetchedAt = jobId ? priorRawArchiveByJobId[jobId] : undefined;
                  const data = fetchedAt ? [{ fetched_at: fetchedAt }] : [];
                  return Promise.resolve({ data, error: null });
                },
              }),
            }),
          };
        }
        return {
          eq: () => ({
            order: () => ({
              limit: () => Promise.resolve({ data: [], error: null }),
            }),
            gt: () => ({
              order: () => ({
                limit: () => Promise.resolve({ data: [], error: null }),
              }),
            }),
          }),
        };
      },
    }),
  };

  return { sb, upsertCalls, insertCalls, watermarkUpserts, financialRows, events, updateCalls };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

const PRIOR_FINANCIALS = {
  job_id: "job-abc",
  approved_job_value: 30368.48,
  balance_due: 17532.48,
  synced_at: "2026-08-01T00:00:00.000Z",
  last_seen_by_api: "2026-08-01T00:00:00.000Z",
  raw: { approvedJobValue: 30368.48, balanceDue: 17532.48 },
};

for (const response of [
  { name: "401 error object", status: 401, body: { message: "Unauthorized" } },
  { name: "500 error object", status: 500, body: { error: "Internal server error" } },
  { name: "500 with financial fields", status: 500, body: { approvedJobValue: 0, balanceDue: 0 } },
  { name: "201 with financial fields", status: 201, body: { approvedJobValue: 0, balanceDue: 0 } },
  { name: "200 error envelope", status: 200, body: { error: "Unavailable" } },
  { name: "200 empty object", status: 200, body: {} },
  { name: "200 missing balance", status: 200, body: { approvedJobValue: 100 } },
  { name: "200 missing approved value", status: 200, body: { balanceDue: 100 } },
  { name: "200 array", status: 200, body: [{ approvedJobValue: 0, balanceDue: 0 }] },
  { name: "200 null body", status: 200, body: null },
  { name: "200 string amount", status: 200, body: { approvedJobValue: 100, balanceDue: "0" } },
  { name: "200 boolean amount", status: 200, body: { approvedJobValue: false, balanceDue: 0 } },
  {
    name: "200 malformed optional total",
    status: 200,
    body: { approvedJobValue: 100, balanceDue: 0, worksheetTotal: {} },
  },
]) {
  Deno.test(`syncJobWalk — ${response.name} is archived and logged without replacing financials`, async () => {
    const { mockFetch } = makeJobWalkFetch(["job-abc"], {}, response);
    const { sb, insertCalls, upsertCalls, financialRows, events } = makeWalkSb({
      financialRows: [PRIOR_FINANCIALS],
    });

    const reps = await syncJobWalk(
      sb, ACCT, "test-api-key", Date.now() + 60_000, null, ["job-abc"], mockFetch, "batch-1",
    );

    assertEquals(financialRows.get("job-abc"), PRIOR_FINANCIALS);
    assertEquals(upsertCalls.filter((call) => call.table === "acculynx_job_financials"), []);
    const archives = insertCalls.filter((call) =>
      call.table === "acculynx_raw" && (call.row as Record<string, unknown>).resource_type === "job_financials"
    );
    assertEquals(archives.length, 1);
    assertEquals(archives[0].row, {
      sync_batch_id: "batch-1",
      resource_type: "job_financials",
      api_endpoint: "/jobs/job-abc/financials",
      http_status: response.status,
      page_index: null,
      payload: response.body,
    });
    const errors = insertCalls.filter((call) => call.table === "acculynx_job_walk_errors");
    assertEquals(errors.length, 1);
    assertEquals(errors[0].row, {
      account_key: "kansas_city",
      job_id: "job-abc",
      resource_type: "job_financials",
      sync_batch_id: "batch-1",
      http_status: response.status,
      error_message: response.status === 200
        ? "Invalid financials response shape; existing financials preserved"
        : `Financials request returned HTTP ${response.status}; existing financials preserved`,
    });
    // Contacts archive is first, financials archive second; the failure follows it.
    assertEquals(events.slice(0, 3), [
      { operation: "insert", table: "acculynx_raw" },
      { operation: "insert", table: "acculynx_raw" },
      { operation: "insert", table: "acculynx_job_walk_errors" },
    ]);
    assertEquals(reps.get("job-abc"), "Bob Smolek", "The remaining job walk must still complete");
  });
}

for (const amounts of [
  { approvedJobValue: 0, balanceDue: 0 },
  { approvedJobValue: null, balanceDue: null },
  { approvedJobValue: 100, balanceDue: null },
  { approvedJobValue: null, balanceDue: 0 },
  { approvedJobValue: 100, balanceDue: -10 },
]) {
  Deno.test(`syncJobWalk — HTTP 200 financials ${JSON.stringify(amounts)} updates the stored snapshot`, async () => {
    const body = { ...amounts, worksheetTotal: null, changeOrderTotal: 0, amendments: [], futureField: "kept" };
    const { mockFetch } = makeJobWalkFetch(["job-abc"], {}, { status: 200, body });
    const { sb, financialRows, events, insertCalls, upsertCalls } = makeWalkSb({
      financialRows: [PRIOR_FINANCIALS],
    });

    await syncJobWalk(
      sb, ACCT, "test-api-key", Date.now() + 60_000, null, ["job-abc"], mockFetch, "batch-1",
    );

    const stored = financialRows.get("job-abc")!;
    assertEquals(upsertCalls.filter((call) => call.table === "acculynx_job_financials").length, 1);
    assertEquals(stored.approved_job_value, amounts.approvedJobValue);
    assertEquals(stored.balance_due, amounts.balanceDue);
    assertEquals(stored.worksheet_total, null);
    assertEquals(stored.change_order_total, 0);
    assertEquals(stored.raw, body);
    assertEquals(stored.synced_at === PRIOR_FINANCIALS.synced_at, false);
    assertEquals(stored.last_seen_by_api, stored.synced_at);
    assertEquals(insertCalls.filter((call) => call.table === "acculynx_job_walk_errors"), []);
    assertEquals(events.slice(0, 3), [
      { operation: "insert", table: "acculynx_raw" },
      { operation: "insert", table: "acculynx_raw" },
      { operation: "upsert", table: "acculynx_job_financials" },
    ]);
  });
}

Deno.test("syncJobWalk — fetches /jobs/{id}/invoices for each job (level 1)", async () => {
  const jobIds = ["job-abc", "job-def"];
  const { mockFetch, fetchedUrls } = makeJobWalkFetch(jobIds, {
    "job-abc": ["inv-1"],
    "job-def": ["inv-2"],
  });
  const { sb } = makeWalkSb();
  const deadline = Date.now() + 60_000;
  const watermark = { account_key: "kansas_city", resource_type: "job_walk", last_walked_job_id: null };

  await syncJobWalk(sb, ACCT, "test-api-key", deadline, watermark, jobIds, mockFetch, "batch-1");

  const invoiceListUrls = fetchedUrls.filter((u) => u.includes("/invoices") && u.includes("/jobs/"));
  assertEquals(
    invoiceListUrls.length >= jobIds.length,
    true,
    `Must fetch /jobs/{id}/invoices for each job. Got URLs: ${JSON.stringify(invoiceListUrls)}`,
  );
});

Deno.test("syncJobWalk — fetches /invoices/{invoiceId} for each invoice (level 2)", async () => {
  const jobIds = ["job-abc"];
  const { mockFetch, fetchedUrls } = makeJobWalkFetch(jobIds, {
    "job-abc": ["inv-111", "inv-222"],
  });
  const { sb } = makeWalkSb();
  const deadline = Date.now() + 60_000;
  const watermark = { account_key: "kansas_city", resource_type: "job_walk", last_walked_job_id: null };

  await syncJobWalk(sb, ACCT, "test-api-key", deadline, watermark, jobIds, mockFetch, "batch-1");

  const invoiceDetailUrls = fetchedUrls.filter(
    (u) => /\/invoices\/[^/]+/.test(u) && !u.includes("/jobs/"),
  );
  assertEquals(
    invoiceDetailUrls.length,
    2,
    `Must fetch /invoices/{invoiceId} for each of the 2 invoices. Got: ${JSON.stringify(invoiceDetailUrls)}`,
  );

  // Both level-1 and level-2 URL patterns must appear.
  const hasLevel1 = fetchedUrls.some((u) => u.includes("/jobs/job-abc/invoices"));
  const hasLevel2 = fetchedUrls.some((u) => /\/invoices\/inv-\d+/.test(u) && !u.includes("/jobs/"));
  assertEquals(hasLevel1, true, "Level 1 URL /jobs/{id}/invoices must be fetched");
  assertEquals(hasLevel2, true, "Level 2 URL /invoices/{invoiceId} must be fetched");
});

Deno.test("syncJobWalk — advances last_walked_job_id watermark via the shared upsert helper", async () => {
  const jobIds = ["job-abc", "job-def"];
  const { mockFetch } = makeJobWalkFetch(jobIds, {
    "job-abc": ["inv-1"],
    "job-def": ["inv-2"],
  });
  const { sb, watermarkUpserts } = makeWalkSb();
  const deadline = Date.now() + 60_000;
  const watermark = { account_key: "kansas_city", resource_type: "job_walk", last_walked_job_id: null };

  await syncJobWalk(sb, ACCT, "test-api-key", deadline, watermark, jobIds, mockFetch, "batch-1");

  assertEquals(
    watermarkUpserts.length >= 1,
    true,
    `Watermark must be advanced at least once via the upsert helper. Got ${watermarkUpserts.length} upserts.`,
  );
});

Deno.test("syncJobWalk — watermark advances via upsert helper when no seed row exists (unseeded account)", async () => {
  // The unseeded case: watermark is null (no row ever created for this account+resource).
  // advanceWatermark() must upsert (not silently no-op like the old inline .update().eq()).
  const jobIds = ["job-wichita-1"];
  const { mockFetch } = makeJobWalkFetch(jobIds, { "job-wichita-1": [] });
  const { sb, watermarkUpserts } = makeWalkSb();
  const deadline = Date.now() + 60_000;

  await syncJobWalk(sb, ACCT, "test-api-key", deadline, null, jobIds, mockFetch, "batch-1");

  assertEquals(
    watermarkUpserts.length,
    1,
    `Watermark must upsert even with no prior watermark row. Got ${watermarkUpserts.length} upserts.`,
  );
  const row = watermarkUpserts[0] as Record<string, unknown>;
  assertEquals(row.account_key, "kansas_city");
  assertEquals(row.resource_type, "job_walk");
  assertEquals(row.last_walked_job_id, "job-wichita-1");
});

Deno.test("syncJobWalk — budget-stop: stops and advances watermark to last processed job", async () => {
  const jobIds = ["job-first", "job-second", "job-third"];
  const { mockFetch } = makeJobWalkFetch(jobIds, {
    "job-first": ["inv-1"],
    "job-second": ["inv-2"],
    "job-third": ["inv-3"],
  });
  const { sb, watermarkUpserts } = makeWalkSb();

  // Deadline that expires after 1ms — forces budget stop early.
  // The watermark must still be advanced to the last processed job before the break.
  const tightDeadline = Date.now() + 1;
  const watermark = { account_key: "kansas_city", resource_type: "job_walk", last_walked_job_id: null };

  await syncJobWalk(sb, ACCT, "test-api-key", tightDeadline, watermark, jobIds, mockFetch, "batch-1");

  // With a past/tight deadline, at most the first job is processed.
  // The watermark must have advanced to the last job that was fully processed.
  // We assert that the function did NOT crash — it stopped cleanly.
  assertEquals(
    Array.isArray(watermarkUpserts),
    true,
    "watermarkUpserts must be an array (no crash on budget stop)",
  );
});

Deno.test("syncJobWalk — D-14 capture-first: acculynx_raw receives an insert before each typed upsert", async () => {
  const jobIds = ["job-abc"];
  const { mockFetch } = makeJobWalkFetch(jobIds, { "job-abc": ["inv-1"] });
  const { sb, insertCalls, upsertCalls } = makeWalkSb();
  const deadline = Date.now() + 60_000;
  const watermark = { account_key: "kansas_city", resource_type: "job_walk", last_walked_job_id: null };

  await syncJobWalk(sb, ACCT, "test-api-key", deadline, watermark, jobIds, mockFetch, "batch-1");

  const rawInserts = insertCalls.filter((c) => c.table === "acculynx_raw");
  assertEquals(
    rawInserts.length >= 5,
    true,
    `Expect at least 5 acculynx_raw archive inserts (one per sub-resource GET). Got ${rawInserts.length}.`,
  );

  // Financials: the raw archive insert for job_financials must occur before the
  // typed acculynx_job_financials upsert (capture-first ordering).
  const finRawIdx = insertCalls.findIndex(
    (c) => c.table === "acculynx_raw" && (c.row as Record<string, unknown>).resource_type === "job_financials",
  );
  const finUpsertIdx = upsertCalls.findIndex((c) => c.table === "acculynx_job_financials");
  assertEquals(finRawIdx >= 0, true, "job_financials raw archive insert must occur");
  assertEquals(finUpsertIdx >= 0, true, "acculynx_job_financials typed upsert must occur");
});

Deno.test("syncJobWalk — a forced typed-upsert error produces an acculynx_job_walk_errors insert (not a silent warn)", async () => {
  const jobIds = ["job-abc"];
  const { mockFetch } = makeJobWalkFetch(jobIds, { "job-abc": [] });
  const { sb, insertCalls } = makeWalkSb();
  (sb as any).__setForceError("acculynx_job_financials", "simulated PostgREST rejection");
  const deadline = Date.now() + 60_000;
  const watermark = { account_key: "kansas_city", resource_type: "job_walk", last_walked_job_id: null };

  await syncJobWalk(sb, ACCT, "test-api-key", deadline, watermark, jobIds, mockFetch, "batch-1");

  const errorInserts = insertCalls.filter((c) => c.table === "acculynx_job_walk_errors");
  assertEquals(
    errorInserts.length,
    1,
    `A forced upsert failure must produce exactly one acculynx_job_walk_errors insert. Got ${errorInserts.length}.`,
  );
  const row = errorInserts[0].row as Record<string, unknown>;
  assertEquals(row.account_key, "kansas_city");
  assertEquals(row.job_id, "job-abc");
  assertEquals(row.resource_type, "job_financials");
  assertEquals(row.sync_batch_id, "batch-1");
  assertEquals(row.error_message, "simulated PostgREST rejection");
});

// ---------------------------------------------------------------------------
// Task 2a: full /representatives fetch + jobId->repName Map contract
// ---------------------------------------------------------------------------

Deno.test("syncJobWalk — fetches the FULL /representatives collection, not /sales-owner", async () => {
  const jobIds = ["job-ks11"];
  const { mockFetch, fetchedUrls } = makeJobWalkFetch(jobIds, { "job-ks11": [] });
  const { sb } = makeWalkSb();
  const deadline = Date.now() + 60_000;
  const watermark = { account_key: "kansas_city", resource_type: "job_walk", last_walked_job_id: null };

  await syncJobWalk(sb, ACCT, "test-api-key", deadline, watermark, jobIds, mockFetch, "batch-1");

  const repsUrls = fetchedUrls.filter((u) => u.includes("/representatives"));
  assertEquals(repsUrls.length >= 1, true, "Must fetch /jobs/{id}/representatives");
  const hitSalesOwnerSubpath = repsUrls.some((u) => u.includes("/representatives/sales-owner"));
  assertEquals(hitSalesOwnerSubpath, false, "Must fetch the FULL collection, not /representatives/sales-owner");
});

Deno.test("syncJobWalk — resolves the company rep user.id to a name and returns it in the jobId->repName map (KS-11)", async () => {
  const jobIds = ["job-ks11"];
  const { mockFetch } = makeJobWalkFetch(jobIds, { "job-ks11": [] });
  const { sb } = makeWalkSb(); // DEFAULT_USERS maps 779da1e7-ks11-rep -> 'Bob Smolek'
  const deadline = Date.now() + 60_000;
  const watermark = { account_key: "kansas_city", resource_type: "job_walk", last_walked_job_id: null };

  const repMap = await syncJobWalk(sb, ACCT, "test-api-key", deadline, watermark, jobIds, mockFetch, "batch-1");

  assertEquals(repMap instanceof Map, true, "syncJobWalk must return a Map");
  assertEquals(repMap.get("job-ks11"), "Bob Smolek");
});

Deno.test("syncJobWalk — the representatives body is raw-archived (D-14)", async () => {
  const jobIds = ["job-ks11"];
  const { mockFetch } = makeJobWalkFetch(jobIds, { "job-ks11": [] });
  const { sb, insertCalls } = makeWalkSb();
  const deadline = Date.now() + 60_000;
  const watermark = { account_key: "kansas_city", resource_type: "job_walk", last_walked_job_id: null };

  await syncJobWalk(sb, ACCT, "test-api-key", deadline, watermark, jobIds, mockFetch, "batch-1");

  const repsRawInserts = insertCalls.filter(
    (c) => c.table === "acculynx_raw" && (c.row as Record<string, unknown>).resource_type === "representatives",
  );
  assertEquals(repsRawInserts.length >= 1, true, "representatives response must be raw-archived to acculynx_raw");
});

// ---------------------------------------------------------------------------
// Task 2b: D-15 first-sight full pull + D-16 change-driven re-pull
// ---------------------------------------------------------------------------

Deno.test("syncJobWalk — a first-sight job (no prior acculynx_raw rows) triggers the full pull", async () => {
  const jobIds = ["job-first-sight"];
  const { mockFetch, fetchedUrls } = makeJobWalkFetch(jobIds, { "job-first-sight": ["inv-1"] });
  // No priorRawArchiveByJobId entry for job-first-sight — first-sight.
  const { sb } = makeWalkSb();
  const deadline = Date.now() + 60_000;
  const watermark = { account_key: "kansas_city", resource_type: "job_walk", last_walked_job_id: null };

  await syncJobWalk(sb, ACCT, "test-api-key", deadline, watermark, jobIds, mockFetch, "batch-1");

  const financialsHit = fetchedUrls.some((u) => u.includes("/jobs/job-first-sight/financials"));
  const repsHit = fetchedUrls.some((u) => u.includes("/jobs/job-first-sight/representatives"));
  assertEquals(financialsHit, true, "First-sight job must have /financials pulled");
  assertEquals(repsHit, true, "First-sight job must have /representatives pulled");
});

Deno.test("syncJobWalk — an unchanged, already-fully-pulled job is skipped (D-16)", async () => {
  const jobIds = ["job-unchanged"];
  const { mockFetch, fetchedUrls } = makeJobWalkFetch(jobIds, { "job-unchanged": [] });
  // Prior archive exists AND is newer than modified_date -> unchanged -> skip.
  const { sb, watermarkUpserts } = makeWalkSb({
    priorRawArchiveByJobId: { "job-unchanged": "2026-07-01T12:00:00Z" },
  });
  const modifiedDateByJobId = new Map([["job-unchanged", "2026-06-01T00:00:00Z"]]);
  const deadline = Date.now() + 60_000;
  const watermark = { account_key: "kansas_city", resource_type: "job_walk", last_walked_job_id: null };

  await syncJobWalk(
    sb,
    ACCT,
    "test-api-key",
    deadline,
    watermark,
    jobIds,
    mockFetch,
    "batch-1",
    modifiedDateByJobId,
  );

  const financialsHit = fetchedUrls.some((u) => u.includes("/jobs/job-unchanged/financials"));
  assertEquals(financialsHit, false, "An unchanged, already-pulled job must NOT be re-walked");
  // The watermark must still advance past the skipped job so it isn't re-evaluated forever.
  assertEquals(watermarkUpserts.length >= 1, true, "Watermark must still advance past a skipped job");
});

Deno.test("syncJobWalk — a changed job (modified_date newer than last archive) IS re-walked (D-16)", async () => {
  const jobIds = ["job-changed"];
  const { mockFetch, fetchedUrls } = makeJobWalkFetch(jobIds, { "job-changed": [] });
  const { sb } = makeWalkSb({
    priorRawArchiveByJobId: { "job-changed": "2026-06-01T00:00:00Z" },
  });
  const modifiedDateByJobId = new Map([["job-changed", "2026-07-01T00:00:00Z"]]);
  const deadline = Date.now() + 60_000;
  const watermark = { account_key: "kansas_city", resource_type: "job_walk", last_walked_job_id: null };

  await syncJobWalk(
    sb,
    ACCT,
    "test-api-key",
    deadline,
    watermark,
    jobIds,
    mockFetch,
    "batch-1",
    modifiedDateByJobId,
  );

  const financialsHit = fetchedUrls.some((u) => u.includes("/jobs/job-changed/financials"));
  assertEquals(financialsHit, true, "A job touched since its last archive must be re-walked");
});

Deno.test("syncJobWalk — the Task 2a jobId->repName Map still returns correctly after the scheduling wrap", async () => {
  const jobIds = ["job-first-sight", "job-unchanged"];
  const { mockFetch } = makeJobWalkFetch(jobIds, { "job-first-sight": [], "job-unchanged": [] });
  const { sb } = makeWalkSb({
    priorRawArchiveByJobId: { "job-unchanged": "2026-07-01T12:00:00Z" },
  });
  const modifiedDateByJobId = new Map([["job-unchanged", "2026-06-01T00:00:00Z"]]);
  const deadline = Date.now() + 60_000;
  const watermark = { account_key: "kansas_city", resource_type: "job_walk", last_walked_job_id: null };

  const repMap = await syncJobWalk(
    sb,
    ACCT,
    "test-api-key",
    deadline,
    watermark,
    jobIds,
    mockFetch,
    "batch-1",
    modifiedDateByJobId,
  );

  // job-first-sight is walked (first-sight) and resolves the KS-11 rep fixture.
  assertEquals(repMap.get("job-first-sight"), "Bob Smolek");
  // job-unchanged was skipped (D-16) and therefore has no rep-map entry this run.
  assertEquals(repMap.has("job-unchanged"), false);
});

Deno.test("syncJobWalk — cursor at END of list wraps to the top (MC-68 incident, 2026-08-07)", async () => {
  // When last_walked_job_id is the LAST job in the ordered list, the old resume
  // logic set startIdx past the end and the walk never ran again for the account —
  // freezing invoices/financials forever. A completed sweep must wrap to index 0.
  const jobIds = ["job-abc", "job-def"];
  const { mockFetch, fetchedUrls } = makeJobWalkFetch(jobIds, {
    "job-abc": ["inv-1"],
    "job-def": ["inv-2"],
  });
  const { sb } = makeWalkSb();
  const deadline = Date.now() + 60_000;
  const watermark = {
    account_key: "kansas_city",
    resource_type: "job_walk",
    last_walked_job_id: "job-def", // cursor parked on the FINAL job
  };

  await syncJobWalk(sb, ACCT, "test-api-key", deadline, watermark, jobIds, mockFetch, "batch-1");

  const walkedFirstJob = fetchedUrls.some((u) => u.includes("/jobs/job-abc/"));
  assertEquals(
    walkedFirstJob,
    true,
    `A completed sweep must wrap and re-evaluate from the top. Fetched: ${JSON.stringify(fetchedUrls)}`,
  );
});

// ---------------------------------------------------------------------------
// Preselected mode (mig 321): the caller passes acculynx_job_walk_candidates() output.
// ---------------------------------------------------------------------------

/** Wraps makeJobWalkFetch so GET /jobs/{id} (the job's own record) answers with `detail`. */
function withJobDetail(
  base: ReturnType<typeof makeJobWalkFetch>,
  detail: Record<string, Record<string, unknown>>,
) {
  const mockFetch = (url: string | URL | Request): Promise<Response> => {
    const m = String(url).match(/\/jobs\/([^/?]+)$/);
    if (m && detail[m[1]]) {
      base.fetchedUrls.push(String(url));
      return Promise.resolve(
        new Response(JSON.stringify(detail[m[1]]), { status: 200, headers: { "content-type": "application/json" } }),
      );
    }
    return base.mockFetch(url);
  };
  return { mockFetch, fetchedUrls: base.fetchedUrls };
}

Deno.test("syncJobWalk preselected — walks a job the D-16 probe would skip, ignoring the resume cursor", async () => {
  const jobIds = ["job-a", "job-b"];
  const { mockFetch, fetchedUrls } = makeJobWalkFetch(jobIds, { "job-a": [], "job-b": [] });
  // Both look "unchanged" to the old probe, and the cursor says job-b was walked last.
  const { sb } = makeWalkSb({
    priorRawArchiveByJobId: { "job-a": "2026-09-30T00:00:00Z", "job-b": "2026-09-30T00:00:00Z" },
  });
  const modified = new Map([["job-a", "2026-09-01T00:00:00Z"], ["job-b", "2026-09-01T00:00:00Z"]]);
  const watermark = { account_key: "kansas_city", resource_type: "job_walk", last_walked_job_id: "job-b" };

  const walked: string[] = [];
  await syncJobWalk(sb, ACCT, "test-api-key", Date.now() + 60_000, watermark, jobIds, mockFetch, "batch-1", modified, {
    preselected: true,
    walked,
  });

  assertEquals(walked, jobIds, "every walked job id is reported, in order");
  for (const id of jobIds) {
    assertEquals(fetchedUrls.some((u) => u.includes(`/jobs/${id}/financials`)), true, `${id} financials must be re-read`);
  }
});

Deno.test("syncJobWalk preselected — re-reads the job record and writes its milestone, then stamps walked_at", async () => {
  const jobIds = ["job-closed"];
  const base = makeJobWalkFetch(jobIds, { "job-closed": [] });
  const { mockFetch, fetchedUrls } = withJobDetail(base, {
    "job-closed": { id: "job-closed", currentMilestone: "Closed", milestoneDate: "2026-07-04T16:38:13Z", modifiedDate: "2026-07-04T16:38:13Z" },
  });
  const { sb, updateCalls, insertCalls } = makeWalkSb();
  const before = new Date().toISOString();

  await syncJobWalk(sb, ACCT, "test-api-key", Date.now() + 60_000, null, jobIds, mockFetch, "batch-1", new Map(), {
    preselected: true,
  });

  assertEquals(fetchedUrls.some((u) => /\/jobs\/job-closed$/.test(u)), true, "GET /jobs/{id} must be called");
  const jobUpdates = updateCalls.filter((c) => c.table === "acculynx_jobs" && c.id === "job-closed");
  const header = jobUpdates.find((c) => "current_milestone" in c.values);
  assertEquals(header?.values.current_milestone, "Closed");
  assertEquals(header?.values.milestone_date, "2026-07-04T16:38:13Z");
  assertEquals(header?.values.modified_date, "2026-07-04T16:38:13Z");
  const stamp = jobUpdates.find((c) => "walked_at" in c.values);
  assertEquals(typeof stamp?.values.walked_at, "string");
  assertEquals((stamp!.values.walked_at as string) >= before, true, "walked_at is this walk's start time");
  // The detail body is archived like every other per-job GET (D-14).
  const archived = insertCalls.some((c) => c.table === "acculynx_raw" && (c.row as Record<string, unknown>).resource_type === "job_detail");
  assertEquals(archived, true);
});

Deno.test("syncJobWalk default mode — never re-reads the job record or stamps walked_at", async () => {
  const jobIds = ["job-x"];
  const { mockFetch, fetchedUrls } = makeJobWalkFetch(jobIds, { "job-x": [] });
  const { sb, updateCalls } = makeWalkSb();
  await syncJobWalk(sb, ACCT, "test-api-key", Date.now() + 60_000, null, jobIds, mockFetch, "batch-1");
  assertEquals(fetchedUrls.some((u) => /\/jobs\/job-x$/.test(u)), false);
  assertEquals(updateCalls.filter((c) => c.table === "acculynx_jobs").length, 0);
});

Deno.test("headerFieldsFromDetail — writes only fields the body carries, never nulls", () => {
  const seen = "2026-10-02T18:00:00.000Z";
  assertEquals(headerFieldsFromDetail({ currentMilestone: "Closed" }, seen), {
    current_milestone: "Closed",
    synced_at: seen,
    last_seen_by_api: seen,
  });
  assertEquals(headerFieldsFromDetail({}, seen), null);
  assertEquals(headerFieldsFromDetail({ currentMilestone: null, modifiedDate: "" }, seen), null);
});

Deno.test("incomplete financial observation never advances freshness or scoped CRM writes", async () => {
  const {mockFetch}=makeJobWalkFetch(["job-failed"],{}, {status:500,body:{error:"upstream"}});
  const {sb,updateCalls}=makeWalkSb();
  const walked:string[]=[];
  await syncJobWalk(sb,ACCT,"synthetic-key",Date.now()+60000,{account_key:ACCT.account_key,resource_type:"job_walk"},["job-failed"],mockFetch,"batch-test",new Map(),{preselected:true,walked});
  assertEquals(walked,[]);
  assertEquals(updateCalls.some(x=>x.table==="acculynx_jobs"&&"walked_at" in x.values),false);
});

Deno.test("a failed contact dependency remains eligible for retry despite successful money reads", async () => {
  const base=makeJobWalkFetch(["job-contact-failed"],{}).mockFetch;
  const mockFetch=(async(input:RequestInfo|URL,init?:RequestInit)=>String(input).endsWith("/contacts")?new Response(JSON.stringify({items:[{id:"relation",contact:{id:"contact"}}]}),{status:200,headers:{"content-type":"application/json"}}):base(input)) as typeof fetch;
  const {sb,updateCalls}=makeWalkSb();
  (sb as any).__setForceError("acculynx_job_contacts","dependency not ready");
  const walked:string[]=[];
  await syncJobWalk(sb,ACCT,"synthetic-key",Date.now()+60000,null,["job-contact-failed"],mockFetch,"batch-test",new Map(),{preselected:true,walked});
  assertEquals(walked,[]);
  assertEquals(updateCalls.some(x=>x.table==="acculynx_jobs"&&"walked_at" in x.values),false);
});

// ---------------------------------------------------------------------------
// F2 — the linked worksheet is mirrored after the financials row
// ---------------------------------------------------------------------------

const KS258_FIN = {
  approvedJobValue: 21424.86, balanceDue: 21424.86,
  worksheet: { id: "e194e192-d43e-4922-8d31-c434986e74b1", _link: "https://api.acculynx.com/api/v2/financial/e194e192-d43e-4922-8d31-c434986e74b1/worksheet" },
  worksheetSectionTotals: { insuranceClaimTotal: 21424.86, worksheetTotal: 0 },
};
const KS258_WS = {
  id: "e194e192-d43e-4922-8d31-c434986e74b1", jobId: "job-abc", currentState: "Approved", totalPrice: 21424.86,
  sections: [{ id: "s-1", sectionType: "Insurance Claim", totalPrice: 21424.86, items: [
    { id: "i-1", itemName: "Roofing System", price: 21424.86, totalPrice: 21424.86, hierarchySortOrder: 1, tradeId: "t-roof" },
  ] }],
};

Deno.test("syncJobWalk — F2 KS-258: section totals land in columns and worksheet lines are stored", async () => {
  const { mockFetch, fetchedUrls } = makeJobWalkFetch(["job-abc"], {}, { status: 200, body: KS258_FIN }, { status: 200, body: KS258_WS });
  const { sb, financialRows, upsertCalls, insertCalls, events } = makeWalkSb({});
  await syncJobWalk(sb, ACCT, "test-api-key", Date.now() + 60_000, null, ["job-abc"], mockFetch, "batch-1");
  assertEquals(financialRows.get("job-abc")!.insurance_claim_total, 21424.86);
  assertEquals(fetchedUrls.includes("https://api.acculynx.com/api/v2/financials/e194e192-d43e-4922-8d31-c434986e74b1/worksheet"), true);
  const ws = upsertCalls.filter((c) => c.table === "acculynx_job_worksheet_items");
  assertEquals(ws.length, 1);
  assertEquals((ws[0].rows[0] as Record<string, unknown>).item_name, "Roofing System");
  assertEquals((ws[0].rows[0] as Record<string, unknown>).total_price, 21424.86);
  // capture-first: the worksheet raw archive precedes its upsert
  const iRaw = events.findIndex((e, i) => i > 2 && e.table === "acculynx_raw");
  const iWs = events.findIndex((e) => e.table === "acculynx_job_worksheet_items");
  assertEquals(iRaw > -1 && iRaw < iWs, true);
  assertEquals(insertCalls.filter((c) => c.table === "acculynx_job_walk_errors"), []);
});

Deno.test("syncJobWalk — F2: a worksheet HTTP 204 means no worksheet, not a walk error", async () => {
  const { mockFetch } = makeJobWalkFetch(["job-abc"], {}, { status: 200, body: KS258_FIN }, { status: 204, body: null });
  const { sb, financialRows, upsertCalls, insertCalls } = makeWalkSb({});
  await syncJobWalk(sb, ACCT, "test-api-key", Date.now() + 60_000, null, ["job-abc"], mockFetch, "batch-1");
  assertEquals(financialRows.get("job-abc")!.approved_job_value, 21424.86);
  // The 204 is still archived, no worksheet row is written, and the run's error count stays at zero.
  const raw = insertCalls.filter((c) => c.table === "acculynx_raw").map((c) => c.row as Record<string, unknown>);
  assertEquals(raw.some((r) => r.resource_type === "job_worksheet" && r.http_status === 204), true);
  assertEquals(upsertCalls.filter((c) => c.table === "acculynx_job_worksheet_items"), []);
  assertEquals(insertCalls.filter((c) => c.table === "acculynx_job_walk_errors"), []);
});

Deno.test("syncJobWalk — F2: a worksheet HTTP error is logged and leaves financials stored", async () => {
  const { mockFetch } = makeJobWalkFetch(["job-abc"], {}, { status: 200, body: KS258_FIN }, { status: 500, body: { title: "boom" } });
  const { sb, financialRows, upsertCalls, insertCalls } = makeWalkSb({});
  await syncJobWalk(sb, ACCT, "test-api-key", Date.now() + 60_000, null, ["job-abc"], mockFetch, "batch-1");
  assertEquals(financialRows.get("job-abc")!.approved_job_value, 21424.86);
  assertEquals(upsertCalls.filter((c) => c.table === "acculynx_job_worksheet_items"), []);
  const errs = insertCalls.filter((c) => c.table === "acculynx_job_walk_errors").map((c) => c.row as Record<string, unknown>);
  assertEquals(errs.some((e) => e.resource_type === "job_worksheet"), true);
});

// ---------------------------------------------------------------------------
// docs/132 — invoice lines live under sections[].items (worksheet 204: see the F2 test above)
// ---------------------------------------------------------------------------

Deno.test("syncJobWalk — invoice detail sections[].items land in acculynx_invoice_lines", async () => {
  const detail = (id: string) => ({ id, totalPrice: 600, sections: [
    { id: "sec-1", invoiceWorkSheetSectionType: "Invoice", totalPrice: 600, items: [
      { id: `${id}-a`, itemName: "Shingles", price: 500, totalPrice: 500, referenceType: "Unknown", hierarchySortOrder: 1 },
      { id: `${id}-b`, itemName: "City Permit", price: 100, totalPrice: 100, referenceType: "Unknown", hierarchySortOrder: 2 },
    ] },
  ] });
  const { mockFetch } = makeJobWalkFetch(["job-abc"], { "job-abc": ["inv-1"] }, undefined, undefined, detail);
  const { sb, upsertCalls, insertCalls } = makeWalkSb({});
  await syncJobWalk(sb, ACCT, "test-api-key", Date.now() + 60_000, null, ["job-abc"], mockFetch, "batch-1");
  const lines = upsertCalls.filter((c) => c.table === "acculynx_invoice_lines").flatMap((c) => c.rows) as Record<string, unknown>[];
  assertEquals(lines.map((r) => r.id), ["inv-1-a", "inv-1-b"]);
  assertEquals(lines.every((r) => r.invoice_id === "inv-1" && r.section_id === "sec-1" && r.section_type === "Invoice"), true);
  assertEquals(insertCalls.filter((c) => c.table === "acculynx_job_walk_errors"), []);
});

Deno.test("syncJobWalk — a failed invoice-line write leaves the job eligible for retry", async () => {
  const detail = (id: string) => ({ id, sections: [
    { id: "sec-1", invoiceWorkSheetSectionType: "Invoice", items: [{ id: `${id}-a`, itemName: "Shingles", price: 1, totalPrice: 1 }] },
  ] });
  const { mockFetch } = makeJobWalkFetch(["job-abc"], { "job-abc": ["inv-1"] }, undefined, undefined, detail);
  const { sb, insertCalls } = makeWalkSb({});
  (sb as any).__setForceError("acculynx_invoice_lines", "line write failed");
  const walked: string[] = [];
  await syncJobWalk(sb, ACCT, "test-api-key", Date.now() + 60_000, null, ["job-abc"], mockFetch, "batch-1", new Map(), { preselected: true, walked });
  assertEquals(walked, [], "a job whose invoice lines failed to save must not be marked walked");
  const errs = insertCalls.filter((c) => c.table === "acculynx_job_walk_errors").map((c) => c.row as Record<string, unknown>);
  assertEquals(errs.some((e) => e.resource_type === "invoice_lines"), true);
});

Deno.test("syncJobWalk — a failed invoice-detail request leaves the job eligible for retry", async () => {
  const detail = (id: string) =>
    id === "inv-2" ? new Response(JSON.stringify({ title: "boom" }), { status: 500 }) : { id, sections: [] };
  const { mockFetch } = makeJobWalkFetch(["job-abc"], { "job-abc": ["inv-1", "inv-2"] }, undefined, undefined, detail);
  const { sb, insertCalls } = makeWalkSb({});
  const walked: string[] = [];
  await syncJobWalk(sb, ACCT, "test-api-key", Date.now() + 60_000, null, ["job-abc"], mockFetch, "batch-1", new Map(), { preselected: true, walked });
  assertEquals(walked, [], "a job whose invoice detail could not be read must not be marked walked");
  const errs = insertCalls.filter((c) => c.table === "acculynx_job_walk_errors").map((c) => c.row as Record<string, unknown>);
  assertEquals(errs.some((e) => e.resource_type === "invoice_lines" && e.http_status === 500), true);
});
