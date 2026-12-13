import { age, kwacha } from "./finance.ts";
import type { Finding, Report } from "./types.ts";

/** Which part of DIRA a finding is about, for subjects and headings: "payment", "PAYGO token", "OCR", … */
export function areaOf(f: Finding): string {
  const c = f.check;
  if (c.startsWith("payments")) return "payment";
  if (c.startsWith("tokens")) return "PAYGO token";
  if (c.startsWith("otps")) return "OTP";
  if (c.startsWith("unallocated")) return "unallocated payment";
  if (c.startsWith("refunds")) return "refund";
  if (c.startsWith("reversals")) return "reversal";
  if (c.startsWith("uptime")) return "website";
  return "OCR";
}

/** The finding to lead with: the first critical one, else the first. */
export const headline = (r: Report): Finding | undefined => r.findings.find((f) => f.level === "critical") ?? r.findings[0];

/** A block of the report (payments, tokens, …) in a form the email, web page and chat message all render. */
export interface Section {
  title: string;
  /** One line for chat messages. */
  line: string;
  facts: [string, string][];
  tables: { caption: string; columns: string[]; rows: string[][]; more: number }[];
}

const pct = (n: number | null) => (n === null ? "—" : `${Math.round(n * 100)}%`);
const time = (ms: number) => new Date(ms).toLocaleString("en-GB", { timeZone: "Africa/Lusaka", hour: "2-digit", minute: "2-digit" });
const dayTime = (ms: number) =>
  new Date(ms).toLocaleString("en-GB", { timeZone: "Africa/Lusaka", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/**
 * The finance sections that are switched on, in order. `period` is e.g. "last 60 min" or "the day";
 * `now` is when the queues were read, for ages.
 */
export function financeSections(r: Report, period: string, now: number): Section[] {
  const out: Section[] = [];
  const p = r.payments;
  if (p) {
    out.push({
      title: `Payments, ${period}`,
      line: `Payments: ${p.total} · ${p.failed} failed (${pct(p.failureRate)}) · ${kwacha(p.failedAmount)} failed`,
      facts: [
        ["Payments", String(p.total)],
        ["Failed payments", `${pct(p.failureRate)} (${p.failed}), ${kwacha(p.failedAmount)}`],
        ...Object.entries(p.byProvider).map(([name, s]): [string, string] => [name, `${s.payments} payments, ${s.failed} failed`]),
      ],
      tables: p.failures.length
        ? [{ caption: "Failed payments", columns: ["Time", "Reference", "Network", "Amount", "Reason"],
            rows: p.failures.map((f) => [time(f.at), f.reference, f.provider, kwacha(f.amount), f.reason ?? "—"]), more: p.failed - p.failures.length }]
        : [],
    });
  }
  const t = r.tokens;
  if (t) {
    const missing = t.missing ?? [];
    out.push({
      title: `PAYGO tokens, ${period}`,
      line: `Tokens: ${t.total} · ${t.failed} failed${t.missing ? ` · ${missing.length} paid without a token` : ""}`,
      facts: [
        ["Tokens", String(t.total)],
        ["Failed tokens", `${pct(t.failureRate)} (${t.failed})`],
        ...(t.missing ? [["Paid but no token", String(missing.length)] as [string, string]] : []),
        ...Object.entries(t.byProvider).map(([name, s]): [string, string] => [name, `${s.tokens} tokens, ${s.failed} failed`]),
      ],
      tables: [
        ...(t.failures.length
          ? [{ caption: "Failed tokens", columns: ["Time", "Token", "Device maker", "Payment", "Reason"],
              rows: t.failures.map((f) => [time(f.at), f.reference, f.provider, f.paymentReference ?? "—", f.reason ?? "—"]), more: t.failed - t.failures.length }]
          : []),
        ...(missing.length
          ? [{ caption: "Paid but no token", columns: ["Paid at", "Payment", "Network", "Amount", "Waiting"],
              rows: missing.map((m) => [time(m.at), m.reference, m.provider, kwacha(m.amount), age(now - m.at).replace(/^0 h$/, "under 1 h")]), more: 0 }]
          : []),
      ],
    });
  }
  const o = r.otps;
  if (o) {
    out.push({
      title: `OTPs, ${period}`,
      line: `OTPs: ${o.total} · ${o.failed} failed (${pct(o.failureRate)})`,
      facts: [
        ["OTPs generated", String(o.total)],
        ["Failed OTPs", `${pct(o.failureRate)} (${o.failed})`],
        ...Object.entries(o.byPurpose).map(([name, s]): [string, string] => [name, `${s.otps} OTPs, ${s.failed} failed`]),
      ],
      tables: o.failures.length
        ? [{ caption: "Failed OTPs", columns: ["Time", "For", "Purpose", "Reason"],
            rows: o.failures.map((f) => [time(f.at), f.reference, f.purpose, f.reason ?? "—"]), more: o.failed - o.failures.length }]
        : [],
    });
  }
  const u = r.unallocated;
  if (u) {
    out.push({
      title: "Unallocated payments (now)",
      line: `Unallocated: ${u.open} open (${kwacha(u.amount)})${u.overdue.length ? `, ${u.overdue.length} overdue` : ""}`,
      facts: [
        ["Open", `${u.open} (${kwacha(u.amount)})`],
        ["Oldest", u.oldestAt === null ? "—" : `${age(now - u.oldestAt)} old`],
      ],
      tables: u.overdue.length
        ? [{ caption: "Overdue", columns: ["Received", "Reference", "Network", "Amount", "Reason"],
            rows: u.overdue.map((x) => [dayTime(x.at), x.reference, x.provider, kwacha(x.amount), x.reason ?? "—"]), more: 0 }]
        : [],
    });
  }
  const f = r.refunds;
  if (f) {
    out.push({
      title: "Refunds (now)",
      line: `Refunds: ${f.open} open, ${f.stuck.length} stuck after approval`,
      facts: [["Open refunds", String(f.open)], ["Approved but not processed in time", String(f.stuck.length)]],
      tables: f.stuck.length
        ? [{ caption: "Stuck refunds", columns: ["Approved", "Refund", "Amount", "Waiting", "Reason"],
            rows: f.stuck.map((x) => [dayTime(x.approvedAt!), x.reference, kwacha(x.amount), age(now - x.approvedAt!), x.reason ?? "—"]), more: 0 }]
        : [],
    });
  }
  const v = r.reversals;
  if (v) {
    out.push({
      title: period === "the day" ? "Reversals, the day" : "Reversals, today",
      line: `Reversals: ${v.count} (${kwacha(v.amount)})`,
      facts: [["Reversals", `${v.count} (${kwacha(v.amount)})`]],
      tables: v.items.length
        ? [{ caption: "Reversals", columns: ["Time", "Payment", "Amount", "Reason"],
            rows: v.items.map((x) => [time(x.at), x.reference, kwacha(x.amount), x.reason ?? "—"]), more: v.count - v.items.length }]
        : [],
    });
  }
  return out;
}
