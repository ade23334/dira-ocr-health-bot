import assert from "node:assert/strict";
import { test } from "node:test";
import { renderPaymentTimeline } from "../src/payment-timeline.ts";
import type { Payment } from "../src/types.ts";

test("payment timeline renders a line and reports a 15-minute gap", () => {
  const day = "2026-12-28";
  const start = Date.parse(day + "T08:00:00+02:00");
  const makePayment = (at: number): Payment => ({
    id: String(at), reference: String(at), provider: "MTN",
    status: "succeeded", amount: null, at, reason: null, type: null,
  });
  const html = renderPaymentTimeline(
    [makePayment(start), makePayment(start + 20 * 60_000)],
    day, start + 30 * 60_000,
  );
  assert.match(html, /Incoming payments ingested/);
  assert.match(html, /<polyline/);
  assert.match(html, /Payment gaps/);
  assert.match(html, /Resumed/);
});
