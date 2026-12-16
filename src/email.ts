import type { AlertKind } from "./alert.ts";
import { areaOf, financeSections, headline, type Section } from "./sections.ts";
import type { EmailConfig } from "./config.ts";
import type { DayStats } from "./stats.ts";
import type { Report } from "./types.ts";

export interface EmailMessage {
  subject: string;
  text: string;
  html: string;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const pct = (n: number | null) => (n === null ? "—" : `${Math.round(n * 100)}%`);
const secs = (ms: number | null) => (ms === null ? "—" : `${(ms / 1000).toFixed(1)}s`);
const SAMPLE_NOTE =
  "Sample data: the OCR, payment, token, refund and reversal figures are made up because DIRA has no endpoints for them yet. Website availability is real.";

function sectionText(s: Section): string[] {
  return [
    "",
    s.title,
    ...s.facts.map(([k, v]) => `- ${k}: ${v}`),
    ...s.tables.flatMap((t) => [`${t.caption}:`, ...t.rows.map((r) => `  ${r.join("  ")}`), ...(t.more > 0 ? [`  …and ${t.more} more`] : [])]),
  ];
}

function sectionHtml(s: Section): string {
  const cell = (v: string, i: number, last: boolean) =>
    `<td style="padding:5px 6px;border-bottom:1px solid #d9e0e9${i === 1 ? ";font-weight:600" : ""}${last ? ";color:#003c99" : ""}">${esc(v)}</td>`;
  const head = (v: string) => `<th align="left" style="padding:5px 6px;border-bottom:1px solid #d9e0e9;color:#4a515c;font-weight:600">${esc(v)}</th>`;
  const tables = s.tables.map((t) => `<div style="margin:10px 0 0;color:#5b6270;font-weight:600">${esc(t.caption)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:4px 0;border-collapse:collapse;font-size:13px">
<tr>${t.columns.map(head).join("")}</tr>
${t.rows.map((r) => `<tr>${r.map((v, i) => cell(v, i, i === r.length - 1)).join("")}</tr>`).join("")}
</table>${t.more > 0 ? `<p style="margin:2px 0;color:#5b6270">…and ${t.more} more</p>` : ""}`);
  return `<div style="font-weight:700;margin:16px 0 2px">${esc(s.title)}</div>${table(s.facts.map(([k, v]) => row(k, v)).join(""))}${tables.join("")}`;
}

const COLORS = { ok: "#0064FF", warn: "#00A3FF", critical: "#003C99" } as const;

/** Simple HTML that renders the same in Gmail, Outlook and phone mail apps (inline styles, tables). */
function layout(title: string, color: string, body: string, dashboardUrl: string) {
  return `<!doctype html><html><body style="margin:0;padding:0;background:#f7f9fc;font-family:Geist,'Segoe UI',Arial,sans-serif;color:#000000">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f7f9fc;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:20px;border:1px solid #d9e0e9">
<tr><td style="padding:18px 22px;border-bottom:4px solid ${color}"><img src="https://d2ctelcare.com/assets/logos/D2C%20Logo-01.png" alt="D2C Telcare" width="150" style="display:block;width:150px;height:auto;margin-bottom:10px"><div style="font-size:18px;font-weight:700;color:${color}">${esc(title)}</div></td></tr>
<tr><td style="padding:18px 22px;font-size:14px;line-height:1.5">${body}</td></tr>
${dashboardUrl ? `<tr><td style="padding:0 22px 20px"><a href="${esc(dashboardUrl)}" style="color:#0064ff">Open the D2C Telcare DIRA CRM dashboard</a></td></tr>` : ""}
</table>
<p style="font-size:12px;color:#6b7280;margin:12px 0 0">Sent by D2C Telcare DIRA monitoring.</p>
</td></tr></table></body></html>`;
}

const row = (label: string, value: string) =>
  `<tr><td style="padding:6px 0;color:#5b6270;width:55%">${esc(label)}</td><td style="padding:6px 0;font-weight:600">${esc(value)}</td></tr>`;
const table = (rows: string) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 4px;border-collapse:collapse">${rows}</table>`;
const note = (s: string) => `<p style="background:#ebf3ff;border-left:4px solid #00a3ff;padding:8px 12px;margin:0 0 12px">${esc(s)}</p>`;
const list = (items: string[]) => (items.length ? `<ul style="margin:6px 0 10px;padding-left:20px">${items.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>` : "");

/** A problem alert, reminder or all-clear. */
export function alertEmail(report: Report, kind: AlertKind, dashboardUrl: string): EmailMessage {
  const level = kind === "recovery" ? "ok" : report.level;
  const word = kind === "recovery" ? "Recovered" : report.level === "critical" ? "Critical" : "Warning";
  // Name the part of DIRA that has the problem, e.g. "DIRA payment warning: 1 payment failed …".
  const lead = headline(report);
  const area = lead ? areaOf(lead) : "OCR";
  const subject =
    kind === "recovery"
      ? "D2C Telcare | DIRA OCR: recovered, all checks back to normal"
      : `D2C Telcare | DIRA ${area} ${word.toLowerCase()}${kind === "reminder" ? " (still unresolved)" : ""}: ${lead?.message ?? "problem detected"}`;
  const heading = kind === "recovery" ? "D2C Telcare — DIRA health" : `D2C Telcare — DIRA ${area} problem`;
  const t = report.totals;
  const facts = [
    ["Checked", new Date(report.checkedAt).toLocaleString("en-GB", { timeZone: "Africa/Lusaka", dateStyle: "medium", timeStyle: "short" }) + " (Zambia)"],
    [`OCR jobs, last ${report.windowMinutes} min`, String(t.jobs)],
    ["Failed", `${pct(report.failureRate)} (${t.failed})`],
    ["Manual review", `${pct(report.reviewRate)} (${t.manualReview})`],
    ["Slowest 5% take", secs(report.p95DurationMs)],
    ...report.uptime.map((u) => [u.url, u.ok ? `Up, ${secs(u.latencyMs)}` : `DOWN (${u.status ?? u.error ?? "no response"})`]),
  ] as const;
  const sections = financeSections(report, `last ${report.windowMinutes} min`, Date.parse(report.checkedAt));

  const text = [
    `${heading}: ${word.toUpperCase()}${kind === "reminder" ? " (still unresolved)" : ""}`,
    report.source === "sample" ? SAMPLE_NOTE : "",
    ...report.findings.map((f) => `- ${f.message}`),
    kind === "recovery" ? "All checks are back within thresholds." : "",
    "",
    ...facts.map(([k, v]) => `${k}: ${v}`),
    report.topErrors.length ? `Top errors: ${report.topErrors.map((e) => `${e.category} (${e.count})`).join(", ")}` : "",
    ...sections.flatMap(sectionText),
    "",
    dashboardUrl ? `Dashboard: ${dashboardUrl}` : "",
  ]
    .join("\n")
    .replace(/\n{3,}/g, "\n\n") // drop the gaps left by optional lines
    .trim();

  const body = [
    report.source === "sample" ? note(SAMPLE_NOTE) : "",
    kind === "recovery" ? "<p style=\"margin:0 0 8px\">All checks are back within thresholds.</p>" : list(report.findings.map((f) => f.message)),
    table(facts.map(([k, v]) => row(k, v)).join("")),
    report.topErrors.length ? `<p style="margin:10px 0 0;color:#5b6270">Top errors: ${esc(report.topErrors.map((e) => `${e.category} (${e.count})`).join(", "))}</p>` : "",
    ...sections.map(sectionHtml),
  ].join("");
  return { subject, text, html: layout(`${heading}: ${word}`, COLORS[level], body, dashboardUrl) };
}

/** The once-a-day summary of one Zambian calendar day. */
export function summaryEmail(day: string, stats: DayStats | null, ocr: Report, dashboardUrl: string): EmailMessage {
  const label = new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const problems = ocr.findings.length + (stats ? Object.values(stats.uptime).filter((u) => u.up < u.checks).length : 0);
  const verdict = !stats || stats.checks === 0 ? "no checks recorded" : problems === 0 && stats.worstLevel === "ok" ? "all good" : stats.worstLevel === "critical" ? "had problems" : "some warnings";
  const subject = `D2C Telcare | DIRA OCR daily summary, ${label}: ${verdict}`;
  const color = verdict === "all good" ? COLORS.ok : verdict === "had problems" ? COLORS.critical : COLORS.warn;

  const availability = stats
    ? Object.entries(stats.uptime).map(([url, u]) => {
        const pctUp = u.checks ? (u.up / u.checks) * 100 : 0;
        const avg = u.up ? u.latencySumMs / u.up : null;
        return { url, line: `${pctUp.toFixed(pctUp === 100 ? 0 : 1)}% up (${u.up}/${u.checks} checks), average ${secs(avg)}, slowest ${secs(u.up ? u.latencyMaxMs : null)}` };
      })
    : [];
  const t = ocr.totals;
  const ocrFacts = [
    ["OCR jobs", String(t.jobs)],
    ["Succeeded", String(t.succeeded)],
    ["Failed", `${pct(ocr.failureRate)} (${t.failed})`],
    ["Manual review", `${pct(ocr.reviewRate)} (${t.manualReview})`],
    ["Slowest 5% take", secs(ocr.p95DurationMs)],
  ] as const;
  const alertLine = stats
    ? `${stats.alerts.alert} alert${stats.alerts.alert === 1 ? "" : "s"}, ${stats.alerts.reminder} reminder${stats.alerts.reminder === 1 ? "" : "s"}, ${stats.alerts.recovery} recover${stats.alerts.recovery === 1 ? "y" : "ies"} (${stats.checks} checks: ${stats.levels.ok} ok, ${stats.levels.warn} warning, ${stats.levels.critical} critical)`
    : "No checks were recorded for this day.";
  const modules = Object.entries(ocr.byModule).map(([m, s]) => `${m}: ${s.jobs} jobs, ${s.failed} failed, ${s.manualReview} manual review`);
  const sections = financeSections(ocr, "the day", Date.parse(ocr.checkedAt));

  const text = [
    `D2C Telcare DIRA OCR daily summary: ${label} (Zambia time)`,
    ocr.source === "sample" ? SAMPLE_NOTE : "",
    "",
    "Website availability",
    ...(availability.length ? availability.map((a) => `- ${a.url}: ${a.line}`) : ["- No checks recorded"]),
    "",
    "OCR",
    ...ocrFacts.map(([k, v]) => `- ${k}: ${v}`),
    ...(ocr.topErrors.length ? [`- Top errors: ${ocr.topErrors.map((e) => `${e.category} (${e.count})`).join(", ")}`] : []),
    ...modules.map((m) => `- ${m}`),
    ...sections.flatMap(sectionText),
    ...(ocr.findings.length ? ["", "Over the whole day", ...ocr.findings.map((f) => `- ${f.message}`)] : []),
    "",
    `Alerts: ${alertLine}`,
    dashboardUrl ? `Dashboard: ${dashboardUrl}` : "",
  ]
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  const h3 = (s: string) => `<div style="font-weight:700;margin:14px 0 2px">${esc(s)}</div>`;
  const body = [
    ocr.source === "sample" ? note(SAMPLE_NOTE) : "",
    h3("Website availability"),
    availability.length ? table(availability.map((a) => row(a.url, a.line)).join("")) : "<p>No checks recorded.</p>",
    h3("OCR"),
    table(ocrFacts.map(([k, v]) => row(k, v)).join("")),
    ocr.topErrors.length ? `<p style="margin:4px 0;color:#5b6270">Top errors: ${esc(ocr.topErrors.map((e) => `${e.category} (${e.count})`).join(", "))}</p>` : "",
    list(modules),
    ...sections.map(sectionHtml),
    ocr.findings.length ? h3("Over the whole day") + list(ocr.findings.map((f) => f.message)) : "",
    h3("Alerts"),
    `<p style="margin:2px 0">${esc(alertLine)}</p>`,
  ].join("");
  return { subject, text, html: layout(`Daily summary: ${label}`, color, body, dashboardUrl) };
}

/** Sends through Resend's HTTP API (https://resend.com/docs/api-reference/emails/send-email). */
export async function sendEmail(cfg: EmailConfig, msg: EmailMessage, fetchImpl: typeof fetch = fetch): Promise<void> {
  const res = await fetchImpl("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${cfg.apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: cfg.from, to: cfg.to, subject: msg.subject, text: msg.text, html: msg.html }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    // Resend explains problems in {"message": "..."}; never echo the API key.
    const detail = await res.json().then(
      (j) => (j && typeof (j as { message?: unknown }).message === "string" ? (j as { message: string }).message : ""),
      () => "",
    );
    throw new Error(`email service answered ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`);
  }
}
