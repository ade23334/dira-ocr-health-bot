# D2C Telcare — DIRA CRM monitor

A D2C Telcare Cloudflare Worker that monitors DIRA, the CRM system, including DIRA's OCR service, customer payments, PAYGO tokens, unallocated payments,
refunds and reversals every 15 minutes and emails you when something is wrong, and again when it recovers, plus a summary of the previous day every morning at 07:00 Zambia time.
It can also post to a chat channel (Slack, Google Chat, Discord or any JSON webhook). It runs on
Cloudflare, separately from DIRA on Vercel, so it still reports when DIRA itself is down.

## Email alerts and the daily summary

Emails go through [Resend](https://resend.com) (free tier: 100 emails a day).

1. Sign up at resend.com and create an API key (**API Keys → Create**, "Sending access").
2. Set the two secrets (each command asks for the value):
   ```sh
   npx wrangler secret put RESEND_API_KEY
   npx wrangler secret put ALERT_EMAIL_TO      # e.g. you@company.com, or several separated by commas
   ```
3. Send yourself a test summary:
   ```sh
   curl -X POST "https://d2c-telcare-dira-monitor.<subdomain>.workers.dev/summary?day=today" -H "Authorization: Bearer $ADMIN_TOKEN"
   ```

Without your own domain, the sender is Resend's shared `onboarding@resend.dev` and Resend only delivers
to the address you signed up with. To email other people, verify a domain in Resend and set
`ALERT_EMAIL_FROM` in `wrangler.toml`, e.g. `"D2C Telcare DIRA Monitor <monitor@yourdomain.com>"`.

**The daily summary** covers the previous Zambian calendar day: website availability (percentage of the
96 checks that succeeded, average and slowest response), OCR jobs, failure and manual-review rates,
slowest 5%, top errors, per-module figures, and how many alerts went out. Availability and alert
counts come from totals each check keeps in KV (`stats:<date>`, kept 14 days).
`POST /summary?day=today|yesterday|YYYY-MM-DD` builds one on demand; add `&send=0` to preview it without
sending.

## What it checks

Each run looks at the last `WINDOW_MINUTES` (default 60) of OCR jobs:

| Check | Level | Default threshold |
|---|---|---|
| OCR job data can't be loaded | critical | any error |
| Failure rate | warn / critical | 10% / 25% (needs at least 5 jobs) |
| Last N jobs all failed | critical | 5 in a row |
| One module failing | critical | 25% of that module's jobs |
| Manual-review share | warn | 30% |
| Slow jobs (p95 duration) | warn | 30 s |
| No jobs during working hours | warn | off (`IDLE_ALERT_MINUTES`) |
| OCR health endpoint says degraded / down | warn / critical | if `HEALTH_PATH` is set |
| Site unreachable / slow (`UPTIME_URLS`) | critical / warn | HTTP ≥ 400 / 5 s |

### Payments, PAYGO tokens, refunds and reversals

Each run also checks DIRA's money flow:

| Check | Level | Default threshold |
|---|---|---|
| Payments failed | warn | 1 or more in the window (`PAYMENT_FAILURES_WARN`; 0 = off) |
| Payment failure rate | critical | 25% (`PAYMENT_FAIL_RATE_CRITICAL`, needs at least 5 payments) |
| Last N payments all failed | critical | 3 in a row (`PAYMENT_CONSECUTIVE_FAILURES_CRITICAL`) |
| No incoming payments | critical | 15 minutes without payments during the weekly Zambia schedule, checked every 5 minutes |
| PAYGO tokens failed | warn | 1 or more (`TOKEN_FAILURES_WARN`) |
| Token failure rate | critical | 25% (`TOKEN_FAIL_RATE_CRITICAL`) |
| Last 3 tokens of one device maker all failed | critical | always |
| Paid loan repayment with no token | warn / critical | after 10 min (`TOKEN_GAP_MINUTES`); critical at 5 (`TOKEN_GAP_CRITICAL`) |
| OTPs failed to generate or send | warn | 1 or more (`OTP_FAILURES_WARN`) |
| OTP failure rate, or last 3 OTPs all failed | critical | 25% (`OTP_FAIL_RATE_CRITICAL`) / always |
| Unallocated payments open | warn | 10 or more (`UNALLOCATED_WARN`) |
| Unallocated payment unresolved too long | warn | 24 h (`UNALLOCATED_MAX_HOURS`) |
| Refund approved but not processed | warn | 48 h (`REFUND_STUCK_HOURS`) |
| Payment reversals in one day | warn | 5 (`REVERSALS_WARN`) |
| Any of this data can't be loaded | critical | any error |

Alerts, the daily summary and the web page list the items behind each problem (time, reference,
network or device maker, amount, reason). Customer names, phone numbers and token codes are never included.

**A payment is "missing a token"** when it succeeded, its `type` is in `TOKEN_PAYMENT_TYPES`
(`LOAN_REPAYMENT`), it is older than `TOKEN_GAP_MINUTES`, and no token, issued or failed, has its
reference in `paymentReference`. Tokens that failed are reported as failed tokens instead, so a
payment is never counted twice. Payments without a `type` are skipped.

#### Incoming payment monitoring

The Worker checks for any incoming settled payment record every five minutes during Zambia time.

| Day | Hours |
|---|---|
| Monday–Friday | 08:00–17:00 |
| Saturday | 09:00–13:00 |
| Sunday | 07:00–10:00 |

Checks run every five minutes, starting with the first full 15-minute window after opening and ending at closing. An alert is sent when the preceding 15 minutes contain no payment records. Alerts repeat every five minutes while that condition persists. Successful and failed settled records both count as ingested. The check uses the payment timestamp returned by DIRA. Pending records are excluded by the existing payment importer.

Live monitoring requires SOURCE = "live" and a configured PAYMENTS_PATH. If the endpoint cannot be read, the Worker logs the error instead of reporting an empty interval. The regular 15-minute health check reports data-loading errors. Sample mode uses synthetic payments and labels alerts as sample data.
#### Going live

In sample mode all of this runs on made-up data (about 40 payments an hour in the day). For real data,
DIRA needs an endpoint per area that returns JSON to a caller holding `DIRA_API_TOKEN`. Set its path in
`wrangler.toml`; a check whose path is empty is off. Default field names (rename with
`<PREFIX>_FIELD_MAP`, map extra statuses with `<PREFIX>_STATUS_MAP`):

| Setting | Returns | Fields |
|---|---|---|
| `PAYMENTS_PATH` | payments between `{from}` and `{to}` | `id, reference, provider, status, amount, createdAt, failureReason, type` |
| `TOKENS_PATH` | token issuances between `{from}` and `{to}` | `id, reference, provider, status, createdAt, failureReason, paymentReference` |
| `OTPS_PATH` | OTPs generated between `{from}` and `{to}` | `id, reference, purpose, status, createdAt, failureReason` |
| `UNALLOCATED_PATH` | open unallocated payments | `reference, provider, amount, receivedAt, reason, status` (no status = open) |
| `REFUNDS_PATH` | refunds not yet processed | `reference, status, amount, createdAt, approvedAt, reason` |
| `REVERSALS_PATH` | reversals between `{from}` and `{to}` | `reference, amount, createdAt, reason` |

Statuses are matched case-insensitively. Payments and tokens: success, completed, issued … = succeeded;
failed, declined, timeout … = failed; anything else (pending) is ignored until it settles. Refunds:
initiated/requested, approved, processed/completed, rejected/cancelled. Unallocated: open/unallocated
or resolved/allocated/reassigned. For example, `REFUNDS_STATUS_MAP = '{"FINANCE_APPROVED":"approved"}'`.

### Payments and OTP dashboard

`/dashboard` shows every failed payment and every failed OTP for one Zambian day, with totals,
breakdowns by network and by purpose, and the latest check's result for today. The overview and Payments page also show hourly counts of ingested payment records, split by success and failure, in Zambia time. The activity timeline highlights gaps of 15 minutes or longer and lists the last payment time, gap duration and whether payments resumed. Pick any day with the
arrows or the date box; search filters both tables. It reads the day straight from DIRA (or the sample
data), so nothing has to be stored and past days stay available as long as DIRA keeps them. With sample
data and live data, the dashboard requires a D2C sign-in.

### Dashboard sign-in

The custom `/login` page is branded for D2C Telcare. Configure one shared monitoring-system username
and password, plus a separate session-signing secret, with Wrangler. These credentials are independent
of D2C staff accounts and DIRA CRM credentials:

```sh
npx wrangler secret put DASHBOARD_USERNAME
npx wrangler secret put DASHBOARD_PASSWORD
npx wrangler secret put DASHBOARD_SESSION_SECRET
```

Use a strong password of at least 16 characters and a randomly generated session secret of at least 32
characters. Do not commit these values or send them in chat. The shared credentials can be rotated by
updating the Worker secrets; changing the session secret invalidates existing sessions. Sessions are
HttpOnly, Secure over HTTPS, SameSite=Lax, expire after eight hours, and can be ended with **Sign out**.
Login failures are throttled to eight per client IP per 15-minute window using the `STATE` KV binding.

The same login is required for `/` and `/dashboard` whether the data source is sample or live. The
dashboard login is separate from `ADMIN_TOKEN`, which continues to protect operational API routes.

### Alert repeats

The bot posts a new problem once, then reminds every `REMIND_MINUTES` (120) while it lasts, and posts
again when it clears. That deduplication needs the `STATE` KV namespace.

## Data source: sample vs live

`SOURCE = "sample"` (the default) generates made-up OCR jobs, and every alert says **SAMPLE DATA**.
The uptime checks are always real.

DIRA doesn't have the OCR endpoints yet. `https://crmrdg.vercel.app/api/ocr/jobs` and `/api/ocr/health`
both return 404. Once DIRA exposes OCR jobs to a server-side caller using a token, not a browser
session cookie:

1. Set `SOURCE = "live"`, `DIRA_BASE_URL`, `JOBS_PATH` and, optionally, `HEALTH_PATH` in `wrangler.toml`.
2. If the field or status names differ, set `FIELD_MAP` / `STATUS_MAP`, e.g.
   `FIELD_MAP = '{"startedAt":"created_at","status":"state"}'`, `STATUS_MAP = '{"REJECTED":"failed"}'`.
3. `npx wrangler secret put DIRA_API_TOKEN`. By default it's sent as `Authorization: Bearer <token>`;
   change `DIRA_AUTH_HEADER` to send it in a different header.

The bot expects the endpoint to return a JSON list of jobs (or an object holding the list under
`LIST_PROPERTY`). Each job looks like this:
`{ id, reference, module, status, startedAt (ISO or epoch ms), durationMs, errorCategory, retryStatus }`.
This is the same shape the OCR Health dashboard uses.

## Deploy

```sh
cd dira-ocr-health-bot
npm install
npx wrangler login                       # opens a browser, once
npx wrangler kv namespace create STATE   # paste the id into wrangler.toml and uncomment the block
npx wrangler secret put ALERT_WEBHOOK_URL
npx wrangler secret put ADMIN_TOKEN      # any long random string
npx wrangler secret put DASHBOARD_USERNAME
npx wrangler secret put DASHBOARD_PASSWORD
npx wrangler secret put DASHBOARD_SESSION_SECRET
npm run deploy
```

Cron triggers are included in Cloudflare's free plan.

## Use

```sh
# Run a check now (add ?notify=0 to skip posting)
curl -X POST https://d2c-telcare-dira-monitor.<your-subdomain>.workers.dev/run -H "Authorization: Bearer $ADMIN_TOKEN"
# The latest stored report
curl https://d2c-telcare-dira-monitor.<your-subdomain>.workers.dev/status -H "Authorization: Bearer $ADMIN_TOKEN"
# Logs
npx wrangler tail
```

`/run` and `/status` stay locked if `ADMIN_TOKEN` isn't set.

## Develop

```sh
cp .dev.vars.example .dev.vars
npm run dev        # then: curl -X POST localhost:8787/run?notify=0 -H "Authorization: Bearer local-dev-token"
npm test
npm run typecheck
```
