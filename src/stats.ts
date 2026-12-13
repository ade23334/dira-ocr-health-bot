import type { AlertKind } from "./alert.ts";
import type { Level, Report } from "./types.ts";

/**
 * Running totals for one Zambian calendar day, updated by every 15-minute check and read by the
 * daily summary. Kept in KV under `stats:<YYYY-MM-DD>` for two weeks.
 */
export interface DayStats {
  date: string;
  checks: number;
  uptime: Record<string, { checks: number; up: number; latencySumMs: number; latencyMaxMs: number }>;
  alerts: { alert: number; reminder: number; recovery: number };
  /** Worst level seen by any check that day. */
  worstLevel: Level;
  /** How many checks ended at each level. */
  levels: Record<Level, number>;
}

const ZAMBIA_OFFSET_MS = 2 * 3_600_000; // UTC+2 all year

/** "2026-12-03" for the Zambian day containing `ms`. */
export const zambiaDate = (ms: number) => new Date(ms + ZAMBIA_OFFSET_MS).toISOString().slice(0, 10);

/** Start and end (epoch ms) of a Zambian calendar day. */
export function zambiaDayBounds(date: string): { from: number; to: number } {
  const from = Date.parse(`${date}T00:00:00Z`) - ZAMBIA_OFFSET_MS;
  return { from, to: from + 24 * 3_600_000 };
}

export const statsKey = (date: string) => `stats:${date}`;
export const STATS_TTL_SECONDS = 14 * 24 * 3600;

export const emptyStats = (date: string): DayStats => ({
  date,
  checks: 0,
  uptime: {},
  alerts: { alert: 0, reminder: 0, recovery: 0 },
  worstLevel: "ok",
  levels: { ok: 0, warn: 0, critical: 0 },
});

const RANK: Record<Level, number> = { ok: 0, warn: 1, critical: 2 };

/** Adds one check's outcome to the day's totals (pure; returns a new object). */
export function recordCheck(stats: DayStats, report: Report, notified: AlertKind | null): DayStats {
  const next: DayStats = structuredClone(stats);
  next.checks++;
  next.levels[report.level]++;
  if (RANK[report.level] > RANK[next.worstLevel]) next.worstLevel = report.level;
  if (notified) next.alerts[notified]++;
  for (const u of report.uptime) {
    const s = (next.uptime[u.url] ??= { checks: 0, up: 0, latencySumMs: 0, latencyMaxMs: 0 });
    s.checks++;
    if (u.ok) {
      s.up++;
      s.latencySumMs += u.latencyMs ?? 0;
      s.latencyMaxMs = Math.max(s.latencyMaxMs, u.latencyMs ?? 0);
    }
  }
  return next;
}
