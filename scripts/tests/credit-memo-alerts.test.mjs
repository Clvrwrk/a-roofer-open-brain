import assert from "node:assert/strict";
import test from "node:test";
import { alertMessages, weeklyMessage } from "../credit-memo-alerts.mjs";

const alert = (n, over = {}) => ({
  alert_id: `a${n}`, stage: "14d_critical", vendor_slug: "abc-supply", invoice_number: `${n}-001`, expected_credit: n,
  sent_at: "2026-12-01T00:00:00Z", candidate: null, hold_status: "proposed", already_released_to_pay: false, ...over,
});

test("a backlog becomes one critical message per vendor and keeps every alert id", () => {
  const out = alertMessages([...Array(20)].map((_, i) => alert(i + 1)));
  assert.equal(out.length, 1);
  assert.equal(out[0].alertIds.length, 20);
  assert.match(out[0].text, /ABC Supply: 20 requests, \$210\.00/);
  assert.match(out[0].text, /and 5 more/);
});

test("critical comes first and a hold is only ever proposed", () => {
  const out = alertMessages([alert(1, { stage: "48h", hold_status: null }), alert(2), alert(3, { already_released_to_pay: true, candidate: "9-001" })]);
  assert.match(out[0].text, /CRITICAL/);
  assert.match(out[0].text, /hold payment on 1 original invoice until the credit arrives\. No hold is in place until a person/);
  assert.match(out[0].text, /1 original invoice has already gone out for payment/);
  assert.match(out[0].text, /credit 9-001 arrived for a different amount/);
  assert.doesNotMatch(out[1].text, /hold/);
});

test("the weekly notice names each vendor's open request, and is skipped when there is none", () => {
  const text = weeklyMessage({ summary: { open_requests: { srs: { invoices: 1, credit: 9 }, "abc-supply": { invoices: 2, credit: 1234.5 } } }, exceptions: [{}, {}] });
  assert.match(text, /ABC Supply: 2 invoices, \$1,234\.50/);
  assert.match(text, /SRS Distribution: 1 invoice, \$9\.00/);
  assert.match(text, /2 lines could not be decided/);
  assert.equal(weeklyMessage({ summary: { open_requests: {} } }), null);
});
