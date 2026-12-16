import assert from "node:assert/strict";
import { test } from "node:test";
import { decide, formatText, signatureOf } from "../src/alert.ts";
import { evaluate, percentile } from "../src/checks.ts";
import { loadConfig } from "../src/config.ts";
import { normaliseJob, sampleJobs } from "../src/source.ts";
import type { Job, JobStatus } from "../src/types.ts";

const cfg = loadConfig({});
const T = cfg.thresholds;
// 10:00 in Zambia (08:00 UTC), inside active hours.
const NOW = Date.UTC(2026, 11, 2, 8, 0, 0);

function jobs(spec: Partial<Record<JobStatus, number>>, opts: { module?: string; durationMs?: number } = {}): Job[] {
  const out: Job[] = [];
  let i = 0;
  for (const status of ["succeeded", "manual_review", "failed"] as JobStatus[]) {
    for (let n = 0; n < (spec[status] ?? 0); n++, i++) {
      out.push({
        id: String(i), reference: `OCR-${i}`, module: opts.module ?? "Customer onboarding", status,
        startedAt: NOW - (i + 1) * 60_000, durationMs: opts.durationMs ?? 3000,
        errorCategory: status === "succeeded" ? null : "Blurry image", retryStatus: null,
      });
    }
  }
  return out;
}

const run = (j: Job[] | { error: string }, extra: Partial<Parameters<typeof evaluate>[0]> = {}) =>
  evaluate({ source: "live", jobs: j, health: null, uptime: [], now: NOW, ...extra }, T);

test("healthy traffic is ok", () => {
  const r = run(jobs({ succeeded: 18, manual_review: 1, failed: 1 }));
  assert.equal(r.level, "ok");
  assert.equal(r.totals.jobs, 20);
  assert.equal(r.failureRate, 0.05);
});

test("failure rate crosses warn and critical thresholds", () => {
  assert.equal(run(jobs({ succeeded: 17, failed: 3 })).level, "warn");
  assert.equal(run(jobs({ succeeded: 14, failed: 6 })).level, "critical");
});

test("too few jobs do not trigger rate alerts", () => {
  assert.equal(run(jobs({ succeeded: 2, failed: 2 })).level, "ok");
});

test("a run of failures is critical even when volume is low", () => {
  const r = run(jobs({ failed: 5 }));
  assert.equal(r.level, "critical");
  assert.ok(r.findings.some((f) => f.check === "consecutive-failures"));
});

test("one broken module is flagged inside a healthy overall rate", () => {
  const r = run([...jobs({ succeeded: 40 }), ...jobs({ succeeded: 3, failed: 3 }, { module: "KYC refresh" })]);
  assert.ok(r.findings.some((f) => f.check === "module:KYC refresh" && f.level === "critical"));
});

test("high manual-review share and slow jobs warn", () => {
  assert.ok(run(jobs({ succeeded: 6, manual_review: 4 })).findings.some((f) => f.check === "review-rate"));
  assert.ok(run(jobs({ succeeded: 10 }, { durationMs: 45_000 })).findings.some((f) => f.check === "duration"));
});

test("data fetch errors and unreachable sites are critical", () => {
  assert.equal(run({ error: "404" }).level, "critical");
  const r = run(jobs({ succeeded: 10 }), { uptime: [{ url: "https://x", ok: false, status: 503, latencyMs: 10, error: null }] });
  assert.equal(r.level, "critical");
});

test("idle check only fires during active hours", () => {
  const t = { ...T, idleAlertMinutes: 30 };
  const quiet = (now: number) => evaluate({ source: "live", jobs: [], health: null, uptime: [], now }, t);
  assert.equal(quiet(NOW).level, "warn");
  assert.equal(quiet(Date.UTC(2026, 11, 2, 0, 0)).level, "ok"); // 02:00 Zambia
});

test("percentile", () => {
  assert.equal(percentile([], 0.95), null);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.95), 10);
  assert.equal(percentile([5], 0.95), 5);
});

test("alert decisions: new problem, repeat, reminder, recovery", () => {
  const bad = run(jobs({ succeeded: 14, failed: 6 }));
  const ok = run(jobs({ succeeded: 20 }));
  assert.equal(decide(null, ok, 120, NOW), null);
  assert.equal(decide(null, bad, 120, NOW), "alert");
  const sent = { level: bad.level, signature: signatureOf(bad), notifiedAt: NOW };
  assert.equal(decide(sent, bad, 120, NOW + 15 * 60_000), null);
  assert.equal(decide(sent, bad, 120, NOW + 121 * 60_000), "reminder");
  assert.equal(decide(sent, ok, 120, NOW + 15 * 60_000), "recovery");
  const different = run(jobs({ succeeded: 14, failed: 6 }), { uptime: [{ url: "u", ok: false, status: 500, latencyMs: 1, error: null }] });
  assert.equal(decide(sent, different, 120, NOW + 15 * 60_000), "alert");
});

test("sample alerts are clearly labelled", () => {
  const r = evaluate({ source: "sample", jobs: jobs({ failed: 6 }), health: null, uptime: [], now: NOW }, T);
  assert.match(formatText(r, "alert", ""), /SAMPLE DATA/);
  assert.match(formatText(r, "alert", ""), /🔴 D2C Telcare/);
  assert.doesNotMatch(formatText(r, "alert", ""), /🟠|✅/);
  const warning = evaluate({ source: "sample", jobs: jobs({ succeeded: 9, failed: 1 }), health: null, uptime: [], now: NOW }, T);
  assert.match(formatText(warning, "alert", ""), /^🔵 D2C Telcare/);
});

test("normaliseJob maps field names and statuses, skips unknown rows", () => {
  const live = loadConfig({ FIELD_MAP: '{"startedAt":"created_at","status":"state"}', STATUS_MAP: '{"REJECTED":"failed"}' }).live;
  const j = normaliseJob({ id: 7, state: "rejected", created_at: "2026-12-02T08:00:00Z" }, live);
  assert.equal(j?.status, "failed");
  assert.equal(j?.startedAt, Date.parse("2026-12-02T08:00:00Z"));
  assert.equal(normaliseJob({ id: 8, state: "processing", created_at: "2026-12-02T08:00:00Z" }, live), null);
});

test("sample data is deterministic and inside the window", () => {
  const a = sampleJobs(NOW - 3_600_000, NOW);
  assert.deepEqual(a, sampleJobs(NOW - 3_600_000, NOW));
  assert.ok(a.length > 0);
  assert.ok(a.every((j) => j.startedAt >= NOW - 3_600_000 && j.startedAt <= NOW));
});
