import type { Thresholds } from "./config.ts";
import type {
  Finding, Otp, OtpSummary, Payment, PaymentSummary, Refund, RefundSummary, Reversal, ReversalSummary, Token, TokenSummary, UnallocatedPayment, UnallocatedSummary,
} from "./types.ts";

const HOUR = 3_600_000;
const pct = (n: number) => `${Math.round(n * 100)}%`;
/** "K1,250.00" */
export const kwacha = (n: number | null) =>
  n === null ? "—" : `K${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** "26 h" or "3 days" */
export const age = (ms: number) => (ms < 48 * HOUR ? `${Math.floor(ms / HOUR)} h` : `${Math.floor(ms / (24 * HOUR))} days`);
const sum = (xs: { amount: number | null }[]) => xs.reduce((s, x) => s + (x.amount ?? 0), 0);

export function inActiveHours(now: number, [start, end]: [number, number]): boolean {
  const h = new Date(now + 2 * HOUR).getUTCHours(); // Zambia is UTC+2 all year
  return start <= end ? h >= start && h < end : h >= start || h < end;
}

/** Networks that sent no payment at all in the last PAYMENT_QUIET_MINUTES, during active hours. */
export function quietNetworks(payments: Payment[], t: Thresholds, now: number): Finding[] {
  if (t.paymentQuietMinutes <= 0 || t.paymentQuietProviders.length === 0 || !inActiveHours(now, t.activeHours)) return [];
  const since = now - t.paymentQuietMinutes * 60_000;
  const heard = new Set(payments.filter((p) => p.at >= since && p.at <= now).map((p) => p.provider));
  const quiet = t.paymentQuietProviders.filter((p) => !heard.has(p));
  if (quiet.length === 0) return [];
  if (quiet.length === t.paymentQuietProviders.length && t.paymentQuietProviders.length > 1) {
    return [{ check: "payments-quiet", level: "critical",
      message: `No payments from any network in the last ${t.paymentQuietMinutes} min. The mobile money webhook may be down` }];
  }
  return quiet.map((p) => ({ check: `payments-quiet:${p}`, level: "critical",
    message: `No ${p} payments in the last ${t.paymentQuietMinutes} min. The ${p} webhook may be down` }));
}

/**
 * Failed tokens in the window, and paid loan repayments that never got a token. A payment counts as
 * missing a token when it is older than TOKEN_GAP_MINUTES and no token (issued or failed) refers to it;
 * failed tokens are reported as failures instead.
 */
export function evaluateTokens(
  all: Token[], payments: Payment[] | null, t: Thresholds, windowStart: number, now: number, windowMinutes: number,
): { summary: TokenSummary; findings: Finding[] } {
  const findings: Finding[] = [];
  const tokens = all.filter((x) => x.at >= windowStart && x.at <= now);
  const failed = tokens.filter((x) => x.status === "failed").sort((a, b) => b.at - a.at);
  const total = tokens.length;
  const failureRate = total ? failed.length / total : null;

  if (total >= Math.max(1, t.minJobsForRates) && failureRate !== null && failureRate >= t.tokenFailRateCritical) {
    findings.push({ check: "tokens-rate", level: "critical",
      message: `${pct(failureRate)} of PAYGO tokens failed (${failed.length}/${total}) in the last ${windowMinutes} min. Customers who paid may have devices switching off` });
  } else {
    // One device maker's API breaking shows up as a run of failures for that maker only.
    const down: string[] = [];
    for (const provider of new Set(tokens.map((x) => x.provider))) {
      const latest = tokens.filter((x) => x.provider === provider).sort((a, b) => b.at - a.at).slice(0, 3);
      if (latest.length === 3 && latest.every((x) => x.status === "failed")) down.push(provider);
    }
    for (const provider of down) {
      findings.push({ check: `tokens-provider:${provider}`, level: "critical",
        message: `The last 3 ${provider} tokens all failed. The ${provider} token service may be down` });
    }
    const rest = failed.filter((x) => !down.includes(x.provider));
    if (t.tokenFailuresWarn > 0 && rest.length >= t.tokenFailuresWarn) {
      const newest = rest[0]!;
      findings.push({ check: "tokens-failed", level: "warn",
        message: `${plural(rest.length, "PAYGO token")} failed in the last ${windowMinutes} min; latest ${newest.reference}, ${newest.provider}${newest.reason ? `: ${newest.reason}` : ""}` });
    }
  }

  let missing: TokenSummary["missing"] = null;
  if (payments && t.tokenGapMinutes > 0) {
    const due = now - t.tokenGapMinutes * 60_000;
    const covered = new Set(all.map((x) => x.paymentReference).filter(Boolean));
    missing = payments
      .filter((p) => p.status === "succeeded" && p.type !== null && t.tokenPaymentTypes.includes(p.type))
      .filter((p) => p.at >= windowStart && p.at <= due && !covered.has(p.reference))
      .sort((a, b) => a.at - b.at)
      .map(({ reference, provider, amount, at }) => ({ reference, provider, amount, at }));
    if (missing.length > 0) {
      const level = t.tokenGapCritical > 0 && missing.length >= t.tokenGapCritical ? "critical" : "warn";
      findings.push({ check: "tokens-missing", level,
        message: `${plural(missing.length, "paid loan repayment")} got no token after ${t.tokenGapMinutes} min (oldest ${missing[0]!.reference}, ${missing[0]!.provider}, ${kwacha(missing[0]!.amount)})` });
    }
  }

  const byProvider: TokenSummary["byProvider"] = {};
  for (const x of tokens) {
    const s = (byProvider[x.provider] ??= { tokens: 0, failed: 0 });
    s.tokens++;
    if (x.status === "failed") s.failed++;
  }
  return {
    summary: {
      total,
      failed: failed.length,
      failureRate,
      byProvider,
      failures: failed.slice(0, 20).map(({ reference, provider, at, reason, paymentReference }) => ({ reference, provider, at, reason, paymentReference })),
      missing: missing?.slice(0, 20) ?? null,
    },
    findings,
  };
}

export function evaluateUnallocated(items: UnallocatedPayment[], t: Thresholds, now: number): { summary: UnallocatedSummary; findings: Finding[] } {
  const findings: Finding[] = [];
  const sorted = [...items].sort((a, b) => a.at - b.at);
  const overdue = t.unallocatedMaxHours > 0 ? sorted.filter((u) => now - u.at >= t.unallocatedMaxHours * HOUR) : [];
  if (t.unallocatedWarn > 0 && sorted.length >= t.unallocatedWarn) {
    findings.push({ check: "unallocated-count", level: "warn",
      message: `${sorted.length} unallocated payments (${kwacha(sum(sorted))}) are waiting to be matched to a customer` });
  }
  if (overdue.length > 0) {
    findings.push({ check: "unallocated-old", level: "warn",
      message: `${plural(overdue.length, "unallocated payment")} unresolved for over ${t.unallocatedMaxHours} h (oldest ${overdue[0]!.reference}, ${age(now - overdue[0]!.at)}, ${kwacha(overdue[0]!.amount)})` });
  }
  return { summary: { open: sorted.length, amount: sum(sorted), oldestAt: sorted[0]?.at ?? null, overdue: overdue.slice(0, 20) }, findings };
}

export function evaluateRefunds(items: Refund[], t: Thresholds, now: number): { summary: RefundSummary; findings: Finding[] } {
  const open = items.filter((r) => r.status === "initiated" || r.status === "approved");
  const stuck = t.refundStuckHours > 0
    ? open.filter((r) => r.status === "approved" && r.approvedAt !== null && now - r.approvedAt >= t.refundStuckHours * HOUR).sort((a, b) => a.approvedAt! - b.approvedAt!)
    : [];
  const findings: Finding[] = stuck.length
    ? [{ check: "refunds-stuck", level: "warn",
        message: `${plural(stuck.length, "approved refund")} not processed after ${t.refundStuckHours} h (oldest ${stuck[0]!.reference}, approved ${age(now - stuck[0]!.approvedAt!)} ago, ${kwacha(stuck[0]!.amount)})` }]
    : [];
  return { summary: { open: open.length, stuck: stuck.slice(0, 20) }, findings };
}

/** `items` are the reversals of the day so far. */
export function evaluateReversals(items: Reversal[], t: Thresholds): { summary: ReversalSummary; findings: Finding[] } {
  const sorted = [...items].sort((a, b) => b.at - a.at);
  const findings: Finding[] = t.reversalsWarn > 0 && sorted.length >= t.reversalsWarn
    ? [{ check: "reversals", level: "warn", message: `${sorted.length} payment reversals today (${kwacha(sum(sorted))}), at or above the usual limit of ${t.reversalsWarn}` }]
    : [];
  return { summary: { count: sorted.length, amount: sum(sorted), items: sorted.slice(0, 20) }, findings };
}

/** Payment findings and totals for the payments that fall inside the window. */
export function evaluatePayments(all: Payment[], t: Thresholds, windowStart: number, now: number, windowMinutes: number): { summary: PaymentSummary; findings: Finding[] } {
  const findings: Finding[] = [];
  const payments = all.filter((p) => p.at >= windowStart && p.at <= now);
  const failed = payments.filter((p) => p.status === "failed").sort((a, b) => b.at - a.at);
  const total = payments.length;
  const failureRate = total ? failed.length / total : null;
  const failedAmount = sum(failed);

  const rateCritical = total >= Math.max(1, t.minJobsForRates) && failureRate !== null && failureRate >= t.paymentFailRateCritical;
  const latest = [...payments].sort((a, b) => b.at - a.at).slice(0, t.paymentConsecutiveFailuresCritical);
  const runCritical =
    t.paymentConsecutiveFailuresCritical > 0 && latest.length === t.paymentConsecutiveFailuresCritical && latest.every((p) => p.status === "failed");

  if (rateCritical) {
    findings.push({ check: "payments-rate", level: "critical",
      message: `${pct(failureRate!)} of payments failed (${failed.length}/${total}) in the last ${windowMinutes} min, at or above ${pct(t.paymentFailRateCritical)}` });
  } else if (runCritical) {
    findings.push({ check: "payments-consecutive", level: "critical", message: `The last ${latest.length} payments all failed` });
  } else if (t.paymentFailuresWarn > 0 && failed.length >= t.paymentFailuresWarn) {
    const newest = failed[0]!;
    findings.push({ check: "payments-failed", level: "warn",
      message: `${plural(failed.length, "payment")} failed in the last ${windowMinutes} min (${kwacha(failedAmount)}); latest ${newest.reference}, ${newest.provider}${newest.reason ? `: ${newest.reason}` : ""}` });
  }

  const byProvider: PaymentSummary["byProvider"] = {};
  const reasons = new Map<string, number>();
  for (const p of payments) {
    const s = (byProvider[p.provider] ??= { payments: 0, failed: 0 });
    s.payments++;
    if (p.status === "failed") {
      s.failed++;
      reasons.set(p.reason ?? "Unspecified", (reasons.get(p.reason ?? "Unspecified") ?? 0) + 1);
    }
  }
  const summary: PaymentSummary = {
    total,
    succeeded: total - failed.length,
    failed: failed.length,
    failureRate,
    failedAmount,
    byProvider,
    topReasons: [...reasons].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count).slice(0, 5),
    failures: failed.slice(0, 20).map(({ reference, provider, amount, at, reason }) => ({ reference, provider, amount, at, reason })),
  };
  return { summary, findings };
}


/** OTPs that failed to generate or send. A run of 3 failures usually means the SMS gateway is down. */
export function evaluateOtps(all: Otp[], t: Thresholds, windowStart: number, now: number, windowMinutes: number): { summary: OtpSummary; findings: Finding[] } {
  const findings: Finding[] = [];
  const otps = all.filter((o) => o.at >= windowStart && o.at <= now);
  const failed = otps.filter((o) => o.status === "failed").sort((a, b) => b.at - a.at);
  const total = otps.length;
  const failureRate = total ? failed.length / total : null;
  const latest = [...otps].sort((a, b) => b.at - a.at).slice(0, 3);

  if (total >= Math.max(1, t.minJobsForRates) && failureRate !== null && failureRate >= t.otpFailRateCritical) {
    findings.push({ check: "otps-rate", level: "critical",
      message: `${pct(failureRate)} of OTPs failed (${failed.length}/${total}) in the last ${windowMinutes} min. Customers can't confirm loans or handovers` });
  } else if (latest.length === 3 && latest.every((o) => o.status === "failed")) {
    findings.push({ check: "otps-consecutive", level: "critical", message: "The last 3 OTPs all failed. The SMS gateway may be down" });
  } else if (t.otpFailuresWarn > 0 && failed.length >= t.otpFailuresWarn) {
    const newest = failed[0]!;
    findings.push({ check: "otps-failed", level: "warn",
      message: `${plural(failed.length, "OTP")} failed in the last ${windowMinutes} min; latest for ${newest.reference} (${newest.purpose})${newest.reason ? `: ${newest.reason}` : ""}` });
  }

  const byPurpose: OtpSummary["byPurpose"] = {};
  for (const o of otps) {
    const s = (byPurpose[o.purpose] ??= { otps: 0, failed: 0 });
    s.otps++;
    if (o.status === "failed") s.failed++;
  }
  return {
    summary: { total, failed: failed.length, failureRate, byPurpose,
      failures: failed.slice(0, 20).map(({ reference, purpose, at, reason }) => ({ reference, purpose, at, reason })) },
    findings,
  };
}
