import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluate } from "../src/checks.ts";
import { loadConfig } from "../src/config.ts";
import { renderDashboard, type DashboardData } from "../src/dashboard.ts";
import { alertEmail } from "../src/email.ts";
import { normaliseOtp, sampleOtps } from "../src/source.ts";
import type { Job, Otp, Payment } from "../src/types.ts";

const T = { ...loadConfig({}).thresholds, paymentQuietMinutes: 0 };
const NOW = Date.UTC(2026, 11, 2, 8, 0, 0); // 10:00 in Zambia
const MIN = 60_000;

const otp = (i: number, o: Partial<Otp> = {}): Otp => ({
  id: String(i), reference: `LN-${i}`, purpose: "LOAN_CONSENT", status: "succeeded", at: NOW - (i + 1) * MIN, reason: null, ...o,
});
const run = (otps: Otp[]) => evaluate({ source: "live", jobs: [], otps, health: null, uptime: [], now: NOW }, T);
const checks = (r: ReturnType<typeof run>) => r.findings.map((f) => `${f.check}=${f.level}`);

test("OTPs: one failure warns; 3 in a row or 25% is critical", () => {
  const ok = Array.from({ length: 10 }, (_, i) => otp(i + 3));
  assert.deepEqual(checks(run(ok)), []);
  const one = run([otp(0, { status: "failed", reason: "SMS gateway timed out" }), ...ok]);
  assert.deepEqual(checks(one), ["otps-failed=warn"]);
  assert.match(one.findings[0]!.message, /1 OTP failed in the last 60 min; latest for LN-0 \(LOAN_CONSENT\): SMS gateway timed out/);
  const streak = [0, 1, 2].map((i) => otp(i, { status: "failed" }));
  assert.deepEqual(checks(run([...streak, ...Array.from({ length: 20 }, (_, i) => otp(i + 3))])), ["otps-consecutive=critical"]);
  assert.deepEqual(checks(run([...streak, ...ok.slice(0, 6)])), ["otps-rate=critical"]);
});

test("OTP alert email names OTPs in the subject and lists the failure", () => {
  const r = run([otp(0, { status: "failed", purpose: "HANDOVER", reference: "SALE-9", reason: "Invalid phone number" }), otp(1)]);
  const m = alertEmail(r, "alert", "");
  assert.match(m.subject, /^D2C Telcare \| DIRA OTP warning: 1 OTP failed/);
  assert.match(m.text, /Failed OTPs:\n .*SALE-9 {2}HANDOVER {2}Invalid phone number/);
});

test("normaliseOtp maps fields and statuses", () => {
  const live = loadConfig({ OTPS_FIELD_MAP: '{"purpose":"otp_type","reason":"error"}' }).live;
  assert.deepEqual(normaliseOtp({ id: 3, reference: "LN-3", otp_type: "consent", status: "UNDELIVERED", createdAt: 1000, error: "No network" }, live.otps),
    { id: "3", reference: "LN-3", purpose: "CONSENT", status: "failed", at: 1000, reason: "No network" });
  assert.equal(normaliseOtp({ status: "VERIFIED", createdAt: 1 }, live.otps)?.status, "succeeded");
  assert.equal(normaliseOtp({ status: "PENDING", createdAt: 1 }, live.otps), null);
});

test("sample OTPs are deterministic and mostly succeed", () => {
  const from = NOW - 7 * 864e5;
  const a = sampleOtps(from, NOW);
  assert.deepEqual(a, sampleOtps(from, NOW));
  const failRate = a.filter((o) => o.status === "failed").length / a.length;
  assert.ok(a.length > 300 && failRate > 0 && failRate < 0.06, `${a.length} OTPs, ${failRate} failed`);
});

const emptyReport = evaluate({ source: "live", jobs: [], health: null, uptime: [], now: NOW }, T);
const base: DashboardData = {
  day: "2026-12-02", today: "2026-12-02", source: "live", readAt: NOW, payments: [], otps: [], jobs: [], report: emptyReport, latest: null,
};
const pay = (o: Partial<Payment>): Payment => ({ id: "1", reference: "PAY-1", provider: "MTN", status: "succeeded", amount: 100, at: NOW, reason: null, type: "LOAN_REPAYMENT", ...o });
const job = (o: Partial<Job>): Job => ({ id: "1", reference: "OCR-1", module: "KYC refresh", status: "succeeded", startedAt: NOW, durationMs: 3000, errorCategory: null, retryStatus: null, ...o });

test("dashboard lists every failed payment and OTP of the day, escaped", () => {
  const html = renderDashboard({
    ...base,
    payments: [pay({ reference: "PAY-<b>", status: "failed", reason: "Insufficient funds", amount: 250 }), pay({ reference: "PAY-OK" })],
    otps: [otp(0, { status: "failed", reason: "SMS gateway timed out" }), otp(1)],
    latest: {
      level: "warn", checkedAt: new Date(NOW).toISOString(), findings: [{ check: "payments-failed", level: "warn", message: "1 payment failed" }],
      uptime: [{ url: "https://crmrdg.vercel.app/", ok: true, status: 200, latencyMs: 420, error: null }],
    },
  });
  assert.match(html, /Failed payments <span class="count critical">1<\/span>/);
  assert.match(html, /PAY-&#60;b&#62;/);
  assert.doesNotMatch(html, /PAY-OK/); // only failures are listed
  assert.match(html, /K250\.00/);
  assert.match(html, /Failed OTPs <span class="count critical">1<\/span>/);
  assert.match(html, /SMS gateway timed out/);
  assert.match(html, /Payment outcomes: 1 succeeded, 1 failed/);
  assert.match(html, /src="\/assets\/d2c-telcare-logo\.png" alt="D2C Telcare"/);
  assert.match(html, /OTP delivery: 1 sent, 1 failed/);
  assert.match(html, /System health: 1 online, 0 offline/);
  assert.match(html, /Payment volume by network/);
  assert.match(html, /Monitored site response time/);
  assert.match(html, /class="donut-total" x="56" y="53">100%<\/text>/);
  assert.match(html, /Right now/);
  assert.match(html, /<td class="ok">Up \(200\)<\/td>/);
  assert.doesNotMatch(html, /Sample data/);
});

test("dashboard shows OCR, tokens, queues and reversals with overview tiles", () => {
  const p = pay({ reference: "PAY-7", at: NOW - 30 * MIN });
  const report = evaluate({
    source: "live", jobs: [], payments: [p], health: null, uptime: [], now: NOW,
    tokens: [{ id: "t", reference: "TKN-9", provider: "SPARK", status: "failed", at: NOW - 5 * MIN, reason: "Device not found", paymentReference: "PAY-8" }],
    unallocated: [{ reference: "U-1", provider: "MTN", amount: 50, at: NOW - 30 * 3_600_000, reason: "Unknown account reference" }],
    refunds: [], reversals: [{ reference: "PAY-3", amount: 90, at: NOW - MIN, reason: "Clerical error" }],
  }, T);
  const html = renderDashboard({
    ...base, report, payments: [p],
    jobs: [job({ reference: "OCR-BAD", status: "failed", errorCategory: "Blurry image" }), job({ reference: "OCR-REV", status: "manual_review" }), job({})],
  });
  // Tiles: failed tokens + PAY-7 has no token = 2 token problems; 1 overdue unallocated; 1 reversal.
  assert.match(html, /href="#tokens"><div class="v critical">2<\/div><div class="l">Token problems/);
  assert.match(html, /href="#unallocated"><div class="v critical">1</);
  assert.match(html, /href="#reversals"><div class="v critical">1</);
  assert.match(html, /<section class="card" id="ocr"><h2>OCR scans <span class="count critical">1<\/span>/);
  assert.match(html, /OCR outcomes by module/);
  assert.match(html, /KYC refresh: 1 succeeded, 1 failed, 1 manual review/);
  assert.match(html, /Token outcomes by provider/);
  assert.match(html, /OCR-BAD/);
  assert.match(html, /OCR-REV/);
  assert.match(html, /TKN-9/);
  assert.match(html, /U-1/);
  assert.match(html, /Clerical error/);
});

test("dashboard: not-connected and error states, past days, sample banner", () => {
  const html = renderDashboard({ ...base, day: "2026-11-30", payments: null, otps: { error: "answered 500" }, source: "sample" });
  assert.match(html, /Not connected yet.*PAYMENTS_PATH/);
  assert.match(html, /Couldn't load OTPs: answered 500/);
  assert.match(html, /Not connected yet.*TOKENS_PATH/);
  assert.match(html, /whole day/);
  assert.match(html, /Sample data/);
  assert.match(html, /shown for today only/);
  assert.match(html, /href="\/dashboard\?day=2026-11-29"/);
  assert.doesNotMatch(html, /Right now/);
});
