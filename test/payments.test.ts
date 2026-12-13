import assert from "node:assert/strict";
import { test } from "node:test";
import { decide, formatText, signatureOf } from "../src/alert.ts";
import { evaluate, kwacha } from "../src/checks.ts";
import { loadConfig } from "../src/config.ts";
import { alertEmail, summaryEmail } from "../src/email.ts";
import { normalisePayment, samplePayments } from "../src/source.ts";
import type { Payment } from "../src/types.ts";

const cfg = loadConfig({});
const T = { ...cfg.thresholds, paymentQuietMinutes: 0 }; // quiet networks have their own tests
const NOW = Date.UTC(2026, 11, 2, 8, 0, 0); // 10:00 in Zambia

/** `statuses` newest first. */
function payments(statuses: Payment["status"][]): Payment[] {
  return statuses.map((status, i) => ({
    id: String(i), reference: `PAY-${i}`, provider: i % 2 ? "MTN" : "AIRTEL", status, amount: 100,
    at: NOW - (i + 1) * 60_000, reason: status === "failed" ? "Insufficient funds" : null,
  }));
}
const ok = (n: number) => Array<Payment["status"]>(n).fill("succeeded");
const run = (p: Payment[] | { error: string } | null) =>
  evaluate({ source: "live", jobs: [], payments: p, health: null, uptime: [], now: NOW }, T);

test("no failed payments: ok, totals still reported", () => {
  const r = run(payments(ok(10)));
  assert.equal(r.level, "ok");
  assert.equal(r.payments?.total, 10);
  assert.equal(r.payments?.failed, 0);
});

test("a single failed payment warns and names it", () => {
  const r = run(payments(["succeeded", "failed", ...ok(10)]));
  assert.equal(r.level, "warn");
  assert.deepEqual(r.findings.map((f) => f.check), ["payments-failed"]);
  assert.match(r.findings[0]!.message, /1 payment failed .*K100\.00.*PAY-1, MTN: Insufficient funds/);
  assert.deepEqual(r.payments?.failures.map((f) => f.reference), ["PAY-1"]);
  assert.equal(r.payments?.byProvider.MTN?.failed, 1);
});

test("a high failure rate or a run of failures is critical", () => {
  const rate = run(payments(["succeeded", "failed", "failed", "succeeded", "failed", "succeeded", "succeeded", "succeeded"]));
  assert.equal(rate.level, "critical");
  assert.deepEqual(rate.findings.map((f) => f.check), ["payments-rate"]);

  const streak = run(payments(["failed", "failed", "failed", ...ok(20)]));
  assert.equal(streak.level, "critical");
  assert.deepEqual(streak.findings.map((f) => f.check), ["payments-consecutive"]);
});

test("payments outside the window are ignored; warn threshold 0 turns the warning off", () => {
  const old = payments(["failed"]).map((p) => ({ ...p, at: NOW - 2 * 3_600_000 }));
  assert.equal(run(old).level, "ok");
  const quiet = evaluate({ source: "live", jobs: [], payments: payments(["succeeded", "failed", ...ok(10)]), health: null, uptime: [], now: NOW },
    { ...T, paymentFailuresWarn: 0 });
  assert.equal(quiet.level, "ok");
  assert.equal(quiet.payments?.failed, 1);
});

test("payment checks off (null) adds nothing; a load error is critical", () => {
  const off = run(null);
  assert.equal(off.payments, null);
  assert.equal(off.level, "ok");
  const err = run({ error: "answered 500" });
  assert.equal(err.level, "critical");
  assert.match(err.findings[0]!.message, /Couldn't load payments: answered 500/);
});

test("more failed payments at the same level don't re-alert until the reminder", () => {
  const first = run(payments(["failed", ...ok(10)]));
  const later = run(payments(["failed", "failed", ...ok(10)]));
  assert.equal(signatureOf(first), signatureOf(later));
  const prev = { level: first.level, signature: signatureOf(first), notifiedAt: NOW - 10 * 60_000 };
  assert.equal(decide(prev, later, 120, NOW), null);
});

test("normalisePayment maps fields and statuses, skips pending rows", () => {
  const live = loadConfig({ PAYMENTS_FIELD_MAP: '{"at":"paid_at","reason":"error_message"}', PAYMENTS_STATUS_MAP: '{"UNALLOCATED":"failed"}' }).live;
  const p = normalisePayment({ id: 7, reference: "MP123", provider: "airtel", status: "UNALLOCATED", amount: "250.5", paid_at: "2026-12-02T07:30:00Z", error_message: "Unknown phone number" }, live.payments);
  assert.deepEqual(p, { id: "7", reference: "MP123", provider: "AIRTEL", status: "failed", amount: 250.5, at: Date.parse("2026-12-02T07:30:00Z"), reason: "Unknown phone number", type: null });
  assert.equal(normalisePayment({ status: "PENDING", paid_at: "2026-12-02T07:30:00Z" }, live.payments), null);
  assert.equal(normalisePayment({ status: "declined", createdAt: 1 }, loadConfig({}).live.payments)?.status, "failed");
});

test("sample payments are deterministic, inside the window and mostly succeed", () => {
  const from = NOW - 7 * 24 * 3_600_000;
  const a = samplePayments(from, NOW);
  assert.deepEqual(a, samplePayments(from, NOW));
  assert.ok(a.every((p) => p.at >= from && p.at <= NOW));
  const failRate = a.filter((p) => p.status === "failed").length / a.length;
  assert.ok(a.length > 300 && failRate > 0 && failRate < 0.1, `${a.length} payments, ${failRate} failed`);
});

test("emails and chat text list the failed payments", () => {
  const r = run(payments(["failed", ...ok(5)]));
  const mail = alertEmail(r, "alert", "");
  assert.match(mail.subject, /1 payment failed/);
  assert.match(mail.text, /Failed payments:\n .*PAY-0 {2}AIRTEL {2}K100\.00 {2}Insufficient funds/);
  assert.match(mail.html, /<th[^>]*>Reason<\/th>/);
  assert.match(formatText(r, "alert", ""), /Payments: 6 · 1 failed \(17%\) · K100\.00 failed/);
  const summary = summaryEmail("2026-12-02", null, r, "");
  assert.match(summary.text, /Payments, the day\n- Payments: 6\n- Failed payments: 17% \(1\), K100\.00/);
});

test("kwacha formatting", () => {
  assert.equal(kwacha(1250), "K1,250.00");
  assert.equal(kwacha(null), "—");
});
