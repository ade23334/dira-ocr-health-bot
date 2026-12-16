import assert from "node:assert/strict";
import { test } from "node:test";
import { formatText } from "../src/alert.ts";
import { evaluate } from "../src/checks.ts";
import { loadConfig } from "../src/config.ts";
import { alertEmail } from "../src/email.ts";
import { renderPage } from "../src/page.ts";
import {
  normaliseRefund, normaliseReversal, normaliseToken, normaliseUnallocated,
  samplePayments, sampleRefunds, sampleReversals, sampleTokens, sampleUnallocated,
} from "../src/source.ts";
import type { CheckInput } from "../src/checks.ts";
import type { Payment, Refund, Reversal, Token, UnallocatedPayment } from "../src/types.ts";

const cfg = loadConfig({});
const T = cfg.thresholds;
const NOW = Date.UTC(2026, 11, 2, 8, 0, 0); // 10:00 in Zambia, inside active hours
const MIN = 60_000;
const HOUR = 60 * MIN;

const pay = (i: number, o: Partial<Payment> = {}): Payment => ({
  id: String(i), reference: `PAY-${i}`, provider: ["AIRTEL", "MTN", "ZAMTEL"][i % 3]!, status: "succeeded",
  amount: 100, at: NOW - (i + 15) * MIN, reason: null, type: "LOAN_REPAYMENT", ...o,
});
const tok = (p: Payment, o: Partial<Token> = {}): Token => ({
  id: `T${p.id}`, reference: `TKN-${p.id}`, provider: "SPARK", status: "succeeded", at: p.at + MIN, reason: null, paymentReference: p.reference, ...o,
});
const payments = Array.from({ length: 12 }, (_, i) => pay(i));
const run = (extra: Partial<CheckInput>, t = T) => evaluate({ source: "live", jobs: [], health: null, uptime: [], now: NOW, ...extra }, t);
const checks = (r: ReturnType<typeof run>) => r.findings.map((f) => `${f.check}=${f.level}`);

test("every payment has its token: ok", () => {
  const r = run({ payments, tokens: payments.map((p) => tok(p)) });
  assert.deepEqual(checks(r), []);
  assert.equal(r.tokens?.total, 12);
  assert.deepEqual(r.tokens?.missing, []);
});

test("a failed token warns; three in a row from one maker is critical", () => {
  const one = run({ payments, tokens: payments.map((p, i) => tok(p, i === 0 ? { status: "failed", reason: "Provider API timed out" } : {})) });
  assert.deepEqual(checks(one), ["tokens-failed=warn"]);
  assert.match(one.findings[0]!.message, /1 PAYGO token failed .*TKN-0, SPARK: Provider API timed out/);

  // 3 of 20 failed is under the 25% rate, but all of BIOLITE's latest failed.
  const twenty = Array.from({ length: 20 }, (_, i) => pay(i));
  const mixed = twenty.map((p, i) => tok(p, { provider: i < 3 ? "BIOLITE" : "SPARK", status: i < 3 ? "failed" : "succeeded" }));
  assert.deepEqual(checks(run({ payments: twenty, tokens: mixed })), ["tokens-provider:BIOLITE=critical"]);
});

test("a high token failure rate is critical", () => {
  const tokens = payments.map((p, i) => tok(p, { provider: ["A", "B", "C", "D"][i % 4]!, status: i % 3 === 0 ? "failed" : "succeeded" }));
  assert.deepEqual(checks(run({ payments, tokens })), ["tokens-rate=critical"]);
});

test("paid loan repayments with no token: warn, critical at 5; recent, failed and non-loan payments don't count", () => {
  const tokens = payments.slice(1).map((p) => tok(p));
  const r = run({ payments, tokens });
  assert.deepEqual(checks(r), ["tokens-missing=warn"]);
  assert.match(r.findings[0]!.message, /1 paid loan repayment got no token after 10 min \(oldest PAY-0, AIRTEL, K100\.00\)/);

  assert.deepEqual(checks(run({ payments, tokens: payments.slice(5).map((p) => tok(p)) })), ["tokens-missing=critical"]);

  const others = [
    pay(20, { at: NOW - 5 * MIN }), // too recent
    pay(21, { status: "failed", reason: "Insufficient funds" }),
    pay(22, { type: "CASH_SALE" }),
    pay(23, { type: null }),
  ];
  const quiet = run({ payments: [...payments, ...others], tokens: payments.map((p) => tok(p)) }, { ...T, paymentFailuresWarn: 0 });
  assert.deepEqual(checks(quiet), []);
});

test("a network with no payments for an hour in working hours is critical; all of them at once is one finding", () => {
  const noZamtel = payments.map((p) => (p.provider === "ZAMTEL" ? { ...p, provider: "MTN" } : p));
  assert.deepEqual(checks(run({ payments: noZamtel })), ["payments-quiet:ZAMTEL=critical"]);
  assert.match(run({ payments: noZamtel }).findings[0]!.message, /No ZAMTEL payments in the last 60 min/);
  assert.deepEqual(checks(run({ payments: [] })), ["payments-quiet=critical"]);
  // 23:00 in Zambia: outside active hours
  const night = evaluate({ source: "live", jobs: [], payments: [], health: null, uptime: [], now: Date.UTC(2026, 11, 2, 21) }, T);
  assert.deepEqual(checks(night), []);
});

test("unallocated payments: too many, or one open too long, warns", () => {
  const u = (i: number, hoursOld: number): UnallocatedPayment => ({ reference: `U-${i}`, provider: "MTN", amount: 50, at: NOW - hoursOld * HOUR, reason: null });
  assert.deepEqual(checks(run({ unallocated: [u(1, 2), u(2, 5)] })), []);
  const old = run({ unallocated: [u(1, 2), u(2, 30)] });
  assert.deepEqual(checks(old), ["unallocated-old=warn"]);
  assert.match(old.findings[0]!.message, /1 unallocated payment unresolved for over 24 h \(oldest U-2, 30 h, K50\.00\)/);
  const many = run({ unallocated: Array.from({ length: 10 }, (_, i) => u(i, 1)) });
  assert.deepEqual(checks(many), ["unallocated-count=warn"]);
  assert.equal(many.unallocated?.amount, 500);
});

test("refunds approved but not processed for 48 h warn", () => {
  const f = (status: Refund["status"], approvedHoursAgo: number | null): Refund => ({
    reference: `REF-${status}-${approvedHoursAgo}`, status, amount: 200, requestedAt: NOW - 100 * HOUR,
    approvedAt: approvedHoursAgo === null ? null : NOW - approvedHoursAgo * HOUR, reason: "Duplicate payment",
  });
  assert.deepEqual(checks(run({ refunds: [f("approved", 10), f("initiated", null), f("processed", 90)] })), []);
  const r = run({ refunds: [f("approved", 50), f("approved", 72)] });
  assert.deepEqual(checks(r), ["refunds-stuck=warn"]);
  assert.match(r.findings[0]!.message, /2 approved refunds not processed after 48 h \(oldest REF-approved-72, approved 3 days ago/);
  assert.equal(r.refunds?.open, 2);
});

test("five reversals in a day warn", () => {
  const rv = (i: number): Reversal => ({ reference: `PAY-${i}`, amount: 100, at: NOW - i * HOUR, reason: "Clerical error" });
  assert.deepEqual(checks(run({ reversals: [1, 2, 3, 4].map(rv) })), []);
  const r = run({ reversals: [1, 2, 3, 4, 5].map(rv) });
  assert.deepEqual(checks(r), ["reversals=warn"]);
  assert.match(r.findings[0]!.message, /5 payment reversals today \(K500\.00\)/);
});

test("a load error is critical; checks that are off add nothing", () => {
  const r = run({ tokens: { error: "answered 500" }, unallocated: null, refunds: undefined });
  assert.deepEqual(checks(r), ["tokens-data=critical"]);
  assert.match(r.findings[0]!.message, /Couldn't load PAYGO tokens: answered 500/);
  assert.equal(r.unallocated, null);
});

test("live rows are mapped through each endpoint's field and status maps", () => {
  const live = loadConfig({
    TOKENS_FIELD_MAP: '{"provider":"vendor","paymentReference":"payment_ref"}',
    UNALLOCATED_STATUS_MAP: '{"NEEDS_REVIEW":"open"}',
    REFUNDS_STATUS_MAP: '{"FINANCE_APPROVED":"approved"}',
  }).live;
  assert.deepEqual(normaliseToken({ id: 1, reference: "T1", vendor: "spark", status: "ISSUED", createdAt: "2026-12-02T07:00:00Z", payment_ref: "P1" }, live.tokens),
    { id: "1", reference: "T1", provider: "SPARK", status: "succeeded", at: Date.parse("2026-12-02T07:00:00Z"), reason: null, paymentReference: "P1" });
  assert.equal(normaliseToken({ status: "PENDING", createdAt: 1 }, live.tokens), null);

  assert.equal(normaliseUnallocated({ reference: "U1", receivedAt: 5, status: "NEEDS_REVIEW" }, live.unallocated)?.reference, "U1");
  assert.equal(normaliseUnallocated({ reference: "U2", receivedAt: 5 }, live.unallocated)?.reference, "U2"); // no status = open
  assert.equal(normaliseUnallocated({ reference: "U3", receivedAt: 5, status: "RESOLVED" }, live.unallocated), null);

  assert.deepEqual(normaliseRefund({ reference: "R1", status: "FINANCE_APPROVED", amount: "75", createdAt: 1, approvedAt: 2 }, live.refunds),
    { reference: "R1", status: "approved", amount: 75, requestedAt: 1, approvedAt: 2, reason: null });
  assert.equal(normaliseReversal({ reference: "V1", createdAt: "bad date" }, live.reversals), null);
});

test("sample data: deterministic, sensible volumes, and quiet in normal hours", () => {
  const from = NOW - 7 * 24 * HOUR;
  const p = samplePayments(from, NOW);
  const tk = sampleTokens(from, NOW);
  assert.deepEqual(tk, sampleTokens(from, NOW));
  const loans = p.filter((x) => x.status === "succeeded" && x.type === "LOAN_REPAYMENT").length;
  assert.ok(tk.length > loans * 0.95 && tk.length <= loans, `${tk.length} tokens for ${loans} repayments`);
  assert.ok(tk.every((x) => x.at >= from && x.at <= NOW));
  // About one reversal a day; refunds and unallocated queues stay small.
  assert.ok(sampleReversals(from, NOW).length < 20);
  assert.ok(sampleRefunds(NOW).length < 10);
  assert.ok(sampleUnallocated(NOW).length < 10);
});

test("emails, chat text and the web page show each section", () => {
  const tokens = payments.slice(1).map((p, i) => tok(p, i === 0 ? { status: "failed", reason: "Device not found" } : {}));
  const r = run({
    payments, tokens,
    unallocated: [{ reference: "U-1", provider: "MTN", amount: 50, at: NOW - 30 * HOUR, reason: "Unknown account reference" }],
    refunds: [], reversals: [],
  });
  const mail = alertEmail(r, "alert", "");
  for (const s of ["PAYGO tokens, last 60 min", "Failed tokens:", "Paid but no token:", "Unallocated payments (now)", "Overdue:", "Refunds (now)", "Reversals, today"]) {
    assert.ok(mail.text.includes(s), `email text has "${s}"`);
  }
  assert.match(mail.text, /TKN-1 {2}SPARK {2}PAY-1 {2}Device not found/);
  assert.match(mail.html, /Paid but no token/);
  assert.match(formatText(r, "alert", ""), /Tokens: 11 · 1 failed · 1 paid without a token/);
  const page = renderPage({ ...r, source: "sample" }, "");
  assert.match(page, /src="\/assets\/d2c-telcare-logo\.png" alt="D2C Telcare"/);
  assert.match(page, /<h2>Payments and other operational checks<\/h2>/);
  assert.ok(page.indexOf("Payments and other operational checks") < page.indexOf("<h2>By module</h2>"));
  assert.match(page, /<h2>Unallocated payments \(now\)<\/h2>/);
});
