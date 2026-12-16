import { formatText } from "./alert.ts";
import { financeSections, type Section } from "./sections.ts";
import type { Report } from "./types.ts";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const pct = (n: number | null) => (n === null ? "—" : `${Math.round(n * 100)}%`);

function sectionCard(s: Section): string {
  const tables = s.tables.map((t) => `<h3 style="font-size:14px;margin:16px 0 6px">${esc(t.caption)}</h3>
<div class="wrap"><table><tr>${t.columns.map((c) => `<th>${esc(c)}</th>`).join("")}</tr>
${t.rows.map((r) => `<tr>${r.map((v, i) => `<td${i === r.length - 1 ? ' class="critical"' : ""}>${esc(v)}</td>`).join("")}</tr>`).join("")}
</table></div>${t.more > 0 ? `<p style="color:var(--muted)">…and ${t.more} more</p>` : ""}`);
  return `<div class="card"><h2>${esc(s.title)}</h2><div class="wrap"><table>
${s.facts.map(([k, v]) => `<tr><td style="color:var(--muted)">${esc(k)}</td><td><strong>${esc(v)}</strong></td></tr>`).join("")}
</table></div>${tables.join("")}</div>`;
}

/** Human-readable view of one report. Only served publicly in sample mode. */
export function renderPage(report: Report, dashboardUrl: string): string {
  const levelLabel = { ok: "Healthy", warn: "Warning", critical: "Critical" }[report.level];
  const t = report.totals;
  const operations = financeSections(report, `last ${report.windowMinutes} minutes`, Date.parse(report.checkedAt));
  const time = (ms: number) =>
    new Date(ms).toLocaleString("en-GB", { timeZone: "Africa/Lusaka", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const preview = report.level === "ok" ? "No alert. Everything is within thresholds." : formatText(report, "alert", dashboardUrl);

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>D2C Telcare — DIRA Health Monitor</title>
<style>
:root{--bg:#f7f9fc;--card:#fff;--text:#000;--muted:#4a515c;--line:#d9e0e9;--ok:#0064ff;--warn:#00a3ff;--crit:#003c99;--chip:#ebf3ff}
@media (prefers-color-scheme:dark){:root{--bg:#10233b;--card:#18324f;--text:#fff;--muted:#ccedff;--line:#35506e;--ok:#00a3ff;--warn:#ccedff;--crit:#d6e6ff;--chip:#0758d8}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:960px;margin:0 auto;padding:24px 16px 48px}h1{font-size:22px;margin:0}h2{font-size:16px;margin:0 0 12px}.brand-lockup{display:flex;align-items:center;gap:14px}.brand-logo{width:150px;height:auto;max-height:42px;object-fit:contain;object-position:left center}
.sub{color:var(--muted);margin:4px 0 20px}.banner{background:var(--chip);border-left:4px solid var(--warn);padding:10px 14px;border-radius:6px;margin-bottom:20px}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:18px;margin-bottom:16px}
.status{font-weight:700;font-size:18px}.ok{color:var(--ok)}.warn{color:var(--warn)}.critical{color:var(--crit)}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:12px}.stat .v{font-size:24px;font-weight:700}.stat .l{color:var(--muted);font-size:13px}
table{width:100%;border-collapse:collapse;font-size:14px}th,td{text-align:left;padding:8px 6px;border-bottom:1px solid var(--line)}th{color:var(--muted);font-weight:600}
.wrap{overflow-x:auto}pre{white-space:pre-wrap;background:var(--chip);padding:14px;border-radius:8px;margin:0;font:13px/1.5 ui-monospace,Consolas,monospace}
ul{margin:0;padding-left:20px}a{color:inherit}.btn{display:inline-block;padding:8px 14px;border:1px solid var(--line);border-radius:8px;text-decoration:none;background:var(--card)}
</style></head><body><main>
<div class="brand-lockup"><img class="brand-logo" src="/assets/d2c-telcare-logo.png" alt="D2C Telcare"><h1>DIRA health monitor</h1></div>
<p class="sub">Checked ${esc(time(Date.parse(report.checkedAt)))} (Zambia time) · last ${report.windowMinutes} minutes · runs every 15 minutes</p>
${report.source === "sample" ? `<div class="banner"><strong>Sample data.</strong> The OCR, payment, token, refund and reversal figures are made up, because DIRA doesn't have endpoints for them yet. The website uptime check is real.</div>` : ""}
<div class="card"><span class="status ${report.level}">${levelLabel}</span>
${report.findings.length ? `<ul style="margin-top:10px">${report.findings.map((f) => `<li class="${f.level}">${esc(f.message)}</li>`).join("")}</ul>` : `<p style="margin:6px 0 0;color:var(--muted)">All checks within thresholds.</p>`}
<p style="margin:14px 0 0"><a class="btn" href="/">Run the check again</a> <a class="btn" href="/dashboard">Failed payments and OTPs by day</a></p></div>
${operations.length ? `<h2>Payments and other operational checks</h2>${operations.map(sectionCard).join("")}` : ""}
<div class="card"><div class="grid">
<div class="stat"><div class="v">${t.jobs}</div><div class="l">OCR jobs</div></div>
<div class="stat"><div class="v">${pct(report.failureRate)}</div><div class="l">Failed (${t.failed})</div></div>
<div class="stat"><div class="v">${pct(report.reviewRate)}</div><div class="l">Manual review (${t.manualReview})</div></div>
<div class="stat"><div class="v">${report.p95DurationMs === null ? "—" : (report.p95DurationMs / 1000).toFixed(1) + "s"}</div><div class="l">Slowest 5% take</div></div>
</div></div>
<div class="card"><h2>Websites</h2><div class="wrap"><table><tr><th>URL</th><th>Result</th><th>Response time</th></tr>
${report.uptime.map((u) => `<tr><td>${esc(u.url)}</td><td class="${u.ok ? "ok" : "critical"}">${u.ok ? `Up (${u.status})` : esc(String(u.status ?? u.error ?? "No response"))}</td><td>${u.latencyMs === null ? "—" : (u.latencyMs / 1000).toFixed(1) + "s"}</td></tr>`).join("") || `<tr><td colspan="3">None configured</td></tr>`}
</table></div></div>
<div class="card"><h2>By module</h2><div class="wrap"><table><tr><th>Module</th><th>Jobs</th><th>Failed</th><th>Manual review</th></tr>
${Object.entries(report.byModule).map(([m, s]) => `<tr><td>${esc(m)}</td><td>${s.jobs}</td><td>${s.failed}</td><td>${s.manualReview}</td></tr>`).join("") || `<tr><td colspan="4">No jobs in this window</td></tr>`}
</table></div></div>
<div class="card"><h2>Recent exceptions</h2><div class="wrap"><table><tr><th>Time</th><th>Job reference</th><th>Module</th><th>Error</th><th>Outcome</th></tr>
${report.recentExceptions.map((j) => `<tr><td>${esc(time(j.startedAt))}</td><td>${esc(j.reference)}</td><td>${esc(j.module)}</td><td>${esc(j.errorCategory ?? "—")}</td><td class="${j.status === "failed" ? "critical" : "warn"}">${j.status === "failed" ? "Failed" : "Manual review"}</td></tr>`).join("") || `<tr><td colspan="5">None</td></tr>`}
</table></div></div>
<div class="card"><h2>What the chat alert would say</h2><pre>${esc(preview)}</pre></div>
</main></body></html>`;
}
