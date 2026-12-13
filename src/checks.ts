import type { Thresholds } from "./config.ts";
import { evaluateOtps, evaluatePayments, evaluateRefunds, evaluateReversals, evaluateTokens, evaluateUnallocated, inActiveHours, quietNetworks } from "./finance.ts";
import type { Finding, HealthReading, Job, Level, Otp, Payment, Refund, Report, Reversal, Token, UnallocatedPayment, UptimeResult } from "./types.ts";

export { kwacha } from "./finance.ts";

/** A list of records, an error if it couldn't be fetched, or null/absent when that check is off. */
type Loaded<T> = T[] | { error: string } | null | undefined;

export interface CheckInput {
  source: "live" | "sample";
  /** Jobs fetched for the window, or an error if they couldn't be fetched. */
  jobs: Job[] | { error: string };
  /** Covering max(window, PAYMENT_QUIET_MINUTES) before `now`. */
  payments?: Loaded<Payment>;
  /** Covering the window. */
  tokens?: Loaded<Token>;
  /** Covering the window. */
  otps?: Loaded<Otp>;
  /** Open items now. */
  unallocated?: Loaded<UnallocatedPayment>;
  /** Refunds not yet processed. */
  refunds?: Loaded<Refund>;
  /** Reversals since 00:00 Zambia time. */
  reversals?: Loaded<Reversal>;
  health: HealthReading | null;
  uptime: UptimeResult[];
  /** Epoch ms of this check. Jobs should cover max(window, idle) minutes before it. */
  now: number;
}

const pct = (n: number) => `${Math.round(n * 100)}%`;
const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[idx]!;
}

/** Runs `check` on loaded data; a load error becomes a critical finding; off (null) gives null. */
function section<T, S>(
  data: Loaded<T>, check: string, what: string, findings: Finding[], run: (items: T[]) => { summary: S; findings: Finding[] },
): S | null {
  if (!data) return null;
  if (!Array.isArray(data)) {
    findings.push({ check, level: "critical", message: `Couldn't load ${what}: ${data.error}` });
    return null;
  }
  const r = run(data);
  findings.push(...r.findings);
  return r.summary;
}

export function evaluate(input: CheckInput, t: Thresholds): Report {
  const findings: Finding[] = [];
  const windowStart = input.now - t.windowMinutes * 60_000;
  const jobs = Array.isArray(input.jobs)
    ? input.jobs.filter((j) => j.startedAt >= windowStart && j.startedAt <= input.now)
    : [];

  if (!Array.isArray(input.jobs)) {
    findings.push({ check: "ocr-data", level: "critical", message: `Couldn't load OCR jobs: ${input.jobs.error}` });
  }

  const failed = jobs.filter((j) => j.status === "failed");
  const review = jobs.filter((j) => j.status === "manual_review");
  const total = jobs.length;
  const enough = total >= Math.max(1, t.minJobsForRates);
  const failureRate = total ? failed.length / total : null;
  const reviewRate = total ? review.length / total : null;
  const durations = jobs.map((j) => j.durationMs).filter((d): d is number => d !== null);
  const p95 = percentile(durations, 0.95);

  if (enough && failureRate !== null) {
    if (failureRate >= t.failRateCritical) {
      findings.push({ check: "failure-rate", level: "critical",
        message: `Failure rate ${pct(failureRate)} (${failed.length}/${total}) is at or above ${pct(t.failRateCritical)}` });
    } else if (failureRate >= t.failRateWarn) {
      findings.push({ check: "failure-rate", level: "warn",
        message: `Failure rate ${pct(failureRate)} (${failed.length}/${total}) is at or above ${pct(t.failRateWarn)}` });
    }
  }

  if (enough && reviewRate !== null && reviewRate >= t.reviewRateWarn) {
    findings.push({ check: "review-rate", level: "warn",
      message: `${pct(reviewRate)} of jobs (${review.length}/${total}) need manual review, threshold ${pct(t.reviewRateWarn)}` });
  }

  if (p95 !== null && t.p95DurationWarnMs > 0 && p95 >= t.p95DurationWarnMs) {
    findings.push({ check: "duration", level: "warn",
      message: `Slowest 5% of jobs take ${secs(p95)} or more, threshold ${secs(t.p95DurationWarnMs)}` });
  }

  // A run of failures catches an outage even when volume is too low for a meaningful rate.
  if (t.consecutiveFailuresCritical > 0 && total >= t.consecutiveFailuresCritical) {
    const latest = [...jobs].sort((a, b) => b.startedAt - a.startedAt).slice(0, t.consecutiveFailuresCritical);
    if (latest.every((j) => j.status === "failed")) {
      findings.push({ check: "consecutive-failures", level: "critical",
        message: `The last ${latest.length} OCR jobs all failed` });
    }
  }

  // Per-module failure rate: one module breaking can hide inside a healthy overall rate.
  const byModule: Report["byModule"] = {};
  for (const j of jobs) {
    const m = (byModule[j.module] ??= { jobs: 0, failed: 0, manualReview: 0 });
    m.jobs++;
    if (j.status === "failed") m.failed++;
    if (j.status === "manual_review") m.manualReview++;
  }
  if (!findings.some((f) => f.check === "failure-rate" && f.level === "critical")) {
    for (const [name, m] of Object.entries(byModule)) {
      if (m.jobs >= Math.max(1, t.minJobsForRates) && m.failed / m.jobs >= t.failRateCritical) {
        findings.push({ check: `module:${name}`, level: "critical",
          message: `${name}: ${pct(m.failed / m.jobs)} of jobs failed (${m.failed}/${m.jobs})` });
      }
    }
  }

  if (Array.isArray(input.jobs) && t.idleAlertMinutes > 0 && inActiveHours(input.now, t.activeHours)) {
    const idleSince = input.now - t.idleAlertMinutes * 60_000;
    if (!input.jobs.some((j) => j.startedAt >= idleSince)) {
      findings.push({ check: "idle", level: "warn",
        message: `No OCR jobs in the last ${t.idleAlertMinutes} minutes during working hours` });
    }
  }

  if (input.health) {
    const { status, message } = input.health;
    const suffix = message ? `: ${message}` : "";
    if (status === "down") findings.push({ check: "ocr-health", level: "critical", message: `OCR service reports DOWN${suffix}` });
    else if (status === "degraded") findings.push({ check: "ocr-health", level: "warn", message: `OCR service reports degraded${suffix}` });
    else if (status === "unknown") findings.push({ check: "ocr-health", level: "warn", message: `OCR health unknown${suffix}` });
  }

  for (const u of input.uptime) {
    if (!u.ok) {
      findings.push({ check: `uptime:${u.url}`, level: "critical",
        message: `${u.url} is unreachable (${u.status ?? u.error ?? "no response"})` });
    } else if (u.latencyMs !== null && t.uptimeSlowMs > 0 && u.latencyMs >= t.uptimeSlowMs) {
      findings.push({ check: `uptime:${u.url}`, level: "warn", message: `${u.url} took ${secs(u.latencyMs)} to respond` });
    }
  }

  const { now } = input;
  const payments = section(input.payments, "payments-data", "payments", findings, (items) => {
    const r = evaluatePayments(items, t, windowStart, now, t.windowMinutes);
    return { summary: r.summary, findings: [...r.findings, ...quietNetworks(items, t, now)] };
  });
  const paymentList = Array.isArray(input.payments) ? input.payments : null;
  const tokens = section(input.tokens, "tokens-data", "PAYGO tokens", findings, (items) =>
    evaluateTokens(items, paymentList, t, windowStart, now, t.windowMinutes));
  const otps = section(input.otps, "otps-data", "OTPs", findings, (items) => evaluateOtps(items, t, windowStart, now, t.windowMinutes));
  const unallocated = section(input.unallocated, "unallocated-data", "unallocated payments", findings, (items) => evaluateUnallocated(items, t, now));
  const refunds = section(input.refunds, "refunds-data", "refunds", findings, (items) => evaluateRefunds(items, t, now));
  const reversals = section(input.reversals, "reversals-data", "reversals", findings, (items) => evaluateReversals(items, t));

  const errorCounts = new Map<string, number>();
  for (const j of [...failed, ...review]) {
    const k = j.errorCategory ?? "Unspecified";
    errorCounts.set(k, (errorCounts.get(k) ?? 0) + 1);
  }

  const level: Level = findings.some((f) => f.level === "critical") ? "critical" : findings.length ? "warn" : "ok";

  return {
    checkedAt: new Date(input.now).toISOString(),
    source: input.source,
    level,
    windowMinutes: t.windowMinutes,
    totals: { jobs: total, succeeded: total - failed.length - review.length, failed: failed.length, manualReview: review.length },
    failureRate,
    reviewRate,
    p95DurationMs: p95,
    byModule,
    topErrors: [...errorCounts].map(([category, count]) => ({ category, count })).sort((a, b) => b.count - a.count).slice(0, 5),
    uptime: input.uptime,
    findings,
    recentExceptions: [...failed, ...review]
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, 5)
      .map(({ reference, module, status, errorCategory, startedAt }) => ({ reference, module, status, errorCategory, startedAt })),
    payments,
    tokens,
    otps,
    unallocated,
    refunds,
    reversals,
  };
}
