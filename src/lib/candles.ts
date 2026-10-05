import type { Candle } from "./strategy";
import { detectMarketType, maxLookbackDays, normalizeSymbol, MarketDataError, marketErrorMessage, type MarketType } from "./market";

export type Interval = "1m" | "5m" | "15m" | "30m" | "1h" | "4h" | "1d" | "1wk";
export type Period = "7d" | "30d" | "3mo" | "6mo" | "1y" | "2y" | "all";
export const PERIODS: { id: Period; label: string; days: number }[] = [
  { id: "7d", label: "7d", days: 7 },
  { id: "30d", label: "30d", days: 30 },
  { id: "3mo", label: "3month", days: 92 },
  { id: "6mo", label: "6month", days: 183 },
  { id: "1y", label: "1year", days: 365 },
  { id: "2y", label: "2year", days: 730 },
  { id: "all", label: "All", days: Infinity },
];
export const RANGE_FOR: Record<Interval, string> = { "1m": "1d", "5m": "5d", "15m": "5d", "30m": "1mo", "1h": "1mo", "4h": "3mo", "1d": "1y", "1wk": "5y" };
export const asInterval = (v: string): Interval => (["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1wk"].includes(v) ? (v as Interval) : "1d");

// Yahoo limits historical intraday bars. Shorten the window, never substitute a different interval.
export const MAX_HISTORY_DAYS: Record<Interval, number> = {
  "1m": maxLookbackDays("1m"), "5m": maxLookbackDays("5m"), "15m": maxLookbackDays("15m"), "30m": maxLookbackDays("30m"),
  "1h": maxLookbackDays("1h"), "4h": maxLookbackDays("4h"), "1d": maxLookbackDays("1d"), "1wk": maxLookbackDays("1wk"),
};
export function effectiveHistoryDays(interval: Interval, period: Period): number {
  const requested = PERIODS.find((p) => p.id === period)?.days ?? Infinity;
  return Math.min(requested, MAX_HISTORY_DAYS[interval]);
}

// Backtest window derived from the selected period relative to "now" (unix seconds).
// The start is clamped to the selected interval's provider history limit.
export function getDateRange(period: Period, interval: Interval, now = Date.now()): { startDate: number; endDate: number | null } {
  const endDate = Math.floor(now / 1000);
  const days = effectiveHistoryDays(interval, period);
  return { startDate: days === Infinity ? 0 : endDate - Math.ceil(days * 86400), endDate };
}

// Public market data (Yahoo Finance chart API); runs server-side.
export async function getCandles(...args: Parameters<typeof fetchCandlesRaw>): Promise<Candle[]> {
  const mt = args[6] ?? detectMarketType(args[0]);
  // Catch-all: every provider failure (422/429/404/network/parse) becomes a uniform MarketDataError.
  try {
    const out = await fetchCandlesRaw(...args);
    if (!Array.isArray(out) || out.length === 0) throw new MarketDataError(marketErrorMessage(args[0]), 404, args[0]);
    return out;
  } catch (e) {
    if (e instanceof MarketDataError) {
      throw new MarketDataError(e.status === 429 ? `${marketErrorMessage(args[0])} (429 Rate Limit)` : marketErrorMessage(args[0]), e.status, args[0]);
    }
    throw new MarketDataError(marketErrorMessage(args[0]), 502, args[0]);
  } finally { void mt; }
}

async function fetchCandlesRaw(symbol: string, interval: Interval, range?: string, period?: Period, startDate?: number, endDate?: number, marketType?: MarketType): Promise<Candle[]> {
  const mt = marketType ?? detectMarketType(symbol);
  const ticker = normalizeSymbol(symbol, mt, "yahoo");
  // The user's chosen interval is always honored; the period only sets the time window.
  const iv = interval;
  let span = `range=${range ?? RANGE_FOR[interval]}`;
  if (period) {
    const days = effectiveHistoryDays(interval, period);
    const now = Math.floor(Date.now() / 1000);
    span = days === Infinity ? "range=max" : `period1=${now - Math.ceil(days * 86400)}&period2=${now}`;
  }
  if (startDate != null && endDate != null) {
    // Explicit boundaries win; clamp start to what the provider supports for this interval.
    const maxDays = MAX_HISTORY_DAYS[interval];
    const start = maxDays === Infinity ? startDate : Math.max(startDate, endDate - Math.ceil(maxDays * 86400));
    span = start <= 0 ? "range=max" : `period1=${start}&period2=${endDate}`;
  }
  // Yahoo has no native 4h feed: fetch 1h bars and aggregate.
  const fetchIv = iv === "4h" ? "1h" : iv;
  const fetchIvParam = fetchIv === "1h" ? "60m" : fetchIv;
  const call = (sp: string) => fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?${sp}&interval=${fetchIvParam}`,
    { headers: { "User-Agent": "Mozilla/5.0" }, cache: "no-store" } as RequestInit);
  let res = await call(span);
  // 422/400 = window not supported for this tier/asset: fall back to the provider's default max range for the interval.
  if ((res.status === 422 || res.status === 400) && span !== `range=${RANGE_FOR[interval]}`) res = await call(`range=${RANGE_FOR[interval]}`);
  if (res.status === 429) throw new MarketDataError("API Rate Limit Exceeded (429). Please wait 1 minute before changing timeframes.", 429, symbol);
  if (!res.ok) throw new MarketDataError(`Could not load data for ${symbol} (${res.status}).`, res.status, symbol);
  const json: any = await res.json();
  const r = json?.chart?.result?.[0];
  if (!r?.timestamp?.length) throw new MarketDataError(`No data found for "${symbol}".`, 404, symbol);
  const q = r.indicators.quote[0];
  const out: Candle[] = [];
  r.timestamp.forEach((t: number, i: number) => {
    if ([q.open[i], q.high[i], q.low[i], q.close[i]].some((x) => x == null)) return;
    out.push({ time: t, open: q.open[i], high: q.high[i], low: q.low[i], close: q.close[i], volume: q.volume[i] ?? 0 });
  });
  const inWindow = (c: Candle) => (startDate == null || c.time >= startDate) && (endDate == null || c.time <= endDate);
  if (iv !== "4h") return out.filter(inWindow);
  // Aggregate 1h bars into 4h bars (aligned to 4h UTC boundaries).
  const agg: Candle[] = [];
  for (const c of out) {
    const bucket = Math.floor(c.time / 14400) * 14400;
    const last = agg.at(-1);
    if (last && last.time === bucket) {
      last.high = Math.max(last.high, c.high);
      last.low = Math.min(last.low, c.low);
      last.close = c.close;
      last.volume += c.volume;
    } else {
      agg.push({ time: bucket, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume });
    }
  }
  return agg.filter(inWindow);
}
