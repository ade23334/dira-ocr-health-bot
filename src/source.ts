import type { Endpoint, LiveSource } from "./config.ts";
import type { HealthReading, Job, JobStatus, Otp, Payment, Refund, Reversal, Token, UnallocatedPayment, UptimeResult } from "./types.ts";

const TIMEOUT_MS = 15_000;

/** Converts one raw DIRA row to a Job. Returns null for in-progress or unrecognised rows. */
export function normaliseJob(raw: Record<string, unknown>, live: LiveSource): Job | null {
  const f = live.fieldMap;
  const get = (key: string): unknown => raw[f[key] ?? key];
  const status = live.statusMap[String(get("status") ?? "").toLowerCase()] as JobStatus | undefined;
  if (status !== "succeeded" && status !== "failed" && status !== "manual_review") return null;
  const startedRaw = get("startedAt");
  const startedAt = typeof startedRaw === "number" ? startedRaw : Date.parse(String(startedRaw ?? ""));
  if (!Number.isFinite(startedAt)) return null;
  const duration = Number(get("durationMs"));
  const str = (key: string): string | null => {
    const v = get(key);
    return v === undefined || v === null || v === "" ? null : String(v);
  };
  return {
    id: str("id") ?? str("reference") ?? "",
    reference: str("reference") ?? str("id") ?? "—",
    module: str("module") ?? "Unspecified",
    status,
    startedAt,
    durationMs: get("durationMs") !== undefined && get("durationMs") !== null && Number.isFinite(duration) ? duration : null,
    errorCategory: str("errorCategory"),
    retryStatus: str("retryStatus"),
  };
}

async function fetchJson(url: string, live: LiveSource): Promise<unknown> {
  const headers: Record<string, string> = { Accept: "application/json", "User-Agent": "d2c-telcare-dira-monitor" };
  if (live.token) {
    headers[live.authHeader] = live.authHeader.toLowerCase() === "authorization" ? `Bearer ${live.token}` : live.token;
  }
  let res: Response;
  try {
    res = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw new Error(`couldn't reach ${url}: ${(e as Error).message}`);
  }
  if (!res.ok) throw new Error(`${url} answered ${res.status} ${res.statusText}`.trim());
  const type = res.headers.get("content-type") ?? "";
  if (!type.includes("json")) throw new Error(`${url} didn't return JSON (got "${type || "no content type"}")`);
  return res.json();
}

/** Fetches `path` for the window and returns the list of rows in the response. */
async function loadLiveList(live: LiveSource, path: string, listProperty: string, from: number, to: number, what: string, setting: string) {
  if (!live.baseUrl) throw new Error("DIRA_BASE_URL is not set");
  const url =
    live.baseUrl +
    path
      .replace("{from}", encodeURIComponent(new Date(from).toISOString()))
      .replace("{to}", encodeURIComponent(new Date(to).toISOString()));
  const body = await fetchJson(url, live);
  const list = listProperty ? (body as Record<string, unknown>)?.[listProperty] : body;
  if (!Array.isArray(list)) throw new Error(`the ${what} response isn't a list (set ${setting})`);
  return list as unknown[];
}

export async function loadLiveJobs(live: LiveSource, from: number, to: number): Promise<{ jobs: Job[]; skipped: number }> {
  const list = await loadLiveList(live, live.jobsPath, live.listProperty, from, to, "jobs", "LIST_PROPERTY");
  const jobs = list
    .map((r) => (r && typeof r === "object" ? normaliseJob(r as Record<string, unknown>, live) : null))
    .filter((j): j is Job => j !== null);
  return { jobs, skipped: list.length - jobs.length };
}

type Row = Record<string, unknown>;

/** Reads one raw row through an endpoint's field and status maps. */
function reader(raw: Row, ep: Endpoint) {
  const get = (key: string): unknown => raw[ep.fieldMap[key] ?? key];
  const str = (key: string): string | null => {
    const v = get(key);
    return v === undefined || v === null || v === "" ? null : String(v);
  };
  const time = (key: string): number | null => {
    const v = get(key);
    if (v === undefined || v === null || v === "") return null;
    const t = typeof v === "number" ? v : Date.parse(String(v));
    return Number.isFinite(t) ? t : null;
  };
  const amount = (key: string): number | null => {
    const n = str(key) === null ? NaN : Number(get(key));
    return Number.isFinite(n) ? n : null;
  };
  const status = (): string | undefined => ep.statusMap[String(get("status") ?? "").toLowerCase()];
  return { str, time, amount, status };
}

/** Converts one raw DIRA payment row. Returns null for pending or unrecognised rows. */
export function normalisePayment(raw: Row, ep: Endpoint): Payment | null {
  const r = reader(raw, ep);
  const status = r.status();
  const at = r.time("at");
  if ((status !== "succeeded" && status !== "failed") || at === null) return null;
  return {
    id: r.str("id") ?? r.str("reference") ?? "",
    reference: r.str("reference") ?? r.str("id") ?? "—",
    provider: (r.str("provider") ?? "Unspecified").toUpperCase(),
    status,
    amount: r.amount("amount"),
    at,
    reason: r.str("reason"),
    type: r.str("type")?.toUpperCase() ?? null,
  };
}

/** Converts one raw PAYGO token row. Returns null for pending or unrecognised rows. */
export function normaliseToken(raw: Row, ep: Endpoint): Token | null {
  const r = reader(raw, ep);
  const status = r.status();
  const at = r.time("at");
  if ((status !== "succeeded" && status !== "failed") || at === null) return null;
  return {
    id: r.str("id") ?? r.str("reference") ?? "",
    reference: r.str("reference") ?? r.str("id") ?? "—",
    provider: (r.str("provider") ?? "Unspecified").toUpperCase(),
    status,
    at,
    reason: r.str("reason"),
    paymentReference: r.str("paymentReference"),
  };
}

/** Converts one raw OTP row. Returns null for pending or unrecognised rows. */
export function normaliseOtp(raw: Row, ep: Endpoint): Otp | null {
  const r = reader(raw, ep);
  const status = r.status();
  const at = r.time("at");
  if ((status !== "succeeded" && status !== "failed") || at === null) return null;
  return {
    id: r.str("id") ?? r.str("reference") ?? "",
    reference: r.str("reference") ?? r.str("id") ?? "—",
    purpose: (r.str("purpose") ?? "Unspecified").toUpperCase(),
    status,
    at,
    reason: r.str("reason"),
  };
}

/** An open unallocated payment, or null if it's been resolved or has no time. No status = open. */
export function normaliseUnallocated(raw: Row, ep: Endpoint): UnallocatedPayment | null {
  const r = reader(raw, ep);
  const at = r.time("at");
  if (at === null || (r.str("status") !== null && r.status() !== "open")) return null;
  return { reference: r.str("reference") ?? "—", provider: (r.str("provider") ?? "Unspecified").toUpperCase(), amount: r.amount("amount"), at, reason: r.str("reason") };
}

export function normaliseRefund(raw: Row, ep: Endpoint): Refund | null {
  const r = reader(raw, ep);
  const status = r.status();
  if (status !== "initiated" && status !== "approved" && status !== "processed" && status !== "rejected") return null;
  return { reference: r.str("reference") ?? "—", status, amount: r.amount("amount"), requestedAt: r.time("requestedAt"), approvedAt: r.time("approvedAt"), reason: r.str("reason") };
}

export function normaliseReversal(raw: Row, ep: Endpoint): Reversal | null {
  const r = reader(raw, ep);
  const at = r.time("at");
  return at === null ? null : { reference: r.str("reference") ?? "—", amount: r.amount("amount"), at, reason: r.str("reason") };
}

async function loadLiveRows<T>(live: LiveSource, ep: Endpoint, prefix: string, from: number, to: number, normalise: (raw: Row, ep: Endpoint) => T | null): Promise<T[]> {
  const rows = await loadLiveList(live, ep.path, ep.listProperty, from, to, prefix.toLowerCase(), `${prefix}_LIST_PROPERTY`);
  return rows.map((r) => (r && typeof r === "object" ? normalise(r as Row, ep) : null)).filter((x): x is T => x !== null);
}

export const loadLivePayments = (live: LiveSource, from: number, to: number) => loadLiveRows(live, live.payments, "PAYMENTS", from, to, normalisePayment);
export const loadLiveTokens = (live: LiveSource, from: number, to: number) => loadLiveRows(live, live.tokens, "TOKENS", from, to, normaliseToken);
export const loadLiveOtps = (live: LiveSource, from: number, to: number) => loadLiveRows(live, live.otps, "OTPS", from, to, normaliseOtp);
export const loadLiveReversals = (live: LiveSource, from: number, to: number) => loadLiveRows(live, live.reversals, "REVERSALS", from, to, normaliseReversal);
/** Snapshots of open items; {from}/{to}, if the path has them, cover the last 90 days. */
export const loadLiveUnallocated = (live: LiveSource, now: number) => loadLiveRows(live, live.unallocated, "UNALLOCATED", now - 90 * 864e5, now, normaliseUnallocated);
export const loadLiveRefunds = (live: LiveSource, now: number) => loadLiveRows(live, live.refunds, "REFUNDS", now - 90 * 864e5, now, normaliseRefund);

export async function loadLiveHealth(live: LiveSource): Promise<HealthReading | null> {
  if (!live.healthPath) return null;
  try {
    const h = (await fetchJson(live.baseUrl + live.healthPath, live)) as Record<string, unknown>;
    const s = String(h?.status ?? "").toLowerCase();
    const status = ["operational", "ok", "up", "healthy"].includes(s)
      ? "operational"
      : ["degraded", "slow", "warning"].includes(s)
        ? "degraded"
        : ["down", "outage", "error", "unhealthy"].includes(s)
          ? "down"
          : "unknown";
    return { status, message: h?.message ? String(h.message) : null };
  } catch (e) {
    return { status: "unknown", message: `health endpoint failed: ${(e as Error).message}` };
  }
}

export async function checkUptime(url: string): Promise<UptimeResult> {
  const started = Date.now();
  try {
    const res = await fetch(url, {
      redirect: "follow",
      headers: { "User-Agent": "d2c-telcare-dira-monitor" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await res.body?.cancel();
    return { url, ok: res.status < 400, status: res.status, latencyMs: Date.now() - started, error: null };
  } catch (e) {
    return { url, ok: false, status: null, latencyMs: null, error: (e as Error).message };
  }
}

// ---- Sample data -------------------------------------------------------------------------------

const MODULES = ["Customer onboarding", "Loan application", "KYC refresh"];
const ERRORS = ["Blurry image", "Name doesn't match form", "NRC number unreadable", "Glare on document", "Timed out"];

/** Small deterministic PRNG so the same 5-minute slot always yields the same sample jobs. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Made-up jobs between `from` and `to`: busier in Zambian working hours, ~85% succeed. */
export function sampleJobs(from: number, to: number): Job[] {
  const SLOT = 5 * 60_000;
  const jobs: Job[] = [];
  for (let slot = Math.floor(from / SLOT) * SLOT; slot < to; slot += SLOT) {
    const r = rng(slot / SLOT);
    const zambiaHour = new Date(slot + 2 * 3_600_000).getUTCHours();
    const busy = zambiaHour >= 7 && zambiaHour < 18;
    const count = Math.floor(r() * (busy ? 4 : 1.3));
    for (let i = 0; i < count; i++) {
      const startedAt = slot + Math.floor(r() * SLOT);
      if (startedAt < from || startedAt > to) continue;
      const roll = r();
      const status: JobStatus = roll < 0.85 ? "succeeded" : roll < 0.95 ? "manual_review" : "failed";
      jobs.push({
        id: `S-${slot / SLOT}-${i}`,
        reference: `OCR-${String(Math.floor(r() * 900_000) + 100_000)}-${String(i).padStart(2, "0")}`,
        module: MODULES[Math.floor(r() * MODULES.length)]!,
        status,
        startedAt,
        durationMs: Math.round(1500 + r() * 6000 + (status === "failed" ? 8000 : 0)),
        errorCategory: status === "succeeded" ? null : ERRORS[Math.floor(r() * ERRORS.length)]!,
        retryStatus: status === "failed" ? "Retry scheduled" : status === "manual_review" ? "Waiting for review" : null,
      });
    }
  }
  return jobs.sort((a, b) => a.startedAt - b.startedAt);
}

const PAYMENT_REASONS = ["Insufficient funds", "Customer cancelled the PIN prompt", "Network timed out", "Wrong account reference"];
const TOKEN_PROVIDERS = ["BIOLITE", "SIMUSOLAR", "SOLIDTEK", "SPARK"];
const TOKEN_REASONS = ["Device provider API timed out", "Device not found at provider", "Provider rejected the request"];
const HOUR = 3_600_000;

/** Same seed, same numbers: each slot of each kind of sample data gets its own stream. */
const slotRng = (slot: number, salt: number) => rng(Math.imul(slot, 2654435761) ^ salt);
const pick = <T>(r: () => number, items: readonly T[]) => items[Math.floor(r() * items.length)]!;
const zambiaHourOf = (ms: number) => new Date(ms + 2 * HOUR).getUTCHours();

/** Made-up mobile money payments: about 40 an hour from 06:00 to 20:00, about 0.5% fail. */
export function samplePayments(from: number, to: number): Payment[] {
  const SLOT = 15 * 60_000;
  const out: Payment[] = [];
  for (let slot = Math.floor(from / SLOT) * SLOT; slot < to; slot += SLOT) {
    const r = slotRng(slot / SLOT, 0x5eed);
    const hour = zambiaHourOf(slot);
    const count = Math.floor(r() * (hour >= 6 && hour < 20 ? 20 : 3));
    for (let i = 0; i < count; i++) {
      const at = slot + Math.floor(r() * SLOT);
      const failed = r() < 0.005;
      const net = r();
      const kind = r();
      const payment: Payment = {
        id: `P-${slot / SLOT}-${i}`,
        reference: `PAY-${String(Math.floor(r() * 900_000) + 100_000)}`,
        provider: net < 0.45 ? "AIRTEL" : net < 0.8 ? "MTN" : "ZAMTEL",
        status: failed ? "failed" : "succeeded",
        amount: Math.round(50 + r() * 450),
        at,
        reason: failed ? pick(r, PAYMENT_REASONS) : null,
        type: kind < 0.85 ? "LOAN_REPAYMENT" : kind < 0.95 ? "LAYBY" : "CASH_SALE",
      };
      if (at >= from && at <= to) out.push(payment);
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

/** Made-up PAYGO tokens, one per paid loan repayment, 30 s to 3 min later. About 0.3% fail and 0.2% never get one. */
export function sampleTokens(from: number, to: number): Token[] {
  const out: Token[] = [];
  for (const p of samplePayments(from - 5 * 60_000, to)) {
    if (p.status !== "succeeded" || p.type !== "LOAN_REPAYMENT") continue;
    const r = slotRng(Number(p.reference.slice(4)), 0x70c3);
    const roll = r();
    if (roll < 0.002) continue; // never issued
    const failed = roll < 0.005;
    const at = p.at + 30_000 + Math.floor(r() * 150_000);
    if (at < from || at > to) continue;
    out.push({
      id: `T-${p.id}`,
      reference: `TKN-${p.reference.slice(4)}`,
      provider: pick(r, TOKEN_PROVIDERS),
      status: failed ? "failed" : "succeeded",
      at,
      reason: failed ? pick(r, TOKEN_REASONS) : null,
      paymentReference: p.reference,
    });
  }
  return out.sort((a, b) => a.at - b.at);
}

/** Made-up open unallocated payments at `now`: about 4 a day come in, each resolved 2 to 30 hours later. */
export function sampleUnallocated(now: number): UnallocatedPayment[] {
  const out: UnallocatedPayment[] = [];
  for (let slot = Math.floor((now - 3 * 24 * HOUR) / HOUR) * HOUR; slot <= now; slot += HOUR) {
    const r = slotRng(slot / HOUR, 0x0a11);
    if (r() >= 0.16) continue;
    const at = slot + Math.floor(r() * HOUR);
    const resolvedAt = at + (2 + r() * 28) * HOUR;
    if (at <= now && resolvedAt > now) {
      out.push({
        reference: `PAY-${String(Math.floor(r() * 900_000) + 100_000)}`,
        provider: pick(r, ["AIRTEL", "MTN", "ZAMTEL"]),
        amount: Math.round(50 + r() * 450),
        at,
        reason: pick(r, ["Unknown account reference", "Phone number not registered", "Amount doesn't match any loan"]),
      });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

/** Made-up refunds still open at `now` (initiated or approved): a few a day, processed 1 to 60 hours after approval. */
export function sampleRefunds(now: number): Refund[] {
  const SLOT = 6 * HOUR;
  const out: Refund[] = [];
  for (let slot = Math.floor((now - 6 * 24 * HOUR) / SLOT) * SLOT; slot <= now; slot += SLOT) {
    const r = slotRng(slot / SLOT, 0x2ef0);
    if (r() >= 0.4) continue;
    const requestedAt = slot + Math.floor(r() * SLOT);
    const approvedAt = requestedAt + (2 + r() * 22) * HOUR;
    const processedAt = approvedAt + (1 + r() * 59) * HOUR;
    if (requestedAt > now || processedAt <= now) continue;
    out.push({
      reference: `REF-${String(Math.floor(r() * 90_000) + 10_000)}`,
      status: approvedAt <= now ? "approved" : "initiated",
      amount: Math.round(50 + r() * 450),
      requestedAt,
      approvedAt: approvedAt <= now ? approvedAt : null,
      reason: pick(r, ["Duplicate payment", "Paid to the wrong account", "Overpayment"]),
    });
  }
  return out.sort((a, b) => (a.requestedAt ?? 0) - (b.requestedAt ?? 0));
}

/** Made-up payment reversals: about one a day. */
export function sampleReversals(from: number, to: number): Reversal[] {
  const out: Reversal[] = [];
  for (let slot = Math.floor(from / HOUR) * HOUR; slot < to; slot += HOUR) {
    const r = slotRng(slot / HOUR, 0x4e7e);
    if (r() >= 0.05) continue;
    const at = slot + Math.floor(r() * HOUR);
    if (at < from || at > to) continue;
    out.push({
      reference: `PAY-${String(Math.floor(r() * 900_000) + 100_000)}`,
      amount: Math.round(50 + r() * 450),
      at,
      reason: pick(r, ["Posted to the wrong customer", "Duplicate posting", "Clerical error"]),
    });
  }
  return out.sort((a, b) => a.at - b.at);
}

const OTP_PURPOSES = ["LOAN_CONSENT", "LOAN_CONSENT", "LOAN_CONSENT", "HANDOVER", "HANDOVER"];
const OTP_REASONS = ["SMS gateway timed out", "Invalid phone number", "SMS gateway rejected the message"];

/** Made-up OTPs for loan consent and handover: about 10 an hour from 07:00 to 18:00, about 2% fail. */
export function sampleOtps(from: number, to: number): Otp[] {
  const SLOT = 15 * 60_000;
  const out: Otp[] = [];
  for (let slot = Math.floor(from / SLOT) * SLOT; slot < to; slot += SLOT) {
    const r = slotRng(slot / SLOT, 0x07e9);
    const hour = zambiaHourOf(slot);
    const count = Math.floor(r() * (hour >= 7 && hour < 18 ? 5 : 1));
    for (let i = 0; i < count; i++) {
      const at = slot + Math.floor(r() * SLOT);
      const failed = r() < 0.02;
      const purpose = pick(r, OTP_PURPOSES);
      const otp: Otp = {
        id: `O-${slot / SLOT}-${i}`,
        reference: `${purpose === "HANDOVER" ? "SALE" : "LN"}-${String(Math.floor(r() * 90_000) + 10_000)}`,
        purpose,
        status: failed ? "failed" : "succeeded",
        at,
        reason: failed ? pick(r, OTP_REASONS) : null,
      };
      if (at >= from && at <= to) out.push(otp);
    }
  }
  return out.sort((a, b) => a.at - b.at);
}
