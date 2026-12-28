import assert from "node:assert/strict";
import { test } from "node:test";
import { hasIncomingPayment, paymentCheckWindow, paymentGaps } from "../src/payment-schedule.ts";
import type { Payment } from "../src/types.ts";

const local = (day: string, time: string) => Date.parse(`${day}T${time}:00+02:00`);
const payment = (at: number, status: Payment["status"] = "succeeded"): Payment => ({
  id: "1", reference: "p1", provider: "MTN", status, amount: null, at, reason: null, type: null,
});

test("payment checks follow Zambia weekday and weekend hours", () => {
  for (const [day, start, end] of [
    ["2026-12-28", "08:00", "17:00"],
    ["2026-12-29", "08:00", "17:00"],
    ["2026-12-30", "08:00", "17:00"],
    ["2026-12-31", "08:00", "17:00"],
    ["2027-01-01", "08:00", "17:00"],
    ["2027-01-02", "09:00", "13:00"],
    ["2027-01-03", "07:00", "10:00"],
  ] as const) {
    const opening = local(day, start);
    const closing = local(day, end);
    assert.equal(paymentCheckWindow(opening), null);
    assert.equal(paymentCheckWindow(opening + 899_999), null);
    assert.deepEqual(paymentCheckWindow(opening + 900_000), { from: opening, to: opening + 900_000 });
    assert.deepEqual(paymentCheckWindow(closing), { from: closing - 900_000, to: closing });
    assert.equal(paymentCheckWindow(closing + 1), null);
  }
});

test("any settled payment in the 15-minute interval prevents a quiet alert", () => {
  const from = local("2026-12-28", "08:00");
  const to = from + 900_000;
  assert.equal(hasIncomingPayment([], from, to), false);
  assert.equal(hasIncomingPayment([payment(from - 1), payment(to)], from, to), false);
  assert.equal(hasIncomingPayment([payment(from)], from, to), true);
  assert.equal(hasIncomingPayment([payment(to - 1, "failed")], from, to), true);
});

test("payment gaps identify last payment, resumption and ongoing silence", () => {
  const start = local("2026-12-28", "08:00");
  const minute = 60_000;
  const records = [payment(start + 2 * minute), payment(start + 20 * minute), payment(start + 21 * minute)];
  assert.deepEqual(paymentGaps(records, start, start + 40 * minute), [
    { from: start + 2 * minute, to: start + 20 * minute, lastPaymentAt: start + 2 * minute, resumedAt: start + 20 * minute },
    { from: start + 21 * minute, to: start + 40 * minute, lastPaymentAt: start + 21 * minute, resumedAt: null },
  ]);
  assert.deepEqual(paymentGaps([], start, start + 15 * minute), [
    { from: start, to: start + 15 * minute, lastPaymentAt: null, resumedAt: null },
  ]);
  assert.deepEqual(paymentGaps([], start, start + 15 * minute - 1), []);
  assert.deepEqual(paymentGaps([payment(start - 1), payment(start + 20 * minute)], start, start + 15 * minute), [
    { from: start, to: start + 15 * minute, lastPaymentAt: null, resumedAt: null },
  ]);
});
