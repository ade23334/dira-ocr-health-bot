import { areaOf, financeSections, headline } from "./sections.ts";
import type { Level, Report } from "./types.ts";

export interface AlertState {
  level: Level;
  /** Which checks are failing, so a different problem at the same level still alerts. */
  signature: string;
  notifiedAt: number | null;
}

export type AlertKind = "alert" | "reminder" | "recovery";

export function signatureOf(report: Report): string {
  return report.findings.map((f) => `${f.check}=${f.level}`).sort().join("|");
}

/** Decides whether this report should be posted, given what was last posted. */
export function decide(prev: AlertState | null, report: Report, remindMinutes: number, now: number): AlertKind | null {
  const sig = signatureOf(report);
  if (report.level === "ok") return prev && prev.level !== "ok" ? "recovery" : null;
  if (!prev || prev.level !== report.level || prev.signature !== sig) return "alert";
  if (remindMinutes > 0 && prev.notifiedAt !== null && now - prev.notifiedAt >= remindMinutes * 60_000) return "reminder";
  return null;
}

const pct = (n: number | null) => (n === null ? "—" : `${Math.round(n * 100)}%`);

export function formatText(report: Report, kind: AlertKind, dashboardUrl: string): string {
  const lead = headline(report);
  const head =
    kind === "recovery"
      ? "✅ D2C Telcare | DIRA OCR health: RECOVERED"
      : `${report.level === "critical" ? "🔴" : "🟠"} D2C Telcare | DIRA ${lead ? areaOf(lead) : "OCR"} problem: ${report.level === "critical" ? "CRITICAL" : "WARNING"}` +
        (kind === "reminder" ? " (still unresolved)" : "");
  const lines = [head];
  if (report.source === "sample") lines.push("⚠️ SAMPLE DATA: made-up OCR and finance figures, not real DIRA results.");
  const t = report.totals;
  lines.push(
    `Last ${report.windowMinutes} min: ${t.jobs} jobs · ${pct(report.failureRate)} failed · ` +
      `${pct(report.reviewRate)} manual review · p95 ${report.p95DurationMs === null ? "—" : `${(report.p95DurationMs / 1000).toFixed(1)}s`}`,
  );
  for (const s of financeSections(report, "", Date.parse(report.checkedAt))) lines.push(s.line);
  for (const f of report.findings) lines.push(`• ${f.message}`);
  if (report.topErrors.length) {
    lines.push(`Top errors: ${report.topErrors.map((e) => `${e.category} (${e.count})`).join(", ")}`);
  }
  if (dashboardUrl) lines.push(`Dashboard: ${dashboardUrl}`);
  return lines.join("\n");
}

export async function sendAlert(
  webhookUrl: string,
  format: "slack" | "discord" | "generic",
  report: Report,
  kind: AlertKind,
  dashboardUrl: string,
): Promise<void> {
  const text = formatText(report, kind, dashboardUrl);
  const body =
    format === "discord" ? { content: text.slice(0, 2000) }
    : format === "generic" ? { kind, text, report }
    : { text };
  const res = await fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`alert webhook answered ${res.status} ${await res.text().catch(() => "")}`.trim());
}
