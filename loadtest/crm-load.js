// k6 load test for the DIRA CRM, with the OCR health bot as a monitor.
//
// Two scenarios run together:
//   agents       virtual agents loading CRM pages, ramping up in steps to find the breaking point
//   bot_monitor  once a minute, asks the health bot to run a check (POST /run?notify=0) and records
//                its verdict, so the bot's view of the CRM appears in the k6 results
//
// Run (from the ocr-health-bot folder, with the bot running locally via `npm run dev`):
//   k6 run -e CRM_URL=https://<staging-crm> -e PATHS=/,/login loadtest/crm-load.js
//
// Environment variables:
//   CRM_URL      base URL of the CRM to load (use staging, not production)
//   PATHS        comma-separated paths agents open, in order (default "/")
//   MAX_VUS      peak number of virtual agents (default 100)
//   BOT_URL      health bot URL (default http://localhost:8787)
//   BOT_TOKEN    the bot's ADMIN_TOKEN (default local-dev-token, from .dev.vars)
//   CRM_TOKEN    optional bearer token if the CRM pages/APIs need one

import http from "k6/http";
import { check, sleep } from "k6";
import { Counter, Rate, Trend } from "k6/metrics";

const CRM_URL = (__ENV.CRM_URL || "").replace(/\/$/, "");
const PATHS = (__ENV.PATHS || "/").split(",").map((p) => p.trim()).filter(Boolean);
const MAX_VUS = Number(__ENV.MAX_VUS || 100);
const BOT_URL = (__ENV.BOT_URL || "http://localhost:8787").replace(/\/$/, "");
const BOT_TOKEN = __ENV.BOT_TOKEN || "local-dev-token";
const CRM_TOKEN = __ENV.CRM_TOKEN || "";

if (!CRM_URL) throw new Error("Set CRM_URL, e.g. -e CRM_URL=https://staging-crm.example.com");

// Step up the load: hold at each level so you can see where response times and errors start to climb.
const step = (fraction) => Math.max(1, Math.round(MAX_VUS * fraction));
const stages = [
  { duration: "1m", target: step(0.1) },
  { duration: "3m", target: step(0.1) },
  { duration: "1m", target: step(0.25) },
  { duration: "3m", target: step(0.25) },
  { duration: "1m", target: step(0.5) },
  { duration: "3m", target: step(0.5) },
  { duration: "1m", target: MAX_VUS },
  { duration: "3m", target: MAX_VUS },
  { duration: "1m", target: 0 },
];
const totalMinutes = stages.reduce((sum, s) => sum + parseInt(s.duration, 10), 0);

export const options = {
  scenarios: {
    agents: {
      executor: "ramping-vus",
      exec: "agent",
      startVUs: 0,
      stages,
    },
    bot_monitor: {
      executor: "constant-arrival-rate",
      exec: "botCheck",
      rate: 1,
      timeUnit: "1m",
      duration: `${totalMinutes}m`,
      preAllocatedVUs: 1,
    },
  },
  thresholds: {
    // Pass/fail targets for the CRM under load. Adjust to what the business needs.
    "http_req_failed{scenario:agents}": ["rate<0.01"],
    "http_req_duration{scenario:agents}": ["p(95)<2000"],
    // The bot should stay healthy for the whole run.
    bot_healthy: ["rate>0.95"],
  },
};

const botHealthy = new Rate("bot_healthy");
const botFindings = new Counter("bot_findings");
const botUptimeLatency = new Trend("bot_uptime_latency_ms", true);

export function agent() {
  const headers = CRM_TOKEN ? { Authorization: `Bearer ${CRM_TOKEN}` } : {};
  for (const path of PATHS) {
    const res = http.get(`${CRM_URL}${path}`, { headers, tags: { page: path } });
    check(res, { [`${path} status < 400`]: (r) => r.status > 0 && r.status < 400 });
    sleep(1 + Math.random() * 2); // agent "think time" between pages
  }
}

export function botCheck() {
  const res = http.post(`${BOT_URL}/run?notify=0`, null, {
    headers: { Authorization: `Bearer ${BOT_TOKEN}` },
    tags: { name: "bot_run" },
    timeout: "60s",
  });

  if (res.status !== 200) {
    botHealthy.add(false);
    console.error(`bot /run returned ${res.status}: ${res.body}`);
    return;
  }

  const body = res.json();
  const report = body.report || body; // /run returns { report, ... }
  botHealthy.add(report.level === "ok");
  for (const u of report.uptime || []) {
    if (u.latencyMs != null) botUptimeLatency.add(u.latencyMs, { url: u.url });
  }
  for (const f of report.findings || []) {
    botFindings.add(1, { check: f.check, level: f.level });
    console.warn(`[bot ${f.level}] ${f.check}: ${f.message}`);
  }
}
