import { kwacha } from "./finance.ts";
import { financeSections, type Section } from "./sections.ts";
import type { Finding, Job, Level, Otp, Payment, Report, UptimeResult } from "./types.ts";

/** A data set for the day: the records, an error message if loading failed, or null when not connected. */
type Loaded<T> = T[] | { error: string } | null;

export interface DashboardData {
  /** YYYY-MM-DD, Zambia time. */
  day: string;
  today: string;
  source: "live" | "sample";
  /** When the data was read (epoch ms). */
  readAt: number;
  payments: Loaded<Payment>;
  otps: Loaded<Otp>;
  jobs: Job[] | { error: string };
  /** The whole day evaluated, for the token, queue and reversal sections. */
  report: Report;
  /** The latest 15-minute check, shown for today only. */
  latest: { level: Level; checkedAt: string; findings: Finding[]; uptime: UptimeResult[] } | null;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const pct = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : "—");
const time = (ms: number) => new Date(ms).toLocaleTimeString("en-GB", { timeZone: "Africa/Lusaka", hour: "2-digit", minute: "2-digit" });
const dateLabel = (day: string) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const shift = (day: string, days: number) => new Date(Date.parse(`${day}T12:00:00Z`) + days * 864e5).toISOString().slice(0, 10);

/** Rows per key, e.g. failed/total per network. */
function breakdown<T extends { status: string }>(items: T[], key: (x: T) => string) {
  const m = new Map<string, { total: number; failed: number }>();
  for (const x of items) {
    const s = m.get(key(x)) ?? { total: 0, failed: 0 };
    s.total++;
    if (x.status === "failed") s.failed++;
    m.set(key(x), s);
  }
  return [...m].sort((a, b) => b[1].failed - a[1].failed || b[1].total - a[1].total);
}

function unavailable<T>(data: Loaded<T>, what: string, setting: string): string | null {
  // `what` is plural, e.g. "payments": "DIRA needs a payments endpoint", "Couldn't load payments".
  if (data === null) return `<p class="muted">Not connected yet. DIRA needs a ${what} endpoint; then set <code>${setting}</code> in wrangler.toml.</p>`;
  if (!Array.isArray(data)) return `<p class="critical">Couldn't load ${what}: ${esc(data.error)}</p>`;
  return null;
}

function table(columns: string[], rows: string[][], empty: string): string {
  return `<div class="wrap"><table class="filterable"><thead><tr>${columns.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead><tbody>
${rows.map((r) => `<tr>${r.map((v, i) => `<td${i === r.length - 1 ? ' class="critical"' : ""}>${esc(v)}</td>`).join("")}</tr>`).join("") || `<tr class="empty"><td colspan="${columns.length}">${esc(empty)}</td></tr>`}
</tbody></table></div>`;
}

const count = (n: number) => `<span class="count ${n ? "critical" : "ok"}">${n}</span>`;
const stat = (v: string, label: string, bad = false) => `<div class="stat"><div class="v${bad ? " critical" : ""}">${esc(v)}</div><div class="l">${esc(label)}</div></div>`;
const card = (id: string, title: string, body: string) => `<section class="card" id="${id}"><h2>${title}</h2>${body}</section>`;

function donutChart(
  title: string,
  slices: { label: string; value: number; tone: string }[],
  center?: { value: string; caption: string },
  context = "",
): string {
  const total = slices.reduce((sum, slice) => sum + slice.value, 0);
  const centerValue = center?.value ?? String(total);
  const centerCaption = center?.caption ?? "total";
  const circumference = 276.46;
  let offset = 0;
  const arcs = total
    ? slices.filter((slice) => slice.value > 0).map((slice) => {
        const length = circumference * slice.value / total;
        const arc = `<circle class="chart-segment ${slice.tone}" cx="56" cy="56" r="44" stroke-dasharray="${length.toFixed(2)} ${(circumference - length).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}"/>`;
        offset += length;
        return arc;
      }).join("")
    : "";
  return `<article class="chart-card"><h3>${esc(title)}</h3>${context}<div class="donut-layout">
<svg class="donut" viewBox="0 0 112 112" role="img" aria-label="${esc(`${title}: ${slices.map((s) => `${s.value} ${s.label.toLowerCase()}`).join(", ")}`)}">
<circle class="donut-track" cx="56" cy="56" r="44"/>${arcs}
<text class="donut-total" x="56" y="53">${esc(centerValue)}</text><text class="donut-caption" x="56" y="69">${esc(centerCaption)}</text></svg>
<ul class="chart-legend">${slices.map((slice) => `<li><span class="legend-dot ${slice.tone}"></span><span>${esc(slice.label)}</span><strong>${slice.value}</strong></li>`).join("")}</ul>
</div></article>`;
}

function stackedBars(title: string, rows: { label: string; succeeded: number; failed: number; review?: number }[]): string {
  const max = Math.max(0, ...rows.map((row) => row.succeeded + row.failed + (row.review ?? 0)));
  const bars = rows.map((row) => {
    const total = row.succeeded + row.failed + (row.review ?? 0);
    const width = (value: number) => max ? `${(value / max) * 100}%` : "0%";
    return `<div class="bar-row"><div class="bar-label">${esc(row.label)}</div>
<div class="bar-track" role="img" aria-label="${esc(`${row.label}: ${row.succeeded} succeeded, ${row.failed} failed${row.review === undefined ? "" : `, ${row.review} manual review`}`)}">
<span class="bar-segment success" style="width:${width(row.succeeded)}"></span><span class="bar-segment failure" style="width:${width(row.failed)}"></span>
${row.review === undefined ? "" : `<span class="bar-segment review" style="width:${width(row.review)}"></span>`}</div>
<div class="bar-values">${row.succeeded} ok · ${row.failed} failed${row.review === undefined ? "" : ` · ${row.review} review`}</div></div>`;
  }).join("");
  return `<article class="chart-card"><h3>${esc(title)}</h3>${bars || `<p class="muted chart-empty">No records for this day</p>`}
<div class="bar-legend"><span><i class="success"></i>Successful</span><span><i class="failure"></i>Failed</span>${rows.some((row) => row.review !== undefined) ? `<span><i class="review"></i>Manual review</span>` : ""}</div></article>`;
}

function horizontalBars(title: string, rows: { label: string; value: number; detail: string }[]): string {
  const max = Math.max(1, ...rows.map((row) => row.value));
  const bars = rows.map((row) => `<div class="horizontal-row">
<div class="horizontal-label">${esc(row.label)}<strong>${esc(row.detail)}</strong></div>
<div class="horizontal-track" role="img" aria-label="${esc(`${row.label}: ${row.detail}`)}"><span style="width:${(row.value / max * 100).toFixed(2)}%"></span></div>
</div>`).join("");
  return `<article class="chart-card"><h3>${esc(title)}</h3>${bars || `<p class="muted chart-empty">No records for this day</p>`}</article>`;
}

function latencyChart(title: string, rows: UptimeResult[]): string {
  const measured = rows.filter((row) => row.latencyMs !== null);
  if (!measured.length) return `<article class="chart-card"><h3>${esc(title)}</h3><p class="muted chart-empty">No response-time measurements</p></article>`;
  const width = 320;
  const height = 120;
  const padX = 12;
  const padY = 12;
  const max = Math.max(1, ...measured.map((row) => row.latencyMs ?? 0));
  const step = measured.length > 1 ? (width - padX * 2) / (measured.length - 1) : 0;
  const points = measured.map((row, i) => {
    const x = padX + i * step;
    const y = height - padY - ((row.latencyMs ?? 0) / max) * (height - padY * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");
  const labels = measured.map((row, i) => {
    const x = padX + i * step;
    return `<text class="line-label" x="${x}" y="${height - 2}" text-anchor="middle">${esc(row.url.replace(/^https?:\/\//, "").replace(/\/$/, "").slice(0, 14))}</text>`;
  }).join("");
  return `<article class="chart-card"><h3>${esc(title)}</h3>
<svg class="line-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(`${title}: ${measured.map((row) => `${row.url} ${((row.latencyMs ?? 0) / 1000).toFixed(1)} seconds`).join(", ")}`)}">
<line class="line-grid" x1="${padX}" y1="${height - padY}" x2="${width - padX}" y2="${height - padY}"/>
<polyline class="line-series" points="${points}"/>
${points.split(" ").map((point) => { const [x, y] = point.split(","); return `<circle class="line-point" cx="${x}" cy="${y}" r="4"/>`; }).join("")}
${labels}</svg></article>`;
}

function charts(data: DashboardData): string {
  const payments = Array.isArray(data.payments) ? data.payments : null;
  const otps = Array.isArray(data.otps) ? data.otps : null;
  const jobs = Array.isArray(data.jobs) ? data.jobs : null;
  const sections: string[] = [];
  if (data.latest) {
    const online = data.latest.uptime.filter((site) => site.ok).length;
    const offline = data.latest.uptime.length - online;
    const healthLabel = { ok: "All clear", warn: "Warning", critical: "Critical" }[data.latest.level];
    sections.push(donutChart("System health", [
      { label: "Online", value: online, tone: "success" },
      { label: "Offline", value: offline, tone: "failure" },
    ], {
      value: data.latest.uptime.length ? pct(online, data.latest.uptime.length) : "—",
      caption: "available",
    }, `<p class="health-context"><span class="status ${data.latest.level}">${healthLabel}</span><span class="muted">· current monitored sites</span></p>`));
  }
  if (payments) {
    const failed = payments.filter((payment) => payment.status === "failed").length;
    sections.push(donutChart("Payment outcomes", [
      { label: "Succeeded", value: payments.length - failed, tone: "success" },
      { label: "Failed", value: failed, tone: "failure" },
    ]));
  }
  if (otps) {
    const failed = otps.filter((otp) => otp.status === "failed").length;
    sections.push(donutChart("OTP delivery", [
      { label: "Sent", value: otps.length - failed, tone: "success" },
      { label: "Failed", value: failed, tone: "failure" },
    ]));
    const purposeTotals = new Map<string, { total: number; failed: number }>();
    for (const otp of otps) {
      const item = purposeTotals.get(otp.purpose) ?? { total: 0, failed: 0 };
      item.total++;
      if (otp.status === "failed") item.failed++;
      purposeTotals.set(otp.purpose, item);
    }
    sections.push(horizontalBars("OTP volume by purpose", [...purposeTotals].map(([label, item]) => ({
      label, value: item.total, detail: `${item.failed} failed / ${item.total}`,
    })).sort((a, b) => b.value - a.value)));
  }
  if (jobs) {
    const modules = new Map<string, { succeeded: number; failed: number; review: number }>();
    for (const job of jobs) {
      const outcomes = modules.get(job.module) ?? { succeeded: 0, failed: 0, review: 0 };
      outcomes[job.status === "manual_review" ? "review" : job.status]++;
      modules.set(job.module, outcomes);
    }
    sections.push(stackedBars("OCR outcomes by module", [...modules].map(([label, outcomes]) => ({
      label, succeeded: outcomes.succeeded, failed: outcomes.failed, review: outcomes.review,
    }))));
  }
  const tokenSummary = data.report.tokens;
  if (tokenSummary) {
    sections.push(stackedBars("Token outcomes by provider", Object.entries(tokenSummary.byProvider).map(([label, outcomes]) => ({
      label, succeeded: outcomes.tokens - outcomes.failed, failed: outcomes.failed,
    }))));
  }
  if (payments) {
    const networkTotals = new Map<string, { total: number; failed: number }>();
    for (const payment of payments) {
      const item = networkTotals.get(payment.provider) ?? { total: 0, failed: 0 };
      item.total++;
      if (payment.status === "failed") item.failed++;
      networkTotals.set(payment.provider, item);
    }
    sections.push(horizontalBars("Payment volume by network", [...networkTotals].map(([label, item]) => ({
      label, value: item.total, detail: `${item.failed} failed / ${item.total}`,
    })).sort((a, b) => b.value - a.value)));
  }
  if (data.latest?.uptime.length) sections.push(latencyChart("Monitored site response time", data.latest.uptime));
  return sections.length
    ? `<h2 class="section-title">2. Daily patterns</h2><div class="chart-grid">${sections.join("")}</div>`
    : "";
}

function paymentsCard(data: Loaded<Payment>): string {
  const off = unavailable(data, "payments", "PAYMENTS_PATH");
  if (off) return card("payments", "Failed payments", off);
  const all = data as Payment[];
  const failed = all.filter((p) => p.status === "failed").sort((a, b) => b.at - a.at);
  return card("payments", `Failed payments ${count(failed.length)}`, `<div class="grid">
${stat(String(all.length), "Payments")}${stat(String(failed.length), `Failed (${pct(failed.length, all.length)})`, failed.length > 0)}${stat(kwacha(failed.reduce((s, p) => s + (p.amount ?? 0), 0)), "Value of failed payments")}
</div>
<p class="muted">By network: ${breakdown(all, (p) => p.provider).map(([k, s]) => `${esc(k)} ${s.failed}/${s.total} failed`).join(" · ") || "none"}</p>
${table(["Time", "Reference", "Network", "Type", "Amount", "Reason"],
  failed.map((p) => [time(p.at), p.reference, p.provider, p.type ?? "—", kwacha(p.amount), p.reason ?? "—"]), "No failed payments on this day")}`);
}

function otpsCard(data: Loaded<Otp>): string {
  const off = unavailable(data, "OTPs", "OTPS_PATH");
  if (off) return card("otps", "Failed OTPs", off);
  const all = data as Otp[];
  const failed = all.filter((o) => o.status === "failed").sort((a, b) => b.at - a.at);
  return card("otps", `Failed OTPs ${count(failed.length)}`, `<div class="grid">
${stat(String(all.length), "OTPs generated")}${stat(String(failed.length), `Failed (${pct(failed.length, all.length)})`, failed.length > 0)}${stat(String(all.length - failed.length), "Sent")}
</div>
<p class="muted">By purpose: ${breakdown(all, (o) => o.purpose).map(([k, s]) => `${esc(k)} ${s.failed}/${s.total} failed`).join(" · ") || "none"}</p>
${table(["Time", "For", "Purpose", "Reason"], failed.map((o) => [time(o.at), o.reference, o.purpose, o.reason ?? "—"]), "No failed OTPs on this day")}`);
}

function ocrCard(data: Job[] | { error: string }): string {
  if (!Array.isArray(data)) return card("ocr", "OCR scans", `<p class="critical">Couldn't load OCR jobs: ${esc(data.error)}</p>`);
  const failed = data.filter((j) => j.status === "failed");
  const review = data.filter((j) => j.status === "manual_review");
  const problems = [...failed, ...review].sort((a, b) => b.startedAt - a.startedAt);
  const modules = new Map<string, { jobs: number; failed: number; review: number }>();
  for (const j of data) {
    const m = modules.get(j.module) ?? { jobs: 0, failed: 0, review: 0 };
    m.jobs++;
    if (j.status === "failed") m.failed++;
    if (j.status === "manual_review") m.review++;
    modules.set(j.module, m);
  }
  return card("ocr", `OCR scans ${count(failed.length)}`, `<div class="grid">
${stat(String(data.length), "OCR jobs")}${stat(String(failed.length), `Failed (${pct(failed.length, data.length)})`, failed.length > 0)}${stat(String(review.length), `Manual review (${pct(review.length, data.length)})`)}
</div>
<p class="muted">By module: ${[...modules].map(([k, m]) => `${esc(k)} ${m.failed} failed, ${m.review} review of ${m.jobs}`).join(" · ") || "none"}</p>
${table(["Time", "Job", "Module", "Outcome", "Error"],
  problems.map((j) => [time(j.startedAt), j.reference, j.module, j.status === "failed" ? "Failed" : "Manual review", j.errorCategory ?? "—"]),
  "No failed or manual-review scans on this day")}`);
}

/** Token, queue and reversal sections, shared with the emails. */
function sectionCard(id: string, s: Section): string {
  const body = `<div class="wrap"><table>${s.facts.map(([k, v]) => `<tr><td class="muted">${esc(k)}</td><td><strong>${esc(v)}</strong></td></tr>`).join("")}</table></div>
${s.tables.map((t) => `<h3>${esc(t.caption)}</h3>${table(t.columns, t.rows, "None")}${t.more > 0 ? `<p class="muted">…and ${t.more} more</p>` : ""}`).join("")}`;
  return card(id, esc(s.title), body);
}

function websitesCard(uptime: UptimeResult[]): string {
  const rows = uptime.map((u) => `<tr><td>${esc(u.url)}</td><td>${u.latencyMs === null ? "—" : `${(u.latencyMs / 1000).toFixed(1)}s`}</td>
<td class="${u.ok ? "ok" : "critical"}">${esc(u.ok ? `Up (${u.status})` : `DOWN (${u.status ?? u.error ?? "no response"})`)}</td></tr>`);
  return card("websites", "Websites", `<div class="wrap"><table><thead><tr><th>Address</th><th>Response time</th><th>Result</th></tr></thead><tbody>
${rows.join("") || `<tr><td colspan="3">No websites checked yet</td></tr>`}</tbody></table></div>`);
}

function latestCard(latest: NonNullable<DashboardData["latest"]>): string {
  const label = { ok: "All clear", warn: "Warning", critical: "Critical" }[latest.level];
  return `<section class="card attention ${latest.level}"><h2>Right now</h2>
<p><span class="status ${latest.level}">${label}</span> <span class="muted">· last check ${esc(time(Date.parse(latest.checkedAt)))}</span></p>
${latest.findings.length ? `<ul>${latest.findings.map((f) => `<li class="${f.level}">${esc(f.message)}</li>`).join("")}</ul>` : ""}
</section>`;
}

/** Everything the bot watches, for one Zambian day, on one page. */
export function renderDashboard(d: DashboardData): string {
  const prev = shift(d.day, -1);
  const next = shift(d.day, 1);
  const isToday = d.day === d.today;
  const r = d.report;
  const sections = financeSections(r, isToday ? "today so far" : "the day", d.readAt);
  const pick = (prefix: string) => sections.find((s) => s.title.startsWith(prefix));
  const list = <T,>(x: Loaded<T> | Job[] | { error: string }) => (Array.isArray(x) ? (x as T[]) : null);

  // Overview tiles: [anchor, label, number or null when not available, shown]
  const pays = list<Payment>(d.payments);
  const otps = list<Otp>(d.otps);
  const jobs = list<Job>(d.jobs);
  const tiles: [string, string, number | null, boolean][] = [
    ["payments", "Failed payments", pays && pays.filter((p) => p.status === "failed").length, true],
    ["otps", "Failed OTPs", otps && otps.filter((o) => o.status === "failed").length, true],
    ["tokens", "Token problems", r.tokens && r.tokens.failed + (r.tokens.missing?.length ?? 0), r.tokens !== null],
    ["ocr", "Failed OCR scans", jobs && jobs.filter((j) => j.status === "failed").length, true],
    ["unallocated", "Unallocated, overdue", r.unallocated && r.unallocated.overdue.length, isToday && r.unallocated !== null],
    ["refunds", "Refunds stuck", r.refunds && r.refunds.stuck.length, isToday && r.refunds !== null],
    ["reversals", "Reversals", r.reversals && r.reversals.count, r.reversals !== null],
    ["websites", "Websites down", d.latest && d.latest.uptime.filter((u) => !u.ok).length, isToday && d.latest !== null],
  ];
  const tokens = pick("PAYGO tokens");
  const unalloc = pick("Unallocated");
  const refunds = pick("Refunds");
  const reversals = pick("Reversals");

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>D2C Telcare — DIRA health dashboard</title>
<style>
:root{--bg:#f7f9fc;--card:#fff;--text:#000;--muted:#4a515c;--line:#d9e0e9;--ok:#0064ff;--warn:#00a3ff;--crit:#003c99;--chip:#ebf3ff;--accent:#0064ff;--sky:#00a3ff}
@media (prefers-color-scheme:dark){:root{--bg:#10233b;--card:#18324f;--text:#fff;--muted:#ccedff;--line:#35506e;--ok:#00a3ff;--warn:#ccedff;--crit:#d6e6ff;--chip:#0758d8}}
*{box-sizing:border-box;min-width:0}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 "Geist",ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
body:before{content:"";display:block;height:4px;background:linear-gradient(90deg,#0064ff 0%,#00a3ff 100%)}
main{max-width:1200px;margin:0 auto;padding:28px 20px 48px}h1{font-size:24px;line-height:1.2;margin:0;letter-spacing:-.025em}h2{font-size:15px;margin:0 0 12px;display:flex;align-items:center;gap:8px}h3{font-size:13px;margin:16px 0 4px}
html{scroll-behavior:smooth;scroll-padding-top:12px}@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}}
.muted{color:var(--muted)}.banner{background:var(--chip);border-left:3px solid var(--warn);padding:10px 14px;border-radius:6px;margin:16px 0}
.brand-lockup{display:flex;align-items:center;gap:14px}.brand-logo{width:150px;height:auto;max-height:42px;object-fit:contain;object-position:left center}.topbar{display:flex;justify-content:space-between;align-items:flex-start;gap:16px}.eyebrow{display:block;color:#0064ff;font-size:10px;font-weight:700;letter-spacing:.11em;margin-bottom:5px}.source-badge{white-space:nowrap;border:1px solid var(--line);border-radius:99px;background:var(--chip);padding:6px 10px;color:#0050cc;font-size:11px}.source-badge:before{content:"";display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--ok);margin-right:7px}.source-badge.sample:before{background:var(--warn)}
.card{background:var(--card);border:1px solid var(--line);border-radius:20px;padding:16px;margin-bottom:14px;box-shadow:0 8px 24px #003c9908}
.section-title{font-size:15px;margin:22px 0 10px;letter-spacing:-.01em}.section-title:first-of-type{margin-top:22px}
.ok{color:var(--ok)}.warn{color:var(--warn)}.critical{color:var(--crit)}.status{font-weight:700}
.count{font-size:13px;padding:1px 9px;border-radius:999px;background:var(--chip)}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-bottom:8px}.stat .v{font-size:24px;font-weight:700}.stat .l{color:var(--muted);font-size:13px}
.tiles{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin:0 0 16px}
.chart-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin:0 0 20px}
.chart-card{background:var(--card);border:1px solid var(--line);border-radius:20px;padding:15px;min-width:0}
.chart-card h3{font-size:13px;margin:0 0 12px}.donut-layout{display:flex;align-items:center;gap:16px;min-height:120px}
.health-context{display:flex;align-items:center;gap:6px;margin:-4px 0 8px;font-size:12px}
.donut{width:112px;height:112px;flex:none}.donut-track,.chart-segment{fill:none;stroke-width:13}
.donut-track{stroke:var(--line)}.chart-segment{transform:rotate(-90deg);transform-origin:50% 50%}
.success{stroke:var(--ok);background:var(--ok)}.failure{stroke:var(--crit);background:var(--crit)}.review{stroke:var(--warn);background:var(--warn)}
.donut-total{fill:var(--text);font-size:21px;font-weight:700;text-anchor:middle}.donut-caption{fill:var(--muted);font-size:10px;text-anchor:middle}
.chart-legend{list-style:none;padding:0;margin:0;flex:1}.chart-legend li{display:flex;align-items:center;gap:8px;padding:5px 0;font-size:12px;color:var(--muted)}
.chart-legend strong{margin-left:auto;color:var(--text);font-variant-numeric:tabular-nums}.legend-dot{width:9px;height:9px;border-radius:50%;flex:none;background:var(--line)}
.legend-dot.success,.bar-legend .success{background:var(--ok)}.legend-dot.failure,.bar-legend .failure{background:var(--crit)}.legend-dot.review,.bar-legend .review{background:var(--warn)}
.bar-row{display:grid;grid-template-columns:minmax(90px,130px) minmax(60px,1fr);align-items:center;gap:6px 12px;margin:11px 0}
.bar-label{font-size:12px;overflow-wrap:anywhere}.bar-track{height:12px;display:flex;background:var(--chip);border-radius:99px;overflow:hidden}
.bar-segment{height:100%;flex:none}.bar-values{grid-column:2;color:var(--muted);font-size:11px;font-variant-numeric:tabular-nums}
.bar-legend{display:flex;gap:12px;flex-wrap:wrap;margin-top:14px;color:var(--muted);font-size:11px}.bar-legend span{display:flex;align-items:center;gap:5px}
.bar-legend i{width:8px;height:8px;border-radius:50%}.chart-empty{margin:12px 0}
.horizontal-row{margin:10px 0}.horizontal-label{display:flex;justify-content:space-between;gap:12px;font-size:12px;margin-bottom:5px}.horizontal-label strong{color:var(--muted);font-weight:600}
.horizontal-track{height:10px;border-radius:99px;background:var(--chip);overflow:hidden}.horizontal-track span{display:block;height:100%;border-radius:99px;background:linear-gradient(90deg,#0064ff,#00a3ff)}
.line-chart{width:100%;height:auto;display:block}.line-grid{stroke:var(--line);stroke-width:1}.line-series{fill:none;stroke:#0064ff;stroke-width:3;stroke-linecap:round;stroke-linejoin:round}.line-point{fill:#fff;stroke:#00a3ff;stroke-width:3}.line-label{fill:var(--muted);font-size:8px}
.tile{display:block;background:var(--card);border:1px solid var(--line);border-top:2px solid var(--ok);border-radius:7px;padding:11px 13px;color:inherit;text-decoration:none;transition:border-color .15s,box-shadow .15s}
.tile:hover{border-color:var(--accent);box-shadow:0 2px 8px #172b3b12}.tile.bad{border-top-color:var(--crit)}.tile.na{border-top-color:#aab2bd}.tile .v{font-size:23px;line-height:1.2;font-weight:700;letter-spacing:-.02em}.tile .l{font-size:12px;color:var(--muted);margin-top:4px}
.tile:focus-visible,.btn:focus-visible,input:focus-visible{outline:2px solid var(--text);outline-offset:2px}
table{width:100%;border-collapse:collapse;font-size:12px}th,td{text-align:left;padding:8px 7px;border-bottom:1px solid var(--line)}th{color:var(--muted);font-weight:600;white-space:nowrap}td{white-space:nowrap}td:last-child{white-space:normal}
.wrap{overflow-x:auto}ul{margin:0;padding-left:20px}code{background:var(--chip);padding:1px 5px;border-radius:4px}
.toolbar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:18px 0}
.btn,input{font:inherit;min-height:36px;padding:6px 10px;border:1px solid var(--line);border-radius:6px;background:var(--card);color:var(--text);text-decoration:none;font-size:12px}
.btn:hover{border-color:var(--accent);color:var(--accent)}.btn[aria-disabled=true]{opacity:.4;pointer-events:none}input[type=search]{flex:1;min-width:200px;font-size:14px}
.data-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;align-items:start}.data-grid>.card{margin:0}.attention{border-left:3px solid var(--accent)}.attention.warn{border-left-color:var(--warn)}.attention.critical{border-left-color:var(--crit)}.attention.ok{border-left-color:var(--ok)}.attention p{margin:0 0 8px}
@media(max-width:760px){main{padding:20px 14px 36px}.tiles{grid-template-columns:repeat(2,minmax(0,1fr))}.data-grid,.chart-grid{grid-template-columns:1fr}}
@media(max-width:420px){.topbar{align-items:center}.source-badge{font-size:10px;padding:5px 7px}.toolbar{margin:14px 0}.toolbar input[type=search]{flex-basis:100%}.tile{padding:9px 10px}.tile .v{font-size:21px}}
</style></head><body><main>
<header class="topbar"><div class="brand-lockup"><img class="brand-logo" src="/assets/d2c-telcare-logo.png" alt="D2C Telcare"><div><span class="eyebrow">DIRA CRM MONITORING</span><h1>DIRA Health Dashboard</h1>
<p class="muted" style="margin:5px 0 0;font-size:13px">${esc(dateLabel(d.day))} (Zambia time) · ${isToday ? `so far, updated ${esc(time(d.readAt))}` : "whole day"}</p></div></div>
<span class="source-badge ${d.source === "sample" ? "sample" : ""}">${d.source === "sample" ? "Sample data" : "Live data"}</span></header>
<form method="get" action="/dashboard"><nav class="toolbar">
<a class="btn" href="/dashboard?day=${prev}">‹ ${esc(prev)}</a>
<input type="date" name="day" value="${d.day}" max="${d.today}" onchange="this.form.submit()" aria-label="Pick a day">
<a class="btn" href="/dashboard?day=${next}" aria-disabled="${next > d.today}">${esc(next)} ›</a>
<a class="btn" href="/dashboard">Today</a>
<input type="search" id="q" placeholder="Search reference, network, reason…" aria-label="Search the tables">
</nav></form>
${d.source === "sample" ? `<div class="banner"><strong>Sample data.</strong> The payments, OTPs, tokens, OCR scans, refunds and reversals are made up, because DIRA doesn't have endpoints for them yet. Website checks are real.</div>` : ""}
<h2 class="section-title">1. Daily overview</h2>
<div class="tiles">${tiles.filter((t) => t[3]).map(([id, label, n]) =>
    `<a class="tile ${n === null ? "na" : n > 0 ? "bad" : ""}" href="#${id}"><div class="v${n ? " critical" : ""}">${n === null ? "—" : n}</div><div class="l">${esc(label)}</div></a>`).join("")}</div>
${charts(d)}
${isToday && d.latest ? latestCard(d.latest) : ""}
<h2 class="section-title">3. Payments &amp; processing</h2>
<div class="data-grid">
${paymentsCard(d.payments)}
${otpsCard(d.otps)}
${tokens ? sectionCard("tokens", tokens) : card("tokens", "PAYGO tokens", unavailable(null, "PAYGO tokens", "TOKENS_PATH")!)}
${ocrCard(d.jobs)}
</div>
<h2 class="section-title">4. Queues &amp; availability</h2>
<div class="data-grid">
${isToday
    ? `${unalloc ? sectionCard("unallocated", unalloc) : ""}${refunds ? sectionCard("refunds", refunds) : ""}`
    : `<p class="muted">Unallocated payments and refunds are queues, so they're shown for today only.</p>`}
${reversals ? sectionCard("reversals", reversals) : ""}
${isToday && d.latest ? websitesCard(d.latest.uptime) : ""}
</div>
<p class="muted" style="font-size:13px">Pick any day to see what failed then. Customer names, phone numbers, OTP codes and token codes are never shown.</p>
</main>
<script>
{
  // Filters every table by the search text.
  const q = document.getElementById("q");
  q.addEventListener("input", () => {
    const text = q.value.trim().toLowerCase();
    for (const row of document.querySelectorAll("table.filterable tbody tr:not(.empty)")) {
      row.hidden = text !== "" && !row.textContent.toLowerCase().includes(text);
    }
  });
}
</script></body></html>`;
}
