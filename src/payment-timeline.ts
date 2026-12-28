import type { Payment } from "./types.ts";

import {
  PAYMENT_QUIET_MS,
  paymentDayWindow,
  paymentGaps,
} from "./payment-schedule.ts";

export function renderPaymentTimeline(
  payments: Payment[],
  day: string,
  readAt: number,
): string {
  const window = paymentDayWindow(day);
  const end = Math.min(window.to, readAt);

  if (end <= window.from) {
    return `
      <article class="chart-card">
        <h3>Incoming payments ingested</h3>
        <p>Monitoring has not started for this day.</p>
      </article>
    `;
  }

  const records = payments.filter(
    p => p.at >= window.from && p.at < end
  );

  const gaps = paymentGaps(
    records,
    window.from,
    end
  );

  const interval = 5 * 60_000;

  // Five-minute payment counts
  const bucketCount = Math.ceil(
    (end - window.from) / interval
  );

  const buckets = Array.from(
    { length: bucketCount },
    (_, i) => ({
      at: window.from + i * interval,
      count: 0,
    })
  );

  for (const payment of records) {
    const index = Math.floor(
      (payment.at - window.from) / interval
    );

    if (buckets[index]) {
      buckets[index]!.count++;
    }
  }

  // Graph dimensions
  const width = 900;
  const height = 280;

  const left = 50;
  const right = 25;
  const top = 25;
  const bottom = 40;

  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;

  const maxCount = Math.max(
    1,
    ...buckets.map(b => b.count)
  );

  const yMax = Math.ceil(maxCount / 4) * 4;

  const x = (at: number) =>
    left +
    ((at - window.from) /
      (window.to - window.from)) *
      plotWidth;

  const y = (count: number) =>
    top + plotHeight -
    (count / yMax) * plotHeight;

  const clock = (at: number) =>
    new Date(at).toLocaleTimeString("en-GB", {
      timeZone: "Africa/Lusaka",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });

  // Horizontal grid lines
  const grid = Array.from(
    { length: 5 },
    (_, i) => {
      const value = (yMax / 4) * i;
      const position = y(value);

      return `
        <line
          x1="${left}"
          x2="${width - right}"
          y1="${position}"
          y2="${position}"
          stroke="#d9e0e9"
          stroke-width="1"
        />

        <text
          x="${left - 10}"
          y="${position + 4}"
          font-size="12"
          fill="currentColor"
          text-anchor="end"
        >${value}</text>
      `;
    }
  ).join("");

  // Time labels
  const labels: string[] = [];
  const hours =
    (window.to - window.from) / 3_600_000;

  const labelStep =
    hours > 5 ? 2 : 1;

  for (
    let at = window.from;
    at <= window.to;
    at += labelStep * 3_600_000
  ) {
    labels.push(`
      <text
        x="${x(at)}"
        y="${height - 12}"
        font-size="12"
        fill="currentColor"
        text-anchor="middle"
      >${clock(at).slice(0, 5)}</text>
    `);
  }

  // Red shading for gaps of 15 minutes or longer
  const gapBands = gaps.map(g => `
    <g>
      <title>
        Payment gap from ${clock(g.from)}
        to ${clock(g.to)}
      </title>

      <rect
        x="${x(g.from)}"
        y="${top}"
        width="${x(g.to) - x(g.from)}"
        height="${plotHeight}"
        fill="#ef4444"
        opacity="0.17"
      />

      <line
        x1="${x(g.from + PAYMENT_QUIET_MS)}"
        x2="${x(g.from + PAYMENT_QUIET_MS)}"
        y1="${top}"
        y2="${top + plotHeight}"
        stroke="#c62828"
        stroke-width="2"
        stroke-dasharray="4 3"
      />
    </g>
  `).join("");

  // Payment count line
  const points = buckets.map(b => {
    const midpoint = Math.min(
      b.at + interval / 2,
      end
    );

    return {
      x: x(midpoint),
      y: y(b.count),
      at: b.at,
      count: b.count,
    };
  });

  const line = points
    .map(p => `${p.x},${p.y}`)
    .join(" ");

  // Points with hover information
  const dots = points.map(p => `
    <circle
      cx="${p.x}"
      cy="${p.y}"
      r="3.5"
      fill="#0064ff"
      stroke="#ffffff"
      stroke-width="1.5"
    >
      <title>
        ${clock(p.at).slice(0, 5)}
        · ${p.count} payments
      </title>
    </circle>
  `).join("");

  // Gap details
  const rows = [...gaps].reverse().map(g => `
    <tr>
      <td>
        ${g.lastPaymentAt === null
          ? "None since opening"
          : clock(g.lastPaymentAt)}
      </td>

      <td>${clock(g.to)}</td>

      <td>
        ${Math.floor((g.to - g.from) / 60_000)}
        min
      </td>

      <td>
        ${g.resumedAt !== null
          ? "Resumed"
          : end < window.to
            ? "Still quiet"
            : "No later payment in window"}
      </td>
    </tr>
  `).join("");

  return `
    <article
      class="chart-card"
      style="grid-column:1/-1"
    >
      <h3>Incoming payments ingested</h3>

      <p class="muted">
        ${records.length} payment records
        · Five-minute counts
        · Zambia time
      </p>

      <svg
        viewBox="0 0 ${width} ${height}"
        style="width:100%;height:auto"
        role="img"
        aria-label="Incoming payment counts over time with 15-minute gaps highlighted"
      >
        ${grid}

        ${gapBands}

        <polyline
          points="${line}"
          fill="none"
          stroke="#0064ff"
          stroke-width="3"
          stroke-linejoin="round"
          stroke-linecap="round"
        />

        ${dots}

        ${labels.join("")}
      </svg>

      <div
        style="
          display:flex;
          gap:20px;
          flex-wrap:wrap;
          font-size:13px;
          margin:10px 0;
        "
      >
        <span style="color:#0064ff">
          ● Payment count
        </span>

        <span style="color:#c62828">
          ■ Gap of 15 minutes or longer
        </span>
      </div>

      <h4>Payment gaps</h4>

      ${gaps.length ? `
        <div class="wrap">
          <table>
            <thead>
              <tr>
                <th>Last payment</th>
                <th>Gap ended / observed to</th>
                <th>Duration</th>
                <th>Status</th>
              </tr>
            </thead>

            <tbody>${rows}</tbody>
          </table>
        </div>
      ` : `
        <p class="muted">
          No gaps of 15 minutes or longer.
        </p>
      `}
    </article>
  `;
}