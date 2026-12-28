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

test("dashboard pages keep payment, OTP and website data focused", () => {
  const data = {
    ...base,
    payments: [pay({ reference: "PAY-<b>", status: "failed", reason: "Insufficient funds", amount: 250 }), pay({ reference: "PAY-OK" })],
    otps: [otp(0, { status: "failed", reason: "SMS gateway timed out" }), otp(1)],
    latest: {
      level: "warn", checkedAt: new Date(NOW).toISOString(), findings: [
        { check: "payments-failed", level: "warn", message: "1 payment failed" },
        { check: "otps-failed", level: "warn", message: "1 OTP failed in the last 60 min; latest for SALE-17785 (HANDOVER): SMS gateway rejected the message" },
      ],
      uptime: [{ url: "https://crmrdg.vercel.app/", ok: true, status: 200, latencyMs: 420, error: null }],
    },
  };
  const payments = renderDashboard({ ...data, page: "payments" });
  const otps = renderDashboard({ ...data, page: "otps" });
  const overview = renderDashboard({ ...data, page: "overview" });
  const websites = renderDashboard({ ...data, page: "websites" });

  assert.match(payments, /Failed payments <span class="count critical">1<\/span>/);
  assert.match(payments, /PAY-&#60;b&#62;/);
  assert.doesNotMatch(payments, /PAY-OK/);
  assert.match(payments, /K250\.00/);
  assert.match(payments, /Payment outcomes: 1 succeeded, 1 failed/);
  assert.match(payments, /Payment volume by network/);
  assert.match(payments, /src="\/assets\/d2c-telcare-logo\.png" alt="D2C Telcare"/);
  assert.doesNotMatch(payments, /<section class="card" id="otps"/);

  assert.match(otps, /Failed OTPs <span class="count critical">1<\/span>/);
  assert.match(otps, /SMS gateway timed out/);
  assert.match(otps, /OTP delivery: 1 sent, 1 failed/);
  assert.match(otps, /<td>Loan Consent<\/td>/);
  assert.doesNotMatch(otps, /Payment outcomes/);
  assert.doesNotMatch(otps, /Token outcomes by provider/);

  assert.match(overview, /System health: 1 online, 0 offline/);
  assert.match(overview, /class="donut-total" x="56" y="53">100%<\/text>/);
  assert.match(overview, /Right now/);
  assert.match(overview, /<li class="warn">1 OTP failed in the last 60 min; latest for SALE-17785 \(HANDOVER\): SMS gateway rejected the message<\/li>/);
  assert.match(overview, /\.attention li\.warn\{border-color:var\(--warn\)\}/);

  assert.match(websites, /Monitored site response time/);
  assert.match(websites, /<td class="ok">Up \(200\)<\/td>/);
});

test("dashboard shows OCR, tokens, queues and reversals with overview tiles", () => {
  const p = pay({ reference: "PAY-7", at: NOW - 30 * MIN });
  const report = evaluate({
    source: "live", jobs: [], payments: [p], health: null, uptime: [], now: NOW,
    tokens: [{ id: "t", reference: "TKN-9", provider: "SPARK", status: "failed", at: NOW - 5 * MIN, reason: "Device not found", paymentReference: "PAY-8" }],
    unallocated: [{ reference: "U-1", provider: "MTN", amount: 50, at: NOW - 30 * 3_600_000, reason: "Unknown account reference" }],
    refunds: [], reversals: [{ reference: "PAY-3", amount: 90, at: NOW - MIN, reason: "Clerical error" }],
  }, T);
  const data = {
    ...base, report, payments: [p],
    jobs: [job({ reference: "OCR-BAD", status: "failed", errorCategory: "Blurry image" }), job({ reference: "OCR-REV", status: "manual_review" }), job({})],
  };
  const overview = renderDashboard({ ...data, page: "overview" });
  const tokens = renderDashboard({ ...data, page: "tokens" });
  const ocr = renderDashboard({ ...data, page: "ocr" });
  const queues = renderDashboard({ ...data, page: "queues" });

  assert.match(overview, /href="\/dashboard\?page=queues"><div class="v critical">1<\/div><div class="l">Unallocated, overdue/);
  assert.match(overview, /href="\/dashboard\?page=queues"><div class="v critical">1<\/div><div class="l">Reversals/);
  assert.doesNotMatch(overview, /class="tile[^"]*" href="\/dashboard\?page=(?:otps|tokens)/);

  assert.match(tokens, /Token outcomes by provider/);
  assert.match(tokens, /TKN-9/);
  assert.doesNotMatch(tokens, /<section class="card" id="otps"/);
  assert.doesNotMatch(tokens, /<section class="card" id="ocr"/);

  assert.match(ocr, /<section class="card" id="ocr"><h2>OCR scans <span class="count critical">1<\/span>/);
  assert.match(ocr, /OCR outcomes by module/);
  assert.match(ocr, /KYC refresh: 1 succeeded, 1 failed, 1 manual review/);
  assert.match(ocr, /OCR-BAD/);
  assert.match(ocr, /OCR-REV/);
  assert.doesNotMatch(ocr, /<section class="card" id="tokens"/);

  assert.match(queues, /U-1/);
  assert.match(queues, /Clerical error/);
  assert.doesNotMatch(queues, /<section class="card" id="otps"/);
});

test("dashboard: not-connected and error states, past days, sample banner", () => {
  const data = { ...base, day: "2026-11-30", payments: null, otps: { error: "answered 500" }, source: "sample" as const };
  const overview = renderDashboard({ ...data, page: "overview" });
  const payments = renderDashboard({ ...data, page: "payments" });
  const otps = renderDashboard({ ...data, page: "otps" });
  const tokens = renderDashboard({ ...data, page: "tokens" });
  const queues = renderDashboard({ ...data, page: "queues" });

  assert.match(payments, /Not connected yet.*PAYMENTS_PATH/);
  assert.match(otps, /Couldn't load OTPs: answered 500/);
  assert.match(tokens, /Not connected yet.*TOKENS_PATH/);
  assert.match(overview, /whole day/);
  assert.match(overview, /Sample data/);
  assert.match(queues, /shown for today only/);
  assert.match(overview, /href="\/dashboard\?page=overview&day=2026-11-29"/);
  assert.doesNotMatch(overview, /Right now/);
});

test("dashboard presents OTP purposes as readable delivery cards and includes sidebar navigation", () => {
  const otps = [
    ...Array.from({ length: 13 }, (_, i) => otp(i, { purpose: "LOAN_CONSENT" })),
    ...Array.from({ length: 8 }, (_, i) => otp(i + 13, { purpose: "HANDOVER" })),
  ];
  const html = renderDashboard({ ...base, otps, page: "otps" });

  assert.match(html, /class="sidebar-nav"/);
  assert.match(html, /href="\/dashboard\?page=otps"><svg/);
  assert.match(html, /href="\/dashboard\?page=tokens"><svg/);
  assert.match(html, /aria-current="page"/);
  assert.match(html, /class="hero"/);
  assert.match(html, /D2C TELCARE · OPERATIONS/);
  assert.match(html, /Geist:wght@400;500;600;700/);
  assert.match(html, /--ok:#0064ff;--warn:#00a3ff;--crit:#c62828/);
  assert.match(html, /OTP delivery/);
  assert.match(html, /Delivery by purpose/);
  assert.match(html, /Loan Consent<strong>13 generated · 0 failed<\/strong>/);
  assert.match(html, /Loan Consent/);
  assert.match(html, /Handover/);
  assert.match(html, /Loan Consent: 13 of 13 delivered/);
  assert.match(html, /Handover: 8 of 8 delivered/);
  assert.doesNotMatch(html, /LOAN_CONSENT|HANDOVER/);
  assert.doesNotMatch(html, /<section class="card" id="tokens"/);
});

test("payment ingestion chart groups settled records by Zambia hour on overview and payments", () => {
  const start = Date.parse("2026-12-02T00:00:00+02:00");
  const payments = [
    pay({ at: start + 15 * 60_000 }),
    pay({ at: start + 45 * 60_000, status: "failed" }),
    pay({ at: start + 3 * 3_600_000 }),
    pay({ at: start - 1 }),
  ];
  for (const page of ["overview", "payments"] as const) {
    const html = renderDashboard({ ...base, page, payments });
    assert.match(html, /Incoming payments ingested/);
    assert.match(html, /3 payment records · hourly counts · Zambia time/);
    assert.match(html, /00:00 · 2 payments \(1 succeeded, 1 failed\)/);
    assert.match(html, /03:00 · 1 payments \(1 succeeded, 0 failed\)/);
  }
  assert.match(renderDashboard({ ...base, page: "payments" }), /No payment records for this day/);
  assert.doesNotMatch(renderDashboard({ ...base, page: "payments", payments: null }), /Incoming payments ingested/);
});

test("payment graph shows quiet intervals and last payment times", () => {
  const start = Date.parse("2026-12-02T08:00:00+02:00");
  const html = renderDashboard({ ...base, page: "payments", payments: [
    pay({ at: start + 60_000 }),
    pay({ at: start + 25 * 60_000 }),
  ] });
  assert.match(html, /Payment activity timeline/);
  assert.match(html, /gap-band/);
  assert.match(html, /<td>08:01:00<\/td>/);
  assert.match(html, /<td>08:25:00<\/td>/);
  assert.match(html, /<td>Resumed<\/td>/);
  assert.match(html, /<td>Still quiet<\/td>/);
});