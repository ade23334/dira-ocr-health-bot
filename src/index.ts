import { hasIncomingPayment, paymentCheckWindow } from "./payment-schedule.ts";
import { decide, sendAlert, signatureOf, type AlertKind, type AlertState } from "./alert.ts";
import { evaluate } from "./checks.ts";
import { alertEmail, sendEmail, summaryEmail } from "./email.ts";
import { renderPage } from "./page.ts";
import { loadConfig, type Config, type Endpoint, type Env } from "./config.ts";
import { isDashboardPage, renderDashboard } from "./dashboard.ts";
import {
  clearDashboardCookie, clearLoginFailures, createDashboardCookie, dashboardAuthConfigured,
  getLoginAttempts, hasDashboardSession, loginAttemptKey, MAX_LOGIN_ATTEMPTS, recordLoginFailure,
  verifyDashboardCredentials,
} from "./auth.ts";
import { renderLoginPage } from "./login.ts";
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

function safeNext(value: string | null): string {
  if (!value || !value.startsWith("/") || value.startsWith("//")) return "/dashboard";
  const target = new URL(value, "https://d2c.invalid");
  if (target.origin !== "https://d2c.invalid" || !["/", "/dashboard"].includes(target.pathname)) return "/dashboard";
  return `${target.pathname}${target.search}`;
}

function htmlResponse(html: string, status = 200, headers?: HeadersInit): Response {
  const responseHeaders = new Headers(headers);
  responseHeaders.set("Cache-Control", "no-store");
  responseHeaders.set("Content-Type", "text/html; charset=utf-8");
  return new Response(html, { status, headers: responseHeaders });
}

function loginRedirect(url: URL, next: string): Response {
  const loginUrl = new URL("/login", url);
  loginUrl.searchParams.set("next", safeNext(next));
  return new Response(null, {
    status: 302,
    headers: { "Cache-Control": "no-store", Location: loginUrl.toString() },
  });
}

function sameOriginRequest(request: Request, url: URL): boolean {
  const origin = request.headers.get("Origin");
  if (!origin) return false;
  try {
    return new URL(origin).origin === url.origin;
  } catch {
    return false;
  }
}

async function login(req: Request, env: Env, url: URL): Promise<Response> {
  let next = safeNext(url.searchParams.get("next"));
  const configured = dashboardAuthConfigured(env);
  if (req.method === "GET") {
    if (configured && await hasDashboardSession(req, env)) {
      return Response.redirect(new URL(next, url).toString(), 303);
    }
    return htmlResponse(renderLoginPage(next, null));
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, POST" } });
  if (!sameOriginRequest(req, url)) return new Response("Forbidden", { status: 403, headers: { "Cache-Control": "no-store" } });
  if (req.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/x-www-form-urlencoded") {
    return new Response("Unsupported media type", { status: 415, headers: { "Cache-Control": "no-store" } });
  }
  const contentLength = req.headers.get("Content-Length");
  if (contentLength && (!/^\d+$/.test(contentLength) || Number(contentLength) > 4096)) {
    return new Response("Request too large", { status: 413, headers: { "Cache-Control": "no-store" } });
  }
  if (!configured) {
    return new Response("Sign-in is temporarily unavailable.", { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  if (!env.STATE) {
    return new Response("Sign-in is temporarily unavailable.", { status: 503, headers: { "Cache-Control": "no-store" } });
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return htmlResponse(renderLoginPage(next, "Enter your username and password to continue."), 400);
  }
  const username = form.get("username");
  const password = form.get("password");
  const requestedNext = form.get("next");
  next = safeNext(typeof requestedNext === "string" ? requestedNext : url.searchParams.get("next"));
  if (typeof username !== "string" || typeof password !== "string" || username.length > 254 || password.length > 1024) {
    return htmlResponse(renderLoginPage(next, "Enter your username and password to continue."), 400);
  }

  const attemptKey = await loginAttemptKey(req);
  if (await getLoginAttempts(env, attemptKey) >= MAX_LOGIN_ATTEMPTS) {
    return htmlResponse(renderLoginPage(next, "Too many sign-in attempts. Try again in 15 minutes."), 429);
  }
  if (!(await verifyDashboardCredentials(env, username, password))) {
    const attempts = await recordLoginFailure(env, attemptKey);
    const status = attempts >= MAX_LOGIN_ATTEMPTS ? 429 : 401;
    const message = status === 429
      ? "Too many sign-in attempts. Try again in 15 minutes."
      : "The username or password is incorrect.";
    return htmlResponse(renderLoginPage(next, message), status);
  }

  await clearLoginFailures(env, attemptKey);
  const cookie = await createDashboardCookie(env, url.protocol === "https:");
  return new Response(null, {
    status: 303,
    headers: {
      "Cache-Control": "no-store",
      Location: new URL(next, url).toString(),
      "Set-Cookie": cookie,
    },
  });
}

async function logout(req: Request, env: Env, url: URL): Promise<Response> {
  if (!sameOriginRequest(req, url)) return new Response("Forbidden", { status: 403, headers: { "Cache-Control": "no-store" } });
  return new Response(null, {
    status: 303,
    headers: {
      "Cache-Control": "no-store",
      Location: new URL("/login", url).toString(),
      "Set-Cookie": clearDashboardCookie(url.protocol === "https:"),
    },
  });
}

/** Failed payments and OTPs for one Zambian day. Requires a valid D2C dashboard session. */
async function dashboard(env: Env, url: URL): Promise<Response> {
  const cfg = loadConfig(env);
  const now = Date.now();
  const today = zambiaDate(now);
  const day = url.searchParams.get("day") || today;
  const pageParam = url.searchParams.get("page");
  const page = isDashboardPage(pageParam) ? pageParam : "overview";
  if (pageParam && pageParam !== page) {
    return new Response("Not found", { status: 404 });
  }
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
    day, today, source: cfg.source, readAt: now, page,
    payments: data.payments, otps: data.otps, jobs: data.jobs, report: data.report,
    latest: latest && { level: latest.level, checkedAt: latest.checkedAt, findings: latest.findings, uptime: latest.uptime },
  });
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body, null, 2), { status, headers: { "Content-Type": "application/json" } });

/** Check the preceding 15 minutes every five minutes while monitoring is active. */
async function checkIncomingPayments(env: Env, at: number): Promise<void> {
  const window = paymentCheckWindow(at);
  if (!window) return;
  const cfg = loadConfig(env);
  const payments = await load(cfg, cfg.live.payments,
    () => samplePayments(window.from, window.to),
    () => loadLivePayments(cfg.live, window.from, window.to));
  if (!Array.isArray(payments)) {
    console.error("Cannot check incoming payments", payments?.error ?? "PAYMENTS_PATH is not configured");
    return;
  }
  if (hasIncomingPayment(payments, window.from, window.to)) return;

  const report = evaluate({
    source: cfg.source, jobs: [], payments: [], health: null, uptime: [], now: at,
  }, { ...cfg.thresholds, windowMinutes: 15, idleAlertMinutes: 0, paymentQuietMinutes: 0 });
  report.level = "critical";
  report.findings = [{
    check: "payments-ingestion-quiet",
    level: "critical",
    message: "No incoming payment records were ingested in the last 15 minutes during payment monitoring hours.",
  }];
  const channels: Promise<void>[] = [];
  if (cfg.email) channels.push(sendEmail(cfg.email, alertEmail(report, "alert", cfg.dashboardUrl)));
  if (cfg.webhookUrl) channels.push(sendAlert(cfg.webhookUrl, cfg.alertFormat, report, "alert", cfg.dashboardUrl));
  if (!channels.length) console.error("No payment alert channel configured");
  for (const result of await Promise.allSettled(channels)) {
    if (result.status === "rejected") console.error("Payment alert delivery failed", result.reason);
  }
}

export default {
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    if (controller.cron === SUMMARY_CRON) {
      // Yesterday in Zambia (the cron runs at 07:00 Zambia time).
      const yesterday = zambiaDate(controller.scheduledTime - 24 * 3_600_000);
      ctx.waitUntil(sendDailySummary(env, yesterday).then(() => undefined));
      return;
    }
    ctx.waitUntil(checkIncomingPayments(env, controller.scheduledTime));
    // Keep the existing full health check on its 15-minute cadence.
    if (Math.floor(controller.scheduledTime / 60_000) % 15 === 0) {
      ctx.waitUntil(runCheck(env, { notify: true }).then(() => undefined));
    }
  },

  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);

    if (url.pathname === "/assets/d2c-telcare-logo.png" && env.ASSETS) {
      return env.ASSETS.fetch(req);
    }

    if (url.pathname === "/health") {
      return json({ service: "d2c-telcare-dira-monitor", ok: true });
    }

    if (url.pathname === "/login") return login(req, env, url);

    if (url.pathname === "/logout" && req.method === "POST") return logout(req, env, url);

    if (url.pathname === "/dashboard" && req.method === "GET") {
      if (!(await hasDashboardSession(req, env))) return loginRedirect(url, `${url.pathname}${url.search}`);
      return dashboard(env, url);
    }

    // Demo page: a fresh check rendered as HTML.
    if (url.pathname === "/" && req.method === "GET") {
      if (!(await hasDashboardSession(req, env))) return loginRedirect(url, url.pathname);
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
