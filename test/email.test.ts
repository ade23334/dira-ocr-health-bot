import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluate } from "../src/checks.ts";
import { DEFAULT_EMAIL_FROM, loadConfig } from "../src/config.ts";
import { alertEmail, sendEmail, summaryEmail } from "../src/email.ts";
import { emptyStats, recordCheck, zambiaDate, zambiaDayBounds } from "../src/stats.ts";
import type { Job, JobStatus, UptimeResult } from "../src/types.ts";

const T = loadConfig({}).thresholds;
const NOW = Date.UTC(2026, 11, 2, 8, 0, 0); // 10:00 in Zambia

function jobs(spec: Partial<Record<JobStatus, number>>): Job[] {
  const out: Job[] = [];
  let i = 0;
  for (const status of ["succeeded", "manual_review", "failed"] as JobStatus[]) {
    for (let n = 0; n < (spec[status] ?? 0); n++, i++) {
      out.push({ id: String(i), reference: `OCR-${i}`, module: "Customer onboarding", status, startedAt: NOW - (i + 1) * 60_000, durationMs: 3000, errorCategory: status === "succeeded" ? null : "Blurry image", retryStatus: null });
    }
  }
  return out;
}
const up = (ok: boolean, latencyMs: number | null = 400): UptimeResult => ({ url: "https://crmrdg.vercel.app/", ok, status: ok ? 200 : 503, latencyMs: ok ? latencyMs : null, error: null });

test("Zambian days run from 22:00 to 22:00 UTC", () => {
  assert.equal(zambiaDate(Date.UTC(2026, 11, 2, 21, 59)), "2026-12-02");
  assert.equal(zambiaDate(Date.UTC(2026, 11, 2, 22, 0)), "2026-12-03");
  const b = zambiaDayBounds("2026-12-03");
  assert.equal(new Date(b.from).toISOString(), "2026-12-02T22:00:00.000Z");
  assert.equal(b.to - b.from, 24 * 3_600_000);
});

test("day totals count checks, availability, latency and alerts", () => {
  const ok = evaluate({ source: "live", jobs: jobs({ succeeded: 10 }), health: null, uptime: [up(true, 300)], now: NOW }, T);
  const down = evaluate({ source: "live", jobs: jobs({ succeeded: 10 }), health: null, uptime: [up(false)], now: NOW }, T);
  let s = emptyStats("2026-12-02");
  s = recordCheck(s, ok, null);
  s = recordCheck(s, down, "alert");
  s = recordCheck(s, ok, "recovery");
  const u = s.uptime["https://crmrdg.vercel.app/"]!;
  assert.deepEqual({ checks: u.checks, up: u.up, sum: u.latencySumMs, max: u.latencyMaxMs }, { checks: 3, up: 2, sum: 600, max: 300 });
  assert.deepEqual(s.alerts, { alert: 1, reminder: 0, recovery: 1 });
  assert.equal(s.worstLevel, "critical");
  assert.deepEqual(s.levels, { ok: 2, warn: 0, critical: 1 });
  assert.equal(emptyStats("2026-12-02").checks, 0, "pure: the original isn't changed");
});

test("alert email: subject names the problem, sample data is labelled, HTML is escaped", () => {
  const r = evaluate({ source: "sample", jobs: jobs({ succeeded: 14, failed: 6 }), health: null, uptime: [up(true)], now: NOW }, T);
  const m = alertEmail(r, "alert", "https://example.test/dash?a=1&b=2");
  assert.match(m.subject, /^D2C Telcare \| DIRA OCR critical: Failure rate 30%/);
  assert.match(m.text, /Sample data/);
  assert.match(m.html, /Sample data/);
  assert.match(m.html, /a=1&#38;b=2/, "URL escaped in HTML");
  assert.doesNotMatch(m.text, /\n{3,}/);
  const rec = alertEmail(r, "recovery", "");
  assert.equal(rec.subject, "D2C Telcare | DIRA OCR: recovered, all checks back to normal");
  assert.match(alertEmail(r, "reminder", "").subject, /still unresolved/);
});

test("daily summary: availability %, average and slowest response, OCR totals and alert counts", () => {
  const ok = evaluate({ source: "live", jobs: [], health: null, uptime: [up(true, 500)], now: NOW }, T);
  let s = emptyStats("2026-12-02");
  for (let i = 0; i < 95; i++) s = recordCheck(s, ok, null);
  s = recordCheck(s, evaluate({ source: "live", jobs: [], health: null, uptime: [up(false)], now: NOW }, T), "alert");
  const ocr = evaluate({ source: "live", jobs: jobs({ succeeded: 90, manual_review: 7, failed: 3 }), health: null, uptime: [], now: NOW }, { ...T, windowMinutes: 1440 });
  const m = summaryEmail("2026-12-02", s, ocr, "");
  assert.equal(m.subject, "D2C Telcare | DIRA OCR daily summary, Wed, 2 Dec 2026: had problems");
  assert.match(m.text, /99\.0% up \(95\/96 checks\), average 0\.5s, slowest 0\.5s/);
  assert.match(m.text, /OCR jobs: 100/);
  assert.match(m.text, /Failed: 3% \(3\)/);
  assert.match(m.text, /1 alert, 0 reminders, 0 recoveries/);
  assert.doesNotMatch(m.text, /Sample data/);

  const quiet = summaryEmail("2026-12-02", recordCheck(emptyStats("2026-12-02"), ok, null), evaluate({ source: "live", jobs: [], health: null, uptime: [], now: NOW }, T), "");
  assert.match(quiet.subject, /all good$/);
  assert.match(summaryEmail("2026-12-02", null, ocr, "").subject, /no checks recorded$/);
});

test("email settings: off unless both key and recipient are set; bad addresses refused", () => {
  assert.equal(loadConfig({ RESEND_API_KEY: "re_x" }).email, null);
  assert.equal(loadConfig({ ALERT_EMAIL_TO: "a@b.co" }).email, null);
  assert.deepEqual(loadConfig({ RESEND_API_KEY: " re_x\r\n", ALERT_EMAIL_TO: "a@b.co, c@d.co" }).email, { apiKey: "re_x", to: ["a@b.co", "c@d.co"], from: DEFAULT_EMAIL_FROM });
  assert.throws(() => loadConfig({ RESEND_API_KEY: "re_x", ALERT_EMAIL_TO: "not-an-email" }), /invalid address/);
});

test("sendEmail calls Resend with the key and reports its error message", async () => {
  let seen: { url: string; init: RequestInit } | undefined;
  const ok = (async (url: string, init: RequestInit) => ((seen = { url, init }), new Response('{"id":"1"}', { status: 200 }))) as unknown as typeof fetch;
  await sendEmail({ apiKey: "re_secret", to: ["me@example.test"], from: DEFAULT_EMAIL_FROM }, { subject: "S", text: "T", html: "<p>H</p>" }, ok);
  assert.equal(seen!.url, "https://api.resend.com/emails");
  assert.equal((seen!.init.headers as Record<string, string>).Authorization, "Bearer re_secret");
  assert.deepEqual(JSON.parse(String(seen!.init.body)), { from: DEFAULT_EMAIL_FROM, to: ["me@example.test"], subject: "S", text: "T", html: "<p>H</p>" });

  const bad = (async () => new Response('{"message":"You can only send testing emails to your own email address"}', { status: 403 })) as unknown as typeof fetch;
  await assert.rejects(sendEmail({ apiKey: "re_secret", to: ["x@y.co"], from: DEFAULT_EMAIL_FROM }, { subject: "S", text: "T", html: "H" }, bad), (e: Error) => /403: You can only send testing emails/.test(e.message) && !e.message.includes("re_secret"));
});
