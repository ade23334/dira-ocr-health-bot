import { PAYMENT_QUIET_MS, paymentDayWindow, paymentGaps, paymentMonitoringHours } from "./payment-schedule.ts";
import { kwacha } from "./finance.ts";
import { financeSections, type Section } from "./sections.ts";
import type { Finding, Job, Level, Otp, Payment, Report, UptimeResult } from "./types.ts";

/** A data set for the day: the records, an error message if loading failed, or null when not connected. */
type Loaded<T> = T[] | { error: string } | null;

export const dashboardPages = ["overview", "payments", "otps", "tokens", "ocr", "queues", "websites"] as const;
export type DashboardPage = typeof dashboardPages[number];

export function isDashboardPage(value: string | null): value is DashboardPage {
  return value !== null && dashboardPages.some((page) => page === value);
}

export interface DashboardData {
  /** YYYY-MM-DD, Zambia time. */
  day: string;
  today: string;
  source: "live" | "sample";
  page?: DashboardPage;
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

function otpPurposeLabel(purpose: string): string {
  return purpose.trim().toLowerCase().split(/[_\s-]+/).filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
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

/** Hourly counts of the settled payment records returned for the selected Zambia day. */
function paymentMonitoringCard(): string {
  return `<section class="card" id="payment-monitoring"><h2>Payment monitoring schedule</h2>
<p class="muted">Zambia time · checks every 5 minutes · alert after 15 minutes without payments</p>
<div class="wrap"><table><thead><tr><th>Day</th><th>Collection hours</th></tr></thead><tbody>
${paymentMonitoringHours.map(([day, hours]) => `<tr><td>${esc(day)}</td><td>${esc(hours)}</td></tr>`).join("")}
</tbody></table></div></section>`;
}
function paymentGapTimeline(payments: Payment[], day: string, readAt: number): string {
  const window = paymentDayWindow(day);
  const end = Math.min(window.to, readAt);
  if (end <= window.from) return `<p class="muted">Payment monitoring has not started for this day.</p>`;
  const gaps = paymentGaps(payments, window.from, end);
  const x = (at: number) => 30 + (at - window.from) / (window.to - window.from) * 720;
  const clock = (at: number) => new Date(at).toLocaleTimeString("en-GB", {
    timeZone: "Africa/Lusaka", hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  const duration = (ms: number) => {
    const seconds = Math.floor(ms / 1000);
    return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
  };
  const ticks: string[] = [];
  for (let at = window.from; at <= window.to; at += 3_600_000) {
    ticks.push(`<text class="line-label" x="${x(at).toFixed(2)}" y="75" text-anchor="middle">${clock(at).slice(0, 5)}</text>`);
  }
  const gapsSvg = gaps.map(g => `<g><title>Gap ${clock(g.from)}–${clock(g.to)} · ${duration(g.to - g.from)}</title>
<rect class="gap-band" x="${x(g.from).toFixed(2)}" y="18" width="${(x(g.to) - x(g.from)).toFixed(2)}" height="34" rx="2"/>
<line class="gap-threshold" x1="${x(g.from + PAYMENT_QUIET_MS).toFixed(2)}" x2="${x(g.from + PAYMENT_QUIET_MS).toFixed(2)}" y1="17" y2="53"/></g>`).join("");
  // Group overlapping marks to keep the SVG small on busy days.
  const marks = new Map<number, number>();
  for (const p of payments) {
    if (p.at < window.from || p.at >= end) continue;
    const position = Math.round(x(p.at));
    marks.set(position, (marks.get(position) ?? 0) + 1);
  }
  const dots = [...marks].map(([position, count]) => `<line class="payment-mark" x1="${position}" x2="${position}" y1="27" y2="43"><title>${count} payment record(s)</title></line>`).join("");
  const rows = [...gaps].reverse().map(g => `<tr><td>${g.lastPaymentAt === null ? "None since opening" : clock(g.lastPaymentAt)}</td>
<td>${clock(g.to)}</td><td>${duration(g.to - g.from)}</td><td>${g.resumedAt !== null ? "Resumed" : end < window.to ? "Still quiet" : "No later payment in window"}</td></tr>`).join("");
  return `<div class="gap-timeline"><h4>Payment activity timeline</h4>
<p class="muted">Zambia time · red bands show gaps of 15 minutes or longer</p>
<svg class="line-chart gap-chart" viewBox="0 0 780 84" role="img" aria-label="Payment activity timeline with ${gaps.length} gaps of 15 minutes or longer">
<rect class="timeline-track" x="30" y="18" width="720" height="34" rx="3"/>
<rect class="timeline-observed" x="30" y="18" width="${(x(end) - 30).toFixed(2)}" height="34" rx="3"/>
${gapsSvg}${dots}${ticks.join("")}</svg>
<div class="bar-legend"><span><i class="timeline-key-payment"></i>Payment record</span><span><i class="failure"></i>15+ minute gap</span><span><i class="timeline-key-future"></i>Unobserved time</span></div>
${gaps.length ? `<details open><summary>Payment gaps (${gaps.length})</summary><div class="wrap"><table><thead><tr><th>Last payment</th><th>Gap ended / observed to</th><th>Gap length</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table></div></details>` : `<p class="muted">No gaps of 15 minutes or longer in the observed window.</p>`}
</div>`;
}

function paymentIngestionChart(payments: Payment[], day: string, today: string, readAt: number): string {
  const start = Date.parse(day + "T00:00:00+02:00");
  const hourMs = 3_600_000;
  const hours = day === today ? Math.min(24, Math.max(1, Math.floor((readAt - start) / hourMs) + 1)) : 24;
  const buckets = Array.from({ length: hours }, () => ({ succeeded: 0, failed: 0 }));
  for (const payment of payments) {
    const bucket = buckets[Math.floor((payment.at - start) / hourMs)];
    if (bucket) bucket[payment.status]++;
  }
  const total = buckets.reduce((sum, b) => sum + b.succeeded + b.failed, 0);
  const max = Math.max(1, ...buckets.map((b) => b.succeeded + b.failed));
  const baseline = 154;
  const step = 724 / hours;
  const barWidth = Math.min(24, step * 0.68);
  const grid = [0, 0.5, 1].map((fraction) => {
    const y = baseline - fraction * 120;
    return `<line class="line-grid" x1="36" x2="760" y1="${y}" y2="${y}"/><text class="line-label" x="28" y="${y + 4}" text-anchor="end">${Math.round(max * fraction)}</text>`;
  }).join("");
  const bars = buckets.map((b, hour) => {
    const x = 36 + step * (hour + 0.5) - barWidth / 2;
    const successHeight = b.succeeded / max * 120;
    const failedHeight = b.failed / max * 120;
    const label = String(hour).padStart(2, "0") + ":00";
    return `<g><title>${label} · ${b.succeeded + b.failed} payments (${b.succeeded} succeeded, ${b.failed} failed)</title>
<rect class="ingestion-success" x="${x.toFixed(2)}" y="${(baseline - successHeight).toFixed(2)}" width="${barWidth.toFixed(2)}" height="${successHeight.toFixed(2)}"/>
<rect class="ingestion-failed" x="${x.toFixed(2)}" y="${(baseline - successHeight - failedHeight).toFixed(2)}" width="${barWidth.toFixed(2)}" height="${failedHeight.toFixed(2)}"/></g>
${hour % 3 === 0 || hours === 1 ? `<text class="line-label" x="${(x + barWidth / 2).toFixed(2)}" y="174" text-anchor="middle">${label}</text>` : ""}`;
  }).join("");
  return `<article class="chart-card ingestion-chart"><h3>Incoming payments ingested</h3>
<p class="muted">${total} payment records · hourly counts · Zambia time</p>
${paymentGapTimeline(payments, day, readAt)}
${total ? `<svg class="line-chart" viewBox="0 0 780 184" role="img" aria-label="Incoming payments ingested by hour, ${total} records">${grid}${bars}</svg>` : `<p class="muted chart-empty">No payment records for this day</p>`}
<div class="bar-legend"><span><i class="success"></i>Successful</span><span><i class="failure"></i>Failed</span></div></article>`;
}

function charts(data: DashboardData, page: DashboardPage): string {
  const payments = Array.isArray(data.payments) ? data.payments : null;
  const otps = Array.isArray(data.otps) ? data.otps : null;
  const jobs = Array.isArray(data.jobs) ? data.jobs : null;
  const sections: string[] = [];
  if ((page === "overview" || page === "websites") && data.latest) {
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
  if ((page === "overview" || page === "payments") && payments) {
    sections.push(paymentIngestionChart(payments, data.day, data.today, data.readAt));
  }
  if (page === "payments" && payments) {
    const failed = payments.filter((payment) => payment.status === "failed").length;
    sections.push(donutChart("Payment outcomes", [
      { label: "Succeeded", value: payments.length - failed, tone: "success" },
      { label: "Failed", value: failed, tone: "failure" },
    ]));
  }
  if (page === "otps" && otps) {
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
      label: otpPurposeLabel(label), value: item.total, detail: `${item.total} generated · ${item.failed} failed`,
    })).sort((a, b) => b.value - a.value)));
  }
  if (page === "ocr" && jobs) {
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
  if (page === "tokens" && tokenSummary) {
    sections.push(stackedBars("Token outcomes by provider", Object.entries(tokenSummary.byProvider).map(([label, outcomes]) => ({
      label, succeeded: outcomes.tokens - outcomes.failed, failed: outcomes.failed,
    }))));
  }
  if (page === "payments" && payments) {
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
  if (page === "websites" && data.latest?.uptime.length) sections.push(latencyChart("Monitored site response time", data.latest.uptime));
  return sections.length
    ? `<div class="chart-grid${sections.length === 1 ? " single" : ""}">${sections.join("")}</div>`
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
  const purposes = breakdown(all, (o) => o.purpose).map(([purpose, totals]) => {
    const delivered = totals.total - totals.failed;
    const label = otpPurposeLabel(purpose);
    return `<article class="purpose-item">
<div class="purpose-heading"><span class="purpose-name">${esc(label)}</span><strong>${totals.total}</strong></div>
<div class="purpose-track" role="progressbar" aria-label="${esc(`${label}: ${delivered} of ${totals.total} delivered`)}" aria-valuenow="${delivered}" aria-valuemin="0" aria-valuemax="${totals.total}"><span style="width:${totals.total ? (delivered / totals.total * 100).toFixed(2) : "0"}%"></span></div>
<div class="purpose-meta"><span>${delivered} delivered</span><span class="${totals.failed ? "critical" : "ok"}">${totals.failed} failed</span><span>${pct(delivered, totals.total)} delivery</span></div>
</article>`;
  }).join("");
  return card("otps", `Failed OTPs ${count(failed.length)}`, `<div class="grid">
${stat(String(all.length), "OTPs generated")}${stat(String(failed.length), `Failed (${pct(failed.length, all.length)})`, failed.length > 0)}${stat(String(all.length - failed.length), "Sent")}
</div>
<div class="purpose-section"><h3>Delivery by purpose</h3><div class="purpose-grid">${purposes || `<p class="muted">No OTPs for this day</p>`}</div></div>
${table(["Time", "For", "Purpose", "Reason"], failed.map((o) => [time(o.at), o.reference, otpPurposeLabel(o.purpose), o.reason ?? "—"]), "No failed OTPs on this day")}`);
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

/** Dashboard pages keep each monitoring area focused while sharing the same date and navigation. */
export function renderDashboard(d: DashboardData): string {
  const page = d.page ?? "overview";
  const prev = shift(d.day, -1);
  const next = shift(d.day, 1);
  const isToday = d.day === d.today;
  const pageUrl = (target: DashboardPage, targetDay = d.day) =>
    `/dashboard?page=${target}${targetDay === d.today ? "" : `&day=${targetDay}`}`;
  const r = d.report;
  const sections = financeSections(r, isToday ? "today so far" : "the day", d.readAt);
  const pick = (prefix: string) => sections.find((s) => s.title.startsWith(prefix));
  const list = <T,>(x: Loaded<T> | Job[] | { error: string }) => (Array.isArray(x) ? (x as T[]) : null);

  // Overview tiles: [destination, label, number or null when not available, shown]
  const pays = list<Payment>(d.payments);
  const jobs = list<Job>(d.jobs);
  const tilePages = {
    payments: "payments", ocr: "ocr",
    unallocated: "queues", refunds: "queues", reversals: "queues", websites: "websites",
  } as const;
  const tiles: [keyof typeof tilePages, string, number | null, boolean][] = [
    ["payments", "Failed payments", pays && pays.filter((p) => p.status === "failed").length, true],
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
  const pageTitles: Record<DashboardPage, string> = {
    overview: "Daily overview",
    payments: "Payments & processing",
    otps: "OTP delivery",
    tokens: "PAYGO tokens",
    ocr: "OCR scans",
    queues: "Queues & availability",
    websites: "Websites",
  };
  const navItems: { page: DashboardPage; label: string; icon: string }[] = [
    { page: "overview", label: "Overview", icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>' },
    { page: "payments", label: "Payments", icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18M7 15h4"/></svg>' },
    { page: "otps", label: "OTP delivery", icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5h14v11H9l-4 3z"/><path d="M8 9h8M8 12h5"/></svg>' },
    { page: "tokens", label: "PAYGO tokens", icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="8" cy="12" r="4"/><path d="M12 12h9m-3 0v3m-3-3v2"/></svg>' },
    { page: "ocr", label: "OCR scans", icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7V4h3m10 0h3v3M4 17v3h3m10 0h3v-3"/><path d="M7 12h10M9 9h6m-6 6h6"/></svg>' },
    { page: "queues", label: "Queues & availability", icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h10M4 18h13"/><circle cx="19" cy="12" r="2"/><circle cx="19" cy="18" r="2"/></svg>' },
    { page: "websites", label: "Websites", icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0-18"/></svg>' },
  ];
  const navHtml = navItems.map((item) => {
    const active = page === item.page;
    return `<a${active ? ' class="active" aria-current="page"' : ""} href="${pageUrl(item.page)}">${item.icon}${esc(item.label)}</a>`;
  }).join("");
  const overviewTiles = tiles.filter((tile) => tile[3]).map(([id, label, number]) =>
    `<a class="tile ${number === null ? "na" : number > 0 ? "bad" : ""}" href="${pageUrl(tilePages[id])}"><div class="v${number ? " critical" : ""}">${number === null ? "—" : number}</div><div class="l">${esc(label)}</div></a>`).join("");
  const pageCharts = charts(d, page);
  const pageContent = (() => {
    switch (page) {
      case "overview":
        return `<h2 class="section-title">${pageTitles[page]}</h2><div class="tiles">${overviewTiles}</div>
${isToday && d.latest ? latestCard(d.latest) : ""}${pageCharts}`;
      case "payments":
        return `<h2 class="section-title">${pageTitles[page]}</h2>${pageCharts}<div class="page-grid">${paymentMonitoringCard()}${paymentsCard(d.payments)}</div>`;
      case "otps":
        return `<h2 class="section-title">${pageTitles[page]}</h2>${pageCharts}<div class="page-grid">${otpsCard(d.otps)}</div>`;
      case "tokens":
        return `<h2 class="section-title">${pageTitles[page]}</h2>${pageCharts}<div class="page-grid">${tokens ? sectionCard("tokens", tokens) : card("tokens", "PAYGO tokens", unavailable(null, "PAYGO tokens", "TOKENS_PATH")!)}</div>`;
      case "ocr":
        return `<h2 class="section-title">${pageTitles[page]}</h2>${pageCharts}<div class="page-grid">${ocrCard(d.jobs)}</div>`;
      case "queues":
        return `<h2 class="section-title">${pageTitles[page]}</h2>${!isToday ? `<p class="muted">Unallocated payments and refunds are queues, so they’re shown for today only.</p>` : ""}
<div class="page-grid">${isToday ? `${unalloc ? sectionCard("unallocated", unalloc) : ""}${refunds ? sectionCard("refunds", refunds) : ""}` : ""}${reversals ? sectionCard("reversals", reversals) : ""}</div>`;
      case "websites":
        return `<h2 class="section-title">${pageTitles[page]}</h2>${pageCharts}<div class="page-grid">${d.latest ? websitesCard(d.latest.uptime) : card("websites", "Websites", `<p class="muted">Website checks are available for today only.</p>`)}</div>`;
    }
  })();
  const showSearch = page !== "overview";

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#0064FF">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700&display=swap" rel="stylesheet">
<title>D2C Telcare — DIRA health dashboard</title>
<style>
:root{--bg:#f7f9fc;--card:#fff;--text:#111827;--muted:#586579;--line:#d9e0e9;--ok:#0064ff;--warn:#00a3ff;--crit:#c62828;--chip:#ebf3ff;--accent:#0064ff;--sky:#00a3ff;--ink:#003c99;--radius-l:32px;--radius-m:20px;--radius-s:12px}
@media (prefers-color-scheme:dark){:root{--bg:#10233b;--card:#18324f;--text:#fff;--muted:#ccedff;--line:#35506e;--ok:#00a3ff;--warn:#9bd8ff;--crit:#ff9292;--chip:#0758d8}}
*{box-sizing:border-box;min-width:0}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 "Geist",ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
body:before{content:"";display:block;height:4px;background:linear-gradient(90deg,#0064ff 0%,#00a3ff 100%)}
main{max-width:none;margin:0;padding:0}h1{font-size:24px;line-height:1.2;margin:0;letter-spacing:-.025em}h2{font-size:15px;margin:0 0 12px;display:flex;align-items:center;gap:8px}h3{font-size:13px;margin:16px 0 4px}
.app-shell{display:grid;grid-template-columns:252px minmax(0,1fr);min-height:calc(100vh - 4px)}
.sidebar{position:sticky;top:0;height:calc(100vh - 4px);display:flex;flex-direction:column;gap:30px;padding:28px 18px 20px;background:var(--card);border-right:1px solid var(--line);z-index:5}
.sidebar-brand{display:flex;align-items:center;min-height:46px;padding:0 10px}.sidebar-brand img{width:172px;max-height:46px;object-fit:contain;object-position:left center}
.sidebar-label{padding:0 12px;color:var(--muted);font-size:10px;font-weight:700;letter-spacing:.13em;text-transform:uppercase}
.sidebar-nav{display:grid;gap:5px}.sidebar-nav a{display:flex;align-items:center;gap:12px;padding:11px 12px;border-radius:12px;color:var(--muted);text-decoration:none;font-size:13px;font-weight:500;transition:background .18s,color .18s,transform .18s}
.sidebar-nav a svg{width:17px;height:17px;flex:none;stroke:currentColor;stroke-width:1.7;fill:none;stroke-linecap:round;stroke-linejoin:round;opacity:.8}.sidebar-nav a:hover,.sidebar-nav a.active{background:#ebf3ff;color:#0050cc}.sidebar-nav a.active{font-weight:700;box-shadow:inset 3px 0 #0064ff}.sidebar-nav a[href="#websites"]{display:none}.sidebar-footer{margin-top:auto;border-top:1px solid var(--line);padding:16px 10px 0;color:var(--muted);font-size:11px;line-height:1.6}
.sidebar-footer form{margin-top:12px}.sidebar-footer button{padding:7px 10px;border:1px solid var(--line);border-radius:8px;color:var(--muted);background:var(--card);font:inherit;cursor:pointer}.sidebar-footer button:hover{color:#0050cc;border-color:#0050cc}
.workspace{width:100%;max-width:none;padding:30px clamp(22px,3vw,48px) 48px}
.hero{position:relative;isolation:isolate;display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:end;gap:28px;overflow:hidden;min-height:246px;padding:34px clamp(26px,4vw,54px);margin-bottom:28px;border:1px solid rgba(255,255,255,.3);border-radius:var(--radius-l);color:#fff;background:radial-gradient(62% 110% at 92% 105%,rgba(0,163,255,.72),transparent 72%),linear-gradient(118deg,#0064ff 0%,#0050cc 72%,#003c99 100%);box-shadow:0 28px 70px -38px rgba(0,80,204,.7)}
.hero:before{content:"";position:absolute;z-index:-1;inset:0;opacity:.17;background-image:linear-gradient(rgba(255,255,255,.22) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,.22) 1px,transparent 1px);background-size:46px 46px;mask-image:linear-gradient(100deg,transparent 5%,#000 92%)}
.hero:after{content:"";position:absolute;z-index:-1;width:310px;height:310px;right:9%;top:-190px;border:1px solid rgba(255,255,255,.22);border-radius:50%;box-shadow:0 0 0 22px rgba(255,255,255,.035),0 0 0 52px rgba(255,255,255,.03)}
.hero-copy,.hero-meta{position:relative;z-index:1}.hero-eyebrow{display:flex;align-items:center;gap:9px;color:#ccedff;font-size:10px;font-weight:700;letter-spacing:.17em;text-transform:uppercase}.hero-eyebrow:before{content:"";width:7px;height:7px;border-radius:50%;background:#fff;box-shadow:0 0 0 4px rgba(255,255,255,.18)}
.hero h1{margin-top:16px;color:#fff;font-size:clamp(2.6rem,5vw,4.4rem);line-height:.98;letter-spacing:-.065em;font-weight:600}.hero h1 span{color:#9bd8ff}.hero-copy p{max-width:52ch;margin-top:14px;color:rgba(255,255,255,.79);font-size:14px}
.hero-meta{display:grid;justify-items:end;gap:12px;text-align:right}.hero-date{color:#fff;font-size:13px;font-weight:600}.hero-updated{color:#ccedff;font-size:11px}
.source-badge{display:inline-flex;align-items:center;gap:8px;white-space:nowrap;padding:8px 13px;border:1px solid rgba(255,255,255,.28);border-radius:99px;background:rgba(255,255,255,.13);color:#fff;font-size:11px;font-weight:600;backdrop-filter:blur(8px)}.source-badge:before{content:"";display:inline-block;width:7px;height:7px;border-radius:50%;background:#9bd8ff;box-shadow:0 0 0 3px rgba(255,255,255,.12)}.source-badge.sample:before{background:#00a3ff}
.banner{background:#ebf3ff;border-left:4px solid #00a3ff;padding:14px 18px;border-radius:12px;margin:0 0 22px;color:#263247}
html{scroll-behavior:smooth;scroll-padding-top:12px}@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}}
.muted{color:var(--muted)}.banner{background:var(--chip);border-left:3px solid var(--warn);padding:10px 14px;border-radius:6px;margin:16px 0}
.eyebrow{display:block;color:#0064ff;font-size:10px;font-weight:700;letter-spacing:.11em;margin-bottom:5px}
.card{background:var(--card);border:1px solid var(--line);border-radius:var(--radius-m);padding:22px;margin-bottom:16px;box-shadow:0 14px 36px -30px rgba(13,34,66,.3)}
.section-title{font-size:clamp(1.35rem,2vw,1.8rem);margin:34px 0 15px;letter-spacing:-.045em;font-weight:600}.section-title:first-of-type{margin-top:30px}
.ok{color:var(--ok)}.warn{color:var(--warn)}.critical{color:var(--crit)}.status{font-weight:700}
.count{font-size:13px;padding:1px 9px;border-radius:999px;background:var(--chip)}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-bottom:8px}.stat .v{font-size:24px;font-weight:700}.stat .l{color:var(--muted);font-size:13px}
.tiles{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:13px;margin:0 0 25px}
.chart-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin:0 0 20px}
.chart-card{background:var(--card);border:1px solid var(--line);border-radius:var(--radius-m);padding:20px;min-width:0;box-shadow:0 14px 36px -30px rgba(13,34,66,.28)}
.purpose-section{margin:18px 0 22px}.purpose-section h3{margin:0 0 10px;color:var(--muted);font-size:11px;letter-spacing:.08em;text-transform:uppercase}
.purpose-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px}
.purpose-item{padding:12px 13px;border:1px solid var(--line);border-radius:14px;background:var(--bg)}
.purpose-heading{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:13px}.purpose-name{font-weight:650}.purpose-heading strong{display:grid;place-items:center;min-width:26px;height:26px;padding:0 7px;border-radius:99px;background:var(--chip);color:#0050cc;font-size:11px}
.purpose-track{height:6px;margin:11px 0 8px;overflow:hidden;border-radius:99px;background:var(--line)}.purpose-track span{display:block;height:100%;border-radius:inherit;background:linear-gradient(90deg,#0064ff,#00a3ff)}
.purpose-meta{display:flex;flex-wrap:wrap;justify-content:space-between;gap:5px;color:var(--muted);font-size:10px}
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
.gap-timeline{margin:16px 0 22px;padding:14px 0;border-top:1px solid var(--line);border-bottom:1px solid var(--line)}
.gap-timeline h4{margin:0 0 5px}.gap-timeline details{margin-top:14px}.gap-timeline summary{cursor:pointer;font-weight:600;font-size:13px}
.gap-chart{max-height:110px}.timeline-track{fill:#cbd5e1}.timeline-observed{fill:#dceee6}.gap-band{fill:#ef9999}.gap-threshold{stroke:#9e1d1d;stroke-width:1.5;stroke-dasharray:3 2}.payment-mark{stroke:#08744c;stroke-width:2}
.bar-legend .timeline-key-payment{background:#08744c}.bar-legend .timeline-key-future{background:#cbd5e1}
.ingestion-chart{grid-column:1/-1}.ingestion-chart .line-chart{max-height:260px}.ingestion-success{fill:#16865b}.ingestion-failed{fill:var(--crit)}
.line-chart{width:100%;height:auto;display:block}.line-grid{stroke:var(--line);stroke-width:1}.line-series{fill:none;stroke:#0064ff;stroke-width:3;stroke-linecap:round;stroke-linejoin:round}.line-point{fill:#fff;stroke:#00a3ff;stroke-width:3}.line-label{fill:var(--muted);font-size:8px}
.tile{position:relative;display:flex;min-height:110px;flex-direction:column;justify-content:space-between;gap:15px;overflow:hidden;background:var(--card);border:1px solid var(--line);border-radius:var(--radius-m);padding:16px 18px;color:inherit;text-decoration:none;box-shadow:0 14px 36px -32px rgba(13,34,66,.35);transition:transform .18s,border-color .18s,box-shadow .18s}
.tile:before{content:"";position:absolute;inset:0 auto 0 0;width:3px;background:linear-gradient(180deg,#0064ff,#00a3ff);opacity:.85}.tile:hover{transform:translateY(-2px);border-color:#b9d4ff;box-shadow:0 18px 36px -28px rgba(0,80,204,.3)}.tile.bad:before{background:var(--crit)}.tile.na:before{background:#9aa8bb}.tile .v{font-size:clamp(1.8rem,2.4vw,2.4rem);line-height:1;font-weight:600;letter-spacing:-.05em;color:var(--ink)}.tile .v.critical{color:var(--crit)}.tile .l{font-size:10px;color:var(--muted);font-weight:650;letter-spacing:.07em;text-transform:uppercase}
.tile:focus-visible,.btn:focus-visible,input:focus-visible{outline:2px solid var(--text);outline-offset:2px}
table{width:100%;border-collapse:collapse;font-size:12px}th,td{text-align:left;padding:8px 7px;border-bottom:1px solid var(--line)}th{color:var(--muted);font-weight:600;white-space:nowrap}td{white-space:nowrap}td:last-child{white-space:normal}
.wrap{overflow-x:auto}ul{margin:0;padding-left:20px}code{background:var(--chip);padding:1px 5px;border-radius:4px}
.toolbar{display:flex;flex-wrap:wrap;gap:9px;align-items:center;margin:0 0 23px;padding:11px;border:1px solid var(--line);border-radius:var(--radius-m);background:#fff;box-shadow:0 12px 30px -28px rgba(13,34,66,.35)}
.btn,input{font:inherit;min-height:40px;padding:8px 13px;border:1px solid var(--line);border-radius:99px;background:var(--card);color:var(--text);text-decoration:none;font-size:12px}
.btn:hover{border-color:var(--accent);color:var(--accent)}.btn[aria-disabled=true]{opacity:.4;pointer-events:none}input[type=search]{flex:1;min-width:200px;font-size:14px}
.data-grid,.page-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;align-items:start}.page-grid>.card{margin:0}.page-grid>.card:only-child,.page-grid>.card:last-child:nth-child(odd){grid-column:1/-1}.chart-grid.single>.chart-card{grid-column:1/-1}.attention{border-left:3px solid var(--accent)}.attention.warn{border-left-color:var(--warn)}.attention.critical{border-left-color:var(--crit)}.attention.ok{border-left-color:var(--ok)}.attention p{margin:0 0 8px}
.attention ul{display:grid;gap:8px;list-style:none;margin:8px 0 0;padding:0}.attention li{padding:9px 12px;border-left:3px solid var(--accent);border-radius:8px;background:var(--chip);color:var(--text);font-size:13px}.attention li.warn{border-color:var(--warn)}.attention li.critical{border-color:var(--crit);background:rgba(198,40,40,.08);color:var(--crit)}.attention li.ok{border-color:var(--ok)}
@media(max-width:900px){.app-shell{grid-template-columns:1fr}.sidebar{position:relative;top:auto;height:auto;gap:12px;padding:12px 18px;border-right:0;border-bottom:1px solid var(--line)}.sidebar-brand{min-height:34px}.sidebar-brand img{width:142px;max-height:36px}.sidebar-label,.sidebar-footer{display:none}.sidebar-nav{display:flex;overflow-x:auto;gap:5px;padding-bottom:2px}.sidebar-nav a{flex:none;padding:8px 10px;font-size:12px}.workspace{padding:22px 20px 36px}}
@media(max-width:900px){.sidebar-footer{display:block;margin:0;padding:8px 0 0;border:0}.sidebar-footer form{display:inline-block;margin:0 0 0 12px}}
@media(max-width:760px){.hero{grid-template-columns:1fr;min-height:0;gap:24px;padding:26px 24px;border-radius:24px}.hero h1{font-size:clamp(2.5rem,11vw,3.8rem)}.hero-meta{justify-items:start;text-align:left;grid-template-columns:auto 1fr;align-items:center;gap:6px 14px}.hero-meta .source-badge{grid-row:span 2}.hero-date,.hero-updated{justify-self:start}.tiles{grid-template-columns:repeat(2,minmax(0,1fr))}.page-grid,.chart-grid{grid-template-columns:1fr}}
@media(max-width:420px){.workspace{padding:16px 12px 28px}.source-badge{font-size:10px;padding:7px 10px}.toolbar{margin:0 0 16px}.toolbar input[type=search]{flex-basis:100%}.tile{min-height:94px;padding:13px 14px}.tile .v{font-size:21px}.purpose-grid{grid-template-columns:1fr}}
@media (prefers-color-scheme:dark){.sidebar-nav a:hover,.sidebar-nav a.active{background:#0758d8;color:#fff}.toolbar{background:var(--card)}.banner{background:#18324f;color:var(--text);border-left-color:#00a3ff}}
</style></head><body><main><div class="app-shell">
<aside class="sidebar" aria-label="Dashboard navigation">
<a class="sidebar-brand" href="${pageUrl("overview")}" aria-label="D2C Telcare dashboard"><img src="/assets/d2c-telcare-logo.png" alt="D2C Telcare"></a>
<span class="sidebar-label">Workspace</span>
<nav class="sidebar-nav">${navHtml}
<a href="#websites"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>Websites</a>
</nav>
<div class="sidebar-footer"><strong>DIRA CRM monitoring</strong><br>Internal operations · D2C Telcare
<form action="/logout" method="post"><button type="submit">Sign out</button></form></div>
</aside><div class="workspace">
<header class="hero"><div class="hero-copy"><span class="hero-eyebrow">D2C TELCARE · OPERATIONS</span><h1>DIRA CRM<br><span>monitoring.</span></h1>
<p>OCR, payments and service health — one clear view for the team looking after DIRA.</p></div>
<div class="hero-meta"><span class="source-badge ${d.source === "sample" ? "sample" : ""}">${d.source === "sample" ? "Sample data" : "Live data"}</span>
<span class="hero-date">${esc(dateLabel(d.day))}</span><span class="hero-updated">${isToday ? `Updated ${esc(time(d.readAt))} · Zambia time` : "whole day · Zambia time"}</span></div></header>
<form method="get" action="/dashboard"><nav class="toolbar">
<input type="hidden" name="page" value="${page}">
<a class="btn" href="${pageUrl(page, prev)}">‹ ${esc(prev)}</a>
<input type="date" name="day" value="${d.day}" max="${d.today}" onchange="this.form.submit()" aria-label="Pick a day">
<a class="btn" href="${pageUrl(page, next)}" aria-disabled="${next > d.today}">${esc(next)} ›</a>
<a class="btn" href="${pageUrl(page, d.today)}">Today</a>
${showSearch ? '<input type="search" id="q" placeholder="Search reference, network, reason…" aria-label="Search the tables">' : ""}
</nav></form>
${d.source === "sample" ? `<div class="banner"><strong>Sample data.</strong> The payments, OTPs, tokens, OCR scans, refunds and reversals are made up, because DIRA doesn't have endpoints for them yet. Website checks are real.</div>` : ""}
${pageContent}
<p class="muted" style="font-size:13px">Pick any day to see what failed then. Customer names, phone numbers, OTP codes and token codes are never shown.</p>
</div></div></main>
<script>
{
  // Filters every table by the search text.
  const q = document.getElementById("q");
  q?.addEventListener("input", () => {
    const text = q.value.trim().toLowerCase();
    for (const row of document.querySelectorAll("table.filterable tbody tr:not(.empty)")) {
      row.hidden = text !== "" && !row.textContent.toLowerCase().includes(text);
    }
  });
}
</script></body></html>`;
}
