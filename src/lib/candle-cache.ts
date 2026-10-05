import type { Candle } from "./strategy";

export const RATE_LIMIT_MESSAGE = "API Rate Limit Exceeded. Please wait 1 minute before changing timeframes.";

export class RateLimitError extends Error {
  constructor() { super(RATE_LIMIT_MESSAGE); this.name = "RateLimitError"; }
}

export const isRateLimit = (e: unknown) =>
  e instanceof RateLimitError || (e instanceof Error && (e.message.includes("429") || e.message.includes("Rate Limit")));

// Removes empty, invalid and duplicate bars, and keeps bars sorted by time (the chart requires strictly ascending times).
export function cleanCandles(input: Candle[]): Candle[] {
  const byTime = new Map<number, Candle>();
  for (const c of input) {
    if (![c.open, c.high, c.low, c.close].every((v) => Number.isFinite(v) && v > 0)) continue;
    byTime.set(c.time, c); // last bar for a timestamp wins
  }
  const sorted = [...byTime.values()].sort((a, b) => a.time - b.time);
  // Skip flat zero-volume bars repeating the previous close (no trading happened).
  return sorted.filter((c, i) => {
    const p = sorted[i - 1];
    return !(p && c.volume === 0 && c.open === c.high && c.high === c.low && c.low === c.close && c.close === p.close);
  });
}

type Entry = { at: number; data: Candle[] };
const memory = new Map<string, Entry>();
const PREFIX = "ohlcv:";

export function cacheKey(symbol: string, interval: string, period: string) {
  return `${symbol.toUpperCase()}|${interval}|${period}`;
}

export function readCache(key: string, maxAgeMs: number): Candle[] | null {
  let e = memory.get(key);
  if (!e && typeof sessionStorage !== "undefined") {
    try {
      const raw = sessionStorage.getItem(PREFIX + key);
      if (raw) { e = JSON.parse(raw) as Entry; memory.set(key, e); }
    } catch { /* ignore */ }
  }
  return e && Date.now() - e.at < maxAgeMs ? e.data : null;
}

export function writeCache(key: string, data: Candle[]) {
  const e = { at: Date.now(), data };
  memory.set(key, e);
  if (typeof sessionStorage === "undefined") return;
  try { sessionStorage.setItem(PREFIX + key, JSON.stringify(e)); }
  catch { /* quota full: memory cache still works */ }
}
