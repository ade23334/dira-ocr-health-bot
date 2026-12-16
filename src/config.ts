export interface Env {
  STATE?: KVNamespace;
  ASSETS?: Fetcher;
  SOURCE?: string;
  DIRA_BASE_URL?: string;
  JOBS_PATH?: string;
  HEALTH_PATH?: string;
  DIRA_AUTH_HEADER?: string;
  DIRA_API_TOKEN?: string;
  LIST_PROPERTY?: string;
  FIELD_MAP?: string;
  STATUS_MAP?: string;
  PAYMENTS_PATH?: string;
  PAYMENTS_LIST_PROPERTY?: string;
  PAYMENTS_FIELD_MAP?: string;
  PAYMENTS_STATUS_MAP?: string;
  PAYMENT_FAILURES_WARN?: string;
  PAYMENT_FAIL_RATE_CRITICAL?: string;
  PAYMENT_CONSECUTIVE_FAILURES_CRITICAL?: string;
  PAYMENT_QUIET_MINUTES?: string;
  PAYMENT_QUIET_PROVIDERS?: string;
  TOKENS_PATH?: string;
  TOKENS_LIST_PROPERTY?: string;
  TOKENS_FIELD_MAP?: string;
  TOKENS_STATUS_MAP?: string;
  TOKEN_FAILURES_WARN?: string;
  TOKEN_FAIL_RATE_CRITICAL?: string;
  TOKEN_GAP_MINUTES?: string;
  TOKEN_GAP_CRITICAL?: string;
  TOKEN_PAYMENT_TYPES?: string;
  OTPS_PATH?: string;
  OTPS_LIST_PROPERTY?: string;
  OTPS_FIELD_MAP?: string;
  OTPS_STATUS_MAP?: string;
  OTP_FAILURES_WARN?: string;
  OTP_FAIL_RATE_CRITICAL?: string;
  UNALLOCATED_PATH?: string;
  UNALLOCATED_LIST_PROPERTY?: string;
  UNALLOCATED_FIELD_MAP?: string;
  UNALLOCATED_STATUS_MAP?: string;
  UNALLOCATED_WARN?: string;
  UNALLOCATED_MAX_HOURS?: string;
  REFUNDS_PATH?: string;
  REFUNDS_LIST_PROPERTY?: string;
  REFUNDS_FIELD_MAP?: string;
  REFUNDS_STATUS_MAP?: string;
  REFUND_STUCK_HOURS?: string;
  REVERSALS_PATH?: string;
  REVERSALS_LIST_PROPERTY?: string;
  REVERSALS_FIELD_MAP?: string;
  REVERSALS_WARN?: string;
  UPTIME_URLS?: string;
  UPTIME_SLOW_MS?: string;
  WINDOW_MINUTES?: string;
  MIN_JOBS_FOR_RATES?: string;
  FAIL_RATE_WARN?: string;
  FAIL_RATE_CRITICAL?: string;
  REVIEW_RATE_WARN?: string;
  P95_DURATION_WARN_MS?: string;
  CONSECUTIVE_FAILURES_CRITICAL?: string;
  IDLE_ALERT_MINUTES?: string;
  ACTIVE_HOURS?: string;
  ALERT_FORMAT?: string;
  ALERT_WEBHOOK_URL?: string;
  RESEND_API_KEY?: string;
  ALERT_EMAIL_TO?: string;
  ALERT_EMAIL_FROM?: string;
  REMIND_MINUTES?: string;
  DASHBOARD_URL?: string;
  ADMIN_TOKEN?: string;
  DASHBOARD_USERNAME?: string;
  DASHBOARD_PASSWORD?: string;
  DASHBOARD_SESSION_SECRET?: string;
}

export interface Thresholds {
  windowMinutes: number;
  minJobsForRates: number;
  failRateWarn: number;
  failRateCritical: number;
  reviewRateWarn: number;
  p95DurationWarnMs: number;
  consecutiveFailuresCritical: number;
  idleAlertMinutes: number;
  /** Zambia local hours [start, end). */
  activeHours: [number, number];
  uptimeSlowMs: number;
  /** Warn when at least this many payments failed in the window. 0 = off. */
  paymentFailuresWarn: number;
  paymentFailRateCritical: number;
  paymentConsecutiveFailuresCritical: number;
  /** Critical when a network sends no payments for this long during active hours. 0 = off. */
  paymentQuietMinutes: number;
  paymentQuietProviders: string[];
  /** Warn when this many PAYGO tokens failed in the window. 0 = off. */
  tokenFailuresWarn: number;
  tokenFailRateCritical: number;
  /** A paid loan repayment without a token after this many minutes counts as missing. 0 = off. */
  tokenGapMinutes: number;
  /** Missing tokens: warn at 1, critical at this many. */
  tokenGapCritical: number;
  /** Payment types that should produce a token, upper case. */
  tokenPaymentTypes: string[];
  /** Warn when this many OTPs failed to generate or send in the window. 0 = off. */
  otpFailuresWarn: number;
  otpFailRateCritical: number;
  /** Warn when this many unallocated payments are open. 0 = off. */
  unallocatedWarn: number;
  /** Warn when an unallocated payment has been open this long. 0 = off. */
  unallocatedMaxHours: number;
  /** Warn when a refund has been approved but not processed for this long. 0 = off. */
  refundStuckHours: number;
  /** Warn when this many reversals happen in one Zambian day. 0 = off. */
  reversalsWarn: number;
}

/** One DIRA list endpoint the bot reads. An empty path turns that check off in live mode. */
export interface Endpoint {
  path: string;
  listProperty: string;
  fieldMap: Record<string, string>;
  statusMap: Record<string, string>;
}

export interface LiveSource {
  baseUrl: string;
  jobsPath: string;
  healthPath: string;
  authHeader: string;
  token: string | undefined;
  listProperty: string;
  fieldMap: Record<string, string>;
  statusMap: Record<string, string>;
  payments: Endpoint;
  tokens: Endpoint;
  otps: Endpoint;
  unallocated: Endpoint;
  refunds: Endpoint;
  reversals: Endpoint;
}

export interface Config {
  source: "live" | "sample";
  live: LiveSource;
  uptimeUrls: string[];
  thresholds: Thresholds;
  alertFormat: "slack" | "discord" | "generic";
  webhookUrl: string | undefined;
  /** Null when email isn't set up (no API key or no recipient). */
  email: EmailConfig | null;
  remindMinutes: number;
  dashboardUrl: string;
}

export interface EmailConfig {
  apiKey: string;
  to: string[];
  from: string;
}

/** Resend's shared sender works without your own domain, but only delivers to the Resend account's address. */
export const DEFAULT_EMAIL_FROM = "D2C Telcare DIRA Monitor <onboarding@resend.dev>";

function emailConfig(env: Env): EmailConfig | null {
  const apiKey = env.RESEND_API_KEY?.replace(/^﻿/, "").trim();
  const to = (env.ALERT_EMAIL_TO ?? "").replace(/^﻿/, "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!apiKey || to.length === 0) return null;
  for (const addr of to) if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr)) throw new Error(`ALERT_EMAIL_TO has an invalid address: "${addr}"`);
  return { apiKey, to, from: env.ALERT_EMAIL_FROM?.trim() || DEFAULT_EMAIL_FROM };
}

const DEFAULT_FIELDS: Record<string, string> = {
  id: "id",
  reference: "reference",
  module: "module",
  status: "status",
  startedAt: "startedAt",
  durationMs: "durationMs",
  errorCategory: "errorCategory",
  retryStatus: "retryStatus",
};

const DEFAULT_STATUSES: Record<string, string> = {
  succeeded: "succeeded",
  success: "succeeded",
  completed: "succeeded",
  done: "succeeded",
  failed: "failed",
  failure: "failed",
  error: "failed",
  manual_review: "manual_review",
  review: "manual_review",
  pending_review: "manual_review",
  needs_review: "manual_review",
};

const DEFAULT_PAYMENT_FIELDS: Record<string, string> = {
  id: "id",
  reference: "reference",
  provider: "provider",
  status: "status",
  amount: "amount",
  at: "createdAt",
  reason: "failureReason",
  type: "type",
};

/** Anything not listed (pending, processing, …) is ignored until it settles. */
const DEFAULT_PAYMENT_STATUSES: Record<string, string> = {
  succeeded: "succeeded",
  success: "succeeded",
  successful: "succeeded",
  completed: "succeeded",
  paid: "succeeded",
  allocated: "succeeded",
  failed: "failed",
  failure: "failed",
  error: "failed",
  declined: "failed",
  rejected: "failed",
  cancelled: "failed",
  timeout: "failed",
  expired: "failed",
};

const DEFAULT_TOKEN_STATUSES: Record<string, string> = {
  ...DEFAULT_PAYMENT_STATUSES,
  issued: "succeeded",
  generated: "succeeded",
  delivered: "succeeded",
  sent: "succeeded",
};

/** Field names and statuses each endpoint is expected to use; override with <PREFIX>_FIELD_MAP / _STATUS_MAP. */
const ENDPOINT_DEFAULTS = {
  PAYMENTS: { fields: DEFAULT_PAYMENT_FIELDS, statuses: DEFAULT_PAYMENT_STATUSES },
  TOKENS: {
    fields: { id: "id", reference: "reference", provider: "provider", status: "status", at: "createdAt", reason: "failureReason", paymentReference: "paymentReference" },
    statuses: DEFAULT_TOKEN_STATUSES,
  },
  OTPS: {
    fields: { id: "id", reference: "reference", purpose: "purpose", status: "status", at: "createdAt", reason: "failureReason" },
    statuses: { ...DEFAULT_TOKEN_STATUSES, verified: "succeeded", used: "succeeded", undelivered: "failed", not_sent: "failed" },
  },
  UNALLOCATED: {
    fields: { reference: "reference", provider: "provider", amount: "amount", at: "receivedAt", reason: "reason", status: "status" },
    statuses: { open: "open", pending: "open", unallocated: "open", unmatched: "open", resolved: "resolved", allocated: "resolved", reassigned: "resolved", refunded: "resolved" },
  },
  REFUNDS: {
    fields: { reference: "reference", status: "status", amount: "amount", requestedAt: "createdAt", approvedAt: "approvedAt", reason: "reason" },
    statuses: {
      initiated: "initiated", requested: "initiated", pending: "initiated", recommended: "initiated",
      approved: "approved", processed: "processed", completed: "processed", paid: "processed", rejected: "rejected", cancelled: "rejected",
    },
  },
  REVERSALS: { fields: { reference: "reference", amount: "amount", at: "createdAt", reason: "reason" }, statuses: {} },
} satisfies Record<string, { fields: Record<string, string>; statuses: Record<string, string> }>;

function endpoint(env: Env, prefix: keyof typeof ENDPOINT_DEFAULTS): Endpoint {
  const e = env as unknown as Record<string, string | undefined>;
  const d = ENDPOINT_DEFAULTS[prefix];
  return {
    path: e[`${prefix}_PATH`]?.trim() ?? "",
    listProperty: e[`${prefix}_LIST_PROPERTY`] ?? env.LIST_PROPERTY ?? "",
    fieldMap: { ...d.fields, ...json(e[`${prefix}_FIELD_MAP`], `${prefix}_FIELD_MAP`) },
    statusMap: { ...d.statuses, ...lowerKeys(json(e[`${prefix}_STATUS_MAP`], `${prefix}_STATUS_MAP`)) },
  };
}

const list = (value: string | undefined, fallback: string) =>
  (value ?? fallback).split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);

const lowerKeys = (m: Record<string, string>) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k.toLowerCase(), v]));

function num(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined || value.trim() === "") return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new Error(`${name} must be a non-negative number, got "${value}"`);
  return n;
}

function json(value: string | undefined, name: string): Record<string, string> {
  if (!value || value.trim() === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error(`${name} is not valid JSON`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`${name} must be a JSON object`);
  return Object.fromEntries(Object.entries(parsed).map(([k, v]) => [k, String(v)]));
}

function hours(value: string | undefined): [number, number] {
  const m = /^\s*(\d{1,2})\s*-\s*(\d{1,2})\s*$/.exec(value ?? "07-18");
  if (!m) throw new Error(`ACTIVE_HOURS must look like "07-18", got "${value}"`);
  return [Number(m[1]), Number(m[2])];
}

export function loadConfig(env: Env): Config {
  const format = (env.ALERT_FORMAT ?? "slack").toLowerCase();
  if (format !== "slack" && format !== "discord" && format !== "generic") {
    throw new Error(`ALERT_FORMAT must be slack, discord or generic, got "${env.ALERT_FORMAT}"`);
  }
  const statusExtra = json(env.STATUS_MAP, "STATUS_MAP");
  return {
    source: env.SOURCE === "live" ? "live" : "sample",
    live: {
      baseUrl: (env.DIRA_BASE_URL ?? "").replace(/\/+$/, ""),
      jobsPath: env.JOBS_PATH ?? "/api/ocr/jobs?from={from}&to={to}",
      healthPath: env.HEALTH_PATH ?? "",
      authHeader: env.DIRA_AUTH_HEADER || "Authorization",
      token: env.DIRA_API_TOKEN || undefined,
      listProperty: env.LIST_PROPERTY ?? "",
      fieldMap: { ...DEFAULT_FIELDS, ...json(env.FIELD_MAP, "FIELD_MAP") },
      statusMap: {
        ...DEFAULT_STATUSES,
        ...lowerKeys(statusExtra),
      },
      payments: endpoint(env, "PAYMENTS"),
      tokens: endpoint(env, "TOKENS"),
      otps: endpoint(env, "OTPS"),
      unallocated: endpoint(env, "UNALLOCATED"),
      refunds: endpoint(env, "REFUNDS"),
      reversals: endpoint(env, "REVERSALS"),
    },
    uptimeUrls: (env.UPTIME_URLS ?? "").split(",").map((u) => u.trim()).filter(Boolean),
    thresholds: {
      windowMinutes: num(env.WINDOW_MINUTES, 60, "WINDOW_MINUTES") || 60,
      minJobsForRates: num(env.MIN_JOBS_FOR_RATES, 5, "MIN_JOBS_FOR_RATES"),
      failRateWarn: num(env.FAIL_RATE_WARN, 0.1, "FAIL_RATE_WARN"),
      failRateCritical: num(env.FAIL_RATE_CRITICAL, 0.25, "FAIL_RATE_CRITICAL"),
      reviewRateWarn: num(env.REVIEW_RATE_WARN, 0.3, "REVIEW_RATE_WARN"),
      p95DurationWarnMs: num(env.P95_DURATION_WARN_MS, 30_000, "P95_DURATION_WARN_MS"),
      consecutiveFailuresCritical: num(env.CONSECUTIVE_FAILURES_CRITICAL, 5, "CONSECUTIVE_FAILURES_CRITICAL"),
      idleAlertMinutes: num(env.IDLE_ALERT_MINUTES, 0, "IDLE_ALERT_MINUTES"),
      activeHours: hours(env.ACTIVE_HOURS),
      uptimeSlowMs: num(env.UPTIME_SLOW_MS, 5000, "UPTIME_SLOW_MS"),
      paymentFailuresWarn: num(env.PAYMENT_FAILURES_WARN, 1, "PAYMENT_FAILURES_WARN"),
      paymentFailRateCritical: num(env.PAYMENT_FAIL_RATE_CRITICAL, 0.25, "PAYMENT_FAIL_RATE_CRITICAL"),
      paymentConsecutiveFailuresCritical: num(env.PAYMENT_CONSECUTIVE_FAILURES_CRITICAL, 3, "PAYMENT_CONSECUTIVE_FAILURES_CRITICAL"),
      paymentQuietMinutes: num(env.PAYMENT_QUIET_MINUTES, 60, "PAYMENT_QUIET_MINUTES"),
      paymentQuietProviders: list(env.PAYMENT_QUIET_PROVIDERS, "AIRTEL,MTN,ZAMTEL"),
      tokenFailuresWarn: num(env.TOKEN_FAILURES_WARN, 1, "TOKEN_FAILURES_WARN"),
      tokenFailRateCritical: num(env.TOKEN_FAIL_RATE_CRITICAL, 0.25, "TOKEN_FAIL_RATE_CRITICAL"),
      tokenGapMinutes: num(env.TOKEN_GAP_MINUTES, 10, "TOKEN_GAP_MINUTES"),
      tokenGapCritical: num(env.TOKEN_GAP_CRITICAL, 5, "TOKEN_GAP_CRITICAL"),
      tokenPaymentTypes: list(env.TOKEN_PAYMENT_TYPES, "LOAN_REPAYMENT"),
      otpFailuresWarn: num(env.OTP_FAILURES_WARN, 1, "OTP_FAILURES_WARN"),
      otpFailRateCritical: num(env.OTP_FAIL_RATE_CRITICAL, 0.25, "OTP_FAIL_RATE_CRITICAL"),
      unallocatedWarn: num(env.UNALLOCATED_WARN, 10, "UNALLOCATED_WARN"),
      unallocatedMaxHours: num(env.UNALLOCATED_MAX_HOURS, 24, "UNALLOCATED_MAX_HOURS"),
      refundStuckHours: num(env.REFUND_STUCK_HOURS, 48, "REFUND_STUCK_HOURS"),
      reversalsWarn: num(env.REVERSALS_WARN, 5, "REVERSALS_WARN"),
    },
    alertFormat: format,
    webhookUrl: env.ALERT_WEBHOOK_URL || undefined,
    email: emailConfig(env),
    remindMinutes: num(env.REMIND_MINUTES, 120, "REMIND_MINUTES"),
    dashboardUrl: env.DASHBOARD_URL ?? "",
  };
}
