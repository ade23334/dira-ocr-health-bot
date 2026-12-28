import type { Payment } from "./types.ts";

export const PAYMENT_QUIET_MS = 15 * 60_000;

export const paymentMonitoringHours = [
  ["Monday–Friday", "08:00–17:00"],
  ["Saturday", "09:00–13:00"],
  ["Sunday", "07:00–10:00"],
] as const;

/** Monitoring bounds for a Zambia calendar day. */
export function paymentDayWindow(day: string): { from: number; to: number } {
  const midnight = Date.parse(day + "T00:00:00+02:00");
  const weekday = new Date(day + "T12:00:00Z").getUTCDay();
  const [start, end] = weekday === 0 ? [7, 10] : weekday === 6 ? [9, 13] : [8, 17];
  return { from: midnight + start! * 3_600_000, to: midnight + end! * 3_600_000 };
}

export function paymentCheckWindow(now: number): { from: number; to: number } | null {
  const day = new Date(now + 2 * 3_600_000).toISOString().slice(0, 10);
  const window = paymentDayWindow(day);
  if (now < window.from + PAYMENT_QUIET_MS || now > window.to) return null;
  return { from: now - PAYMENT_QUIET_MS, to: now };
}

/** Any ingested settled payment counts, including failed payments. */
export function hasIncomingPayment(payments: Payment[], from: number, to: number): boolean {
  return payments.some((payment) => payment.at >= from && payment.at < to);
}

export interface PaymentGap {
  from: number;
  to: number;
  /** Null when no payment was seen after opening. */
  lastPaymentAt: number | null;
  /** Null when no later payment was seen in the observed window. */
  resumedAt: number | null;
}

/** Find gaps of at least 15 minutes inside the observed monitoring window. */
export function paymentGaps(payments: Payment[], from: number, to: number): PaymentGap[] {
  if (to <= from) return [];
  const times = [...new Set(payments.filter(p => p.at >= from && p.at < to).map(p => p.at))].sort((a, b) => a - b);
  const gaps: PaymentGap[] = [];
  let previous = from;
  let lastPaymentAt: number | null = null;
  for (const at of times) {
    if (at - previous >= PAYMENT_QUIET_MS) gaps.push({ from: previous, to: at, lastPaymentAt, resumedAt: at });
    previous = at;
    lastPaymentAt = at;
  }
  if (to - previous >= PAYMENT_QUIET_MS) gaps.push({ from: previous, to, lastPaymentAt, resumedAt: null });
  return gaps;
}
