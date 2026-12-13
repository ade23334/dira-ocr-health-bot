export type JobStatus = "succeeded" | "failed" | "manual_review";

export interface Job {
  id: string;
  reference: string;
  module: string;
  status: JobStatus;
  /** Epoch ms. */
  startedAt: number;
  durationMs: number | null;
  errorCategory: string | null;
  retryStatus: string | null;
}

/** One customer payment (e.g. a mobile money repayment). Pending payments are left out. */
export interface Payment {
  id: string;
  reference: string;
  /** Mobile money network or method, e.g. AIRTEL, MTN, ZAMTEL, CASH. */
  provider: string;
  status: "succeeded" | "failed";
  /** In kwacha. */
  amount: number | null;
  /** Epoch ms. */
  at: number;
  /** Why it failed, e.g. "Insufficient funds". */
  reason: string | null;
  /** What the payment is for, upper case, e.g. LOAN_REPAYMENT or CASH_SALE. Null if DIRA doesn't say. */
  type: string | null;
}

/** One PAYGO token issuance. Never holds the token code itself. */
export interface Token {
  id: string;
  reference: string;
  /** Device maker: BIOLITE, SIMUSOLAR, SOLIDTEK, SPARK. */
  provider: string;
  status: "succeeded" | "failed";
  at: number;
  reason: string | null;
  /** The payment that triggered it, if any. */
  paymentReference: string | null;
}

export interface TokenSummary {
  total: number;
  failed: number;
  failureRate: number | null;
  byProvider: Record<string, { tokens: number; failed: number }>;
  /** Newest first. */
  failures: Pick<Token, "reference" | "provider" | "at" | "reason" | "paymentReference">[];
  /** Paid loan repayments with no token after TOKEN_GAP_MINUTES. Null when the check can't run. Oldest first. */
  missing: Pick<Payment, "reference" | "provider" | "amount" | "at">[] | null;
}

/** One OTP DIRA generated and sent by SMS (loan consent, handover, …). Never holds the code itself. */
export interface Otp {
  id: string;
  /** The loan, sale or account it was for. */
  reference: string;
  /** What it's for, upper case, e.g. LOAN_CONSENT or HANDOVER. */
  purpose: string;
  status: "succeeded" | "failed";
  at: number;
  reason: string | null;
}

export interface OtpSummary {
  total: number;
  failed: number;
  failureRate: number | null;
  byPurpose: Record<string, { otps: number; failed: number }>;
  /** Newest first. */
  failures: Pick<Otp, "reference" | "purpose" | "at" | "reason">[];
}

/** An open item in DIRA's unallocated payments queue. */
export interface UnallocatedPayment {
  reference: string;
  provider: string;
  amount: number | null;
  /** When the payment came in. */
  at: number;
  reason: string | null;
}

export interface UnallocatedSummary {
  open: number;
  amount: number;
  oldestAt: number | null;
  /** Over UNALLOCATED_MAX_HOURS, oldest first. */
  overdue: UnallocatedPayment[];
}

export interface Refund {
  reference: string;
  status: "initiated" | "approved" | "processed" | "rejected";
  amount: number | null;
  requestedAt: number | null;
  approvedAt: number | null;
  reason: string | null;
}

export interface Reversal {
  reference: string;
  amount: number | null;
  at: number;
  reason: string | null;
}

export interface RefundSummary {
  /** Open refunds (initiated or approved). */
  open: number;
  /** Approved but not processed for over REFUND_STUCK_HOURS, oldest first. */
  stuck: Refund[];
}

export interface ReversalSummary {
  /** Since 00:00 Zambia time (or the whole day, in the daily summary). */
  count: number;
  amount: number;
  /** Newest first, up to 20. */
  items: Reversal[];
}

export interface PaymentSummary {
  total: number;
  succeeded: number;
  failed: number;
  failureRate: number | null;
  /** Sum of the failed payments' amounts, in kwacha. */
  failedAmount: number;
  byProvider: Record<string, { payments: number; failed: number }>;
  topReasons: { reason: string; count: number }[];
  /** Newest first. */
  failures: Pick<Payment, "reference" | "provider" | "amount" | "at" | "reason">[];
}

export type ServiceHealth = "operational" | "degraded" | "down" | "unknown";

export interface HealthReading {
  status: ServiceHealth;
  message: string | null;
}

export interface UptimeResult {
  url: string;
  ok: boolean;
  status: number | null;
  latencyMs: number | null;
  error: string | null;
}

export type Level = "ok" | "warn" | "critical";

export interface Finding {
  check: string;
  level: Exclude<Level, "ok">;
  message: string;
}

export interface Report {
  checkedAt: string;
  source: "live" | "sample";
  level: Level;
  windowMinutes: number;
  totals: { jobs: number; succeeded: number; failed: number; manualReview: number };
  failureRate: number | null;
  reviewRate: number | null;
  p95DurationMs: number | null;
  byModule: Record<string, { jobs: number; failed: number; manualReview: number }>;
  topErrors: { category: string; count: number }[];
  uptime: UptimeResult[];
  findings: Finding[];
  recentExceptions: Pick<Job, "reference" | "module" | "status" | "errorCategory" | "startedAt">[];
  /** Null when payment checks are off (live mode without PAYMENTS_PATH) or the payments couldn't be loaded. */
  payments: PaymentSummary | null;
  /** Each null when that check is off or its data couldn't be loaded (then a finding says so). */
  tokens: TokenSummary | null;
  otps: OtpSummary | null;
  unallocated: UnallocatedSummary | null;
  refunds: RefundSummary | null;
  reversals: ReversalSummary | null;
}
