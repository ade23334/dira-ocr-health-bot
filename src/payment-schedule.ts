import type { Payment } from "./types.ts";

export const PAYMENT_QUIET_MS = 15 * 60_000;

export function paymentDayWindow(day: string) {
  const midnight = Date.parse(day + "T00:00:00+02:00");
  const weekday = new Date(day + "T12:00:00Z").getUTCDay();

  const [start, end] =
    weekday === 0 ? [7, 10] :
    weekday === 6 ? [9, 13] :
    [8, 17];

  return {
    from: midnight + start! * 3_600_000,
    to: midnight + end! * 3_600_000,
  };
}

export function paymentCheckWindow(now: number) {
  const day = new Date(now + 2 * 3_600_000)
    .toISOString()
    .slice(0, 10);

  const window = paymentDayWindow(day);

  if (
    now < window.from + PAYMENT_QUIET_MS ||
    now > window.to
  ) {
    return null;
  }

  return {
    from: now - PAYMENT_QUIET_MS,
    to: now,
  };
}

export function hasIncomingPayment(
  payments: Payment[],
  from: number,
  to: number,
) {
  return payments.some(
    p => p.at >= from && p.at < to
  );
}

export interface PaymentGap {
  from: number;
  to: number;
  lastPaymentAt: number | null;
  resumedAt: number | null;
}

export function paymentGaps(
  payments: Payment[],
  from: number,
  to: number,
): PaymentGap[] {
  if (to <= from) return [];

  const times = [...new Set(
    payments
      .filter(p => p.at >= from && p.at < to)
      .map(p => p.at)
  )].sort((a, b) => a - b);

  const gaps: PaymentGap[] = [];

  let previous = from;
  let lastPaymentAt: number | null = null;

  for (const at of times) {
    if (at - previous >= PAYMENT_QUIET_MS) {
      gaps.push({
        from: previous,
        to: at,
        lastPaymentAt,
        resumedAt: at,
      });
    }

    previous = at;
    lastPaymentAt = at;
  }

  if (to - previous >= PAYMENT_QUIET_MS) {
    gaps.push({
      from: previous,
      to,
      lastPaymentAt,
      resumedAt: null,
    });
  }

  return gaps;
}