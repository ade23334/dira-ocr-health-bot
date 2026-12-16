import { decide, sendAlert, signatureOf, type AlertKind, type AlertState } from "./alert.ts";
import { evaluate } from "./checks.ts";
import { alertEmail, sendEmail, summaryEmail } from "./email.ts";
import { renderPage } from "./page.ts";
import { loadConfig, type Config, type Endpoint, type Env } from "./config.ts";
import { renderDashboard } from "./dashboard.ts";
import {
  checkUptime, loadLiveHealth, loadLiveJobs, loadLiveOtps, loadLivePayments, loadLiveRefunds, loadLiveReversals, loadLiveTokens, loadLiveUnallocated,
  sampleJobs, sampleOtps, samplePayments, sampleRefunds, sampleReversals, sampleTokens, sampleUnallocated,
} from "./source.ts";
import { STATS_TTL_SECONDS, emptyStats, recordCheck, statsKey, zambiaDate, zambiaDayBounds, type DayStats } from "./stats.ts";
import type { Job, Report } from "./types.ts";

/** Sample data in sample mode; DIRA's data in live mode if the endpoint's path is set; otherwise null (check off). */
function load<T>(cfg: Config, ep: Endpoint, sample: () => T[], live: () => Promise<T[]>): Promise<T[] | { error: string } | null> {
  if (cfg.source === "sample") return Promise.resolve(sample());
  if (!ep.path) return Promise.resolve(null);
  return live().catch((e: Error) => ({ error: e.message }));
}

/**
 * Payments, tokens, OTPs, unallocated payments, refunds and reversals. Payments cover
 * [paymentsFrom or from, to]; tokens and OTPs [from, to]; reversals [dayFrom, to]; the queues are as of `to`.
 */
async function loadFinance(cfg: Config, w: { from: number; paymentsFrom?: number; dayFrom: number; to: number }) {
  const { live } = cfg;
  const pFrom = w.paymentsFrom ?? w.from;
  const [payments, tokens, otps, unallocated, refunds, reversals] = await Promise.all([
    load(cfg, live.payments, () => samplePayments(pFrom, w.to), () => loadLivePayments(live, pFrom, w.to)),
    load(cfg, live.tokens, () => sampleTokens(w.from, w.to), () => loadLiveTokens(live, w.from, w.to)),
    load(cfg, live.otps, () => sampleOtps(w.from, w.to), () => loadLiveOtps(live, w.from, w.to)),
    load(cfg, live.unallocated, () => sampleUnallocated(w.to), () => loadLiveUnallocated(live, w.to)),
    load(cfg, live.refunds, () => sampleRefunds(w.to), () => loadLiveRefunds(live, w.to)),
    load(cfg, live.reversals, () => sampleReversals(w.dayFrom, w.to), () => loadLiveReversals(live, w.dayFrom, w.to)),
  ]);
  return { payments, tokens, otps, unallocated, refunds, reversals };
}

const STATE_KEY = "alert-state";
const REPORT_KEY = "last-report";

interface RunResult {
  report: Report;
  notified: AlertKind | null;
  notifyError: string | null;
}

async function runCheck(env: Env, opts: { notify: boolean; persist?: boolean }): Promise<RunResult> {
  const cfg = loadConfig(env);
  const now = Date.now();
  const t = cfg.thresholds;
  const from = now - Math.max(t.windowMinutes, t.idleAlertMinutes) * 60_000;

  const jobsP: Promise<Job[] | { error: string }> =
    cfg.source === "sample"
      ? Promise.resolve(sampleJobs(from, now))
      : loadLiveJobs(cfg.live, from, now).then(
          (r) => r.jobs,
          (e: Error) => ({ error: e.message }),
        );
  const windowStart = now - t.windowMinutes * 60_000;
  const [jobs, finance, health, uptime] = await Promise.all([
    jobsP,
    loadFinance(cfg, {
      from: windowStart,
      paymentsFrom: now - Math.max(t.windowMinutes, t.paymentQuietMinutes) * 60_000,
      dayFrom: zambiaDayBounds(zambiaDate(now)).from,
      to: now,
    }),
    cfg.source === "live" ? loadLiveHealth(cfg.live) : Promise.resolve(null),
    Promise.all(cfg.uptimeUrls.map(checkUptime)),
  ]);

  const report = evaluate({ source: cfg.source, jobs, ...finance, health, uptime, now }, t);

  const prevRaw = env.STATE ? await env.STATE.get(STATE_KEY) : null;
  const prev = prevRaw ? (JSON.parse(prevRaw) as AlertState) : null;
  const kind = decide(prev, report, cfg.remindMinutes, now);

  let notified: AlertKind | null = null;
  let notifyError: string | null = null;
  if (kind && opts.notify) {
    // Every configured channel gets the alert; it counts as sent if at least one of them took it.
    const channels: [string, () => Promise<void>][] = [];
    if (cfg.email) channels.push(["email", () => sendEmail(cfg.email!, alertEmail(report, kind, cfg.dashboardUrl))]);
    if (cfg.webhookUrl) channels.push(["webhook", () => sendAlert(cfg.webhookUrl!, cfg.alertFormat, report, kind, cfg.dashboardUrl)]);
    if (channels.length === 0) {
      notifyError = "No alert channel is set up (RESEND_API_KEY + ALERT_EMAIL_TO, or ALERT_WEBHOOK_URL)";
    } else {
      const results = await Promise.allSettled(channels.map(([, send]) => send()));
      const errors = results.flatMap((r, i) => (r.status === "rejected" ? [`${channels[i]![0]}: ${(r.reason as Error).message}`] : []));
      if (errors.length < channels.length) notified = kind;
      if (errors.length) notifyError = errors.join("; ");
    }
  }

  if (env.STATE && opts.persist !== false) {
    // Only move the alert state forward when the alert actually went out, so a failed post retries next run.
    const next: AlertState = notified
      ? { level: report.level, signature: signatureOf(report), notifiedAt: now }
      : kind === null && !prev
        ? { level: report.level, signature: signatureOf(report), notifiedAt: null }
        : (prev ?? { level: "ok", signature: "", notifiedAt: null });
    const day = zambiaDate(now);
    const statsRaw = await env.STATE.get(statsKey(day));
    const stats = recordCheck(statsRaw ? (JSON.parse(statsRaw) as DayStats) : emptyStats(day), report, notified);
    await Promise.all([
      JSON.stringify(next) !== prevRaw ? env.STATE.put(STATE_KEY, JSON.stringify(next)) : Promise.resolve(),
      env.STATE.put(REPORT_KEY, JSON.stringify({ ...report, notified, notifyError })),
      env.STATE.put(statsKey(day), JSON.stringify(stats), { expirationTtl: STATS_TTL_SECONDS }),
    ]);
  }

  console.log(JSON.stringify({ level: report.level, findings: report.findings.length, jobs: report.totals.jobs, payments: report.payments?.total ?? null, failedPayments: report.payments?.failed ?? null, notified, notifyError }));
  return { report, notified, notifyError };
}

/**
 * Everything for one Zambian day (up to now, for today): the raw jobs, payments, tokens, OTPs, queues and
 * reversals, and the whole day evaluated. The "network gone quiet" check only makes sense for the last
 * hour, so it's off for the day view.
 */
async function loadDay(cfg: Config, day: string) {
  const { from, to } = zambiaDayBounds(day);
  const end = Math.min(to, Date.now());
  const [jobs, finance] = await Promise.all([
    cfg.source === "sample"
      ? sampleJobs(from, end)
      : loadLiveJobs(cfg.live, from, end).then(
          (r): Job[] | { error: string } => r.jobs,
          (e: Error) => ({ error: e.message }),
        ),
    loadFinance(cfg, { from, dayFrom: from, to: end }),
  ]);
  const report = evaluate(
    { source: cfg.source, jobs, ...finance, health: null, uptime: [], now: end },
    { ...cfg.thresholds, windowMinutes: Math.max(1, Math.round((end - from) / 60_000)), idleAlertMinutes: 0, paymentQuietMinutes: 0 },
  );
  return { jobs, ...finance, report, end };
}

/**
 * Summary of one Zambian day: availability and alerts from the day's stored check totals, the rest from
 * loadDay. Sent by the morning cron for the previous day.
 */
async function buildDailySummary(env: Env, day: string) {
  const cfg = loadConfig(env);
  const { report: ocr } = await loadDay(cfg, day);
  const statsRaw = env.STATE ? await env.STATE.get(statsKey(day)) : null;
  const stats = statsRaw ? (JSON.parse(statsRaw) as DayStats) : null;
  return { cfg, message: summaryEmail(day, stats, ocr, cfg.dashboardUrl), stats, ocr };
}

async function sendDailySummary(env: Env, day: string) {
  const { cfg, message } = await buildDailySummary(env, day);
  if (!cfg.email) throw new Error("Email isn't set up (RESEND_API_KEY and ALERT_EMAIL_TO)");
  await sendEmail(cfg.email, message);
  console.log(JSON.stringify({ summary: day, sent: true }));
  return message;
}

/** 05:00 UTC = 07:00 in Zambia. Must match the second entry in wrangler.toml [triggers]. */
const SUMMARY_CRON = "0 5 * * *";

async function sha256(s: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
}

/** Constant-time comparison with ADMIN_TOKEN. False when ADMIN_TOKEN isn't set. */
async function isAdminToken(given: string, env: Env): Promise<boolean> {
  // Trim: secrets piped in from a Windows shell can carry a trailing CR/LF or BOM.
  const expected = (env.ADMIN_TOKEN ?? "").replace(/^﻿/, "").trim();
  if (!expected) return false;
  const [a, b] = await Promise.all([sha256(given.trim()), sha256(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

const authorised = (req: Request, env: Env) => isAdminToken((req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, ""), env);

/** Browser login for the dashboard: any user name, ADMIN_TOKEN as the password. */
async function browserAuthorised(req: Request, env: Env): Promise<boolean> {
  const m = /^Basic\s+(.+)$/i.exec(req.headers.get("Authorization") ?? "");
  if (!m) return false;
  let decoded: string;
  try {
    decoded = atob(m[1]!);
  } catch {
    return false;
  }
  return isAdminToken(decoded.slice(decoded.indexOf(":") + 1), env);
}

/** Failed payments and OTPs for one Zambian day. Public in sample mode; with live data it needs the ADMIN_TOKEN. */
async function dashboard(req: Request, env: Env, url: URL): Promise<Response> {
  const cfg = loadConfig(env);
  if (cfg.source !== "sample" && !(await browserAuthorised(req, env))) {
    return new Response("Sign in with any user name and the bot's ADMIN_TOKEN as the password.", {
      status: 401,
      headers: { "WWW-Authenticate": 'Basic realm="D2C Telcare DIRA dashboard", charset="UTF-8"', "Cache-Control": "no-store" },
    });
  }
  const now = Date.now();
  const today = zambiaDate(now);
  const day = url.searchParams.get("day") || today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day > today || Number.isNaN(Date.parse(day))) {
    return Response.redirect(new URL("/dashboard", url).toString(), 302);
  }
  const [data, latestRaw] = await Promise.all([
    loadDay(cfg, day),
    day === today && env.STATE ? env.STATE.get(REPORT_KEY) : Promise.resolve(null),
  ]);
  // Today's "right now" status comes from the last 15-minute check; without stored state (local dev),
  // run one without alerting or saving.
  const latest: Report | null =
    day !== today ? null : latestRaw ? (JSON.parse(latestRaw) as Report) : (await runCheck(env, { notify: false, persist: false })).report;
  const html = renderDashboard({
    day, today, source: cfg.source, readAt: now,
    payments: data.payments, otps: data.otps, jobs: data.jobs, report: data.report,
    latest: latest && { level: latest.level, checkedAt: latest.checkedAt, findings: latest.findings, uptime: latest.uptime },
  });
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body, null, 2), { status, headers: { "Content-Type": "application/json" } });

export default {
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    if (controller.cron === SUMMARY_CRON) {
      // Yesterday in Zambia (the cron runs at 07:00 Zambia time).
      const yesterday = zambiaDate(controller.scheduledTime - 24 * 3_600_000);
      ctx.waitUntil(sendDailySummary(env, yesterday).then(() => undefined));
      return;
    }
    ctx.waitUntil(runCheck(env, { notify: true }).then(() => undefined));
  },

  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);

    if (url.pathname === "/assets/d2c-telcare-logo.png" && env.ASSETS) {
      return env.ASSETS.fetch(req);
    }

    if (url.pathname === "/health") {
      return json({ service: "d2c-telcare-dira-monitor", ok: true });
    }

    if (url.pathname === "/dashboard" && req.method === "GET") {
      return dashboard(req, env, url);
    }

    // Demo page: a fresh check rendered as HTML. Public only in sample mode, so real OCR figures never are.
    if (url.pathname === "/" && req.method === "GET") {
      const cfg = loadConfig(env);
      if (cfg.source !== "sample") return json({ service: "d2c-telcare-dira-monitor", ok: true });
      const { report } = await runCheck(env, { notify: false, persist: false });
      return new Response(renderPage(report, cfg.dashboardUrl), {
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
      });
    }

    if (url.pathname === "/status" && req.method === "GET") {
      if (!(await authorised(req, env))) return json({ error: "unauthorised" }, 401);
      const last = env.STATE ? await env.STATE.get(REPORT_KEY) : null;
      return last
        ? new Response(last, { headers: { "Content-Type": "application/json" } })
        : json({ error: "no report stored yet (needs the STATE KV binding and one run)" }, 404);
    }

    if (url.pathname === "/run" && req.method === "POST") {
      if (!(await authorised(req, env))) return json({ error: "unauthorised" }, 401);
      try {
        return json(await runCheck(env, { notify: url.searchParams.get("notify") !== "0" }));
      } catch (e) {
        return json({ error: (e as Error).message }, 500);
      }
    }

    // Builds the daily summary now. ?day=today|yesterday|YYYY-MM-DD (default today); ?send=0 to only preview it.
    if (url.pathname === "/summary" && req.method === "POST") {
      if (!(await authorised(req, env))) return json({ error: "unauthorised" }, 401);
      const param = url.searchParams.get("day") ?? "today";
      const day =
        param === "today" ? zambiaDate(Date.now()) : param === "yesterday" ? zambiaDate(Date.now() - 24 * 3_600_000) : /^\d{4}-\d{2}-\d{2}$/.test(param) ? param : null;
      if (!day) return json({ error: "day must be today, yesterday or YYYY-MM-DD" }, 400);
      try {
        if (url.searchParams.get("send") === "0") {
          const { message, stats } = await buildDailySummary(env, day);
          return json({ day, sent: false, subject: message.subject, text: message.text, stats });
        }
        const message = await sendDailySummary(env, day);
        return json({ day, sent: true, subject: message.subject });
      } catch (e) {
        return json({ error: (e as Error).message }, 500);
      }
    }

    return json({ error: "not found" }, 404);
  },
} satisfies ExportedHandler<Env>;
