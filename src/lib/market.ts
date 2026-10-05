// Universal asset normalization + provider limits. Shared by every data fetch (browser and server).
import type { Interval, Period } from "./candles";

export type MarketType = "crypto" | "stock" | "forex" | "index";
export type Provider = "yahoo" | "delta";

const FIAT = ["USD", "EUR", "GBP", "JPY", "CHF", "AUD", "CAD", "NZD", "INR", "CNY", "SGD", "HKD", "SEK", "NOK"];
const QUOTES = ["USDT", "USDC", "USD", "EUR", "BTC", "ETH", "INR"];
const CRYPTO_BASES = ["BTC", "ETH", "SOL", "XRP", "BNB", "ADA", "DOGE", "AVAX", "DOT", "MATIC", "LTC", "LINK", "TRX", "SHIB", "TON", "BCH", "XLM", "UNI", "ATOM", "NEAR", "APT", "ARB", "OP", "PEPE", "SUI"];

const clean = (s: string) => s.trim().toUpperCase().replace(/\s+/g, "");

// Splits "BTC-USD", "BTC/USD", "BTCUSDT", "EURUSD=X" into base/quote when it looks like a pair.
function splitPair(raw: string): { base: string; quote: string } | null {
  const s = clean(raw).replace(/=X$/, "");
  const sep = s.match(/^([A-Z0-9]+)[-/_:]([A-Z0-9]+)$/);
  if (sep) return { base: sep[1]!, quote: sep[2]! };
  for (const q of QUOTES) if (s.length > q.length + 1 && s.endsWith(q)) return { base: s.slice(0, -q.length), quote: q };
  if (/^[A-Z]{6}$/.test(s) && FIAT.includes(s.slice(0, 3)) && FIAT.includes(s.slice(3))) return { base: s.slice(0, 3), quote: s.slice(3) };
  return null;
}

export function detectMarketType(raw: string): MarketType {
  const s = clean(raw);
  if (s.startsWith("^")) return "index";
  if (s.endsWith("=X")) return "forex";
  const p = splitPair(s);
  if (p && CRYPTO_BASES.includes(p.base)) return "crypto";
  if (p && FIAT.includes(p.base) && FIAT.includes(p.quote)) return "forex";
  if (p && /[-/]/.test(s) && QUOTES.includes(p.quote)) return "crypto";
  return "stock";
}

/** Sanitizes any user ticker into the exact format the provider expects for its asset class. */
export function normalizeSymbol(symbol: string, marketType: MarketType = detectMarketType(symbol), provider: Provider = "yahoo"): string {
  const s = clean(symbol);
  if (!s) throw new MarketDataError(`Invalid ticker symbol "${symbol}".`, 404, symbol);
  if (marketType === "index") return s.startsWith("^") ? s : `^${s}`;
  const pair = splitPair(s);
  if (marketType === "crypto") {
    if (!pair) return provider === "delta" ? `${s}USD` : `${s}-USD`;
    // Yahoo quotes crypto against fiat (USDT pairs map to USD); Delta uses joined symbols like BTCUSD.
    if (provider === "delta") return `${pair.base}${pair.quote === "USDT" ? "USD" : pair.quote}`;
    const quote = pair.quote === "USDT" || pair.quote === "USDC" ? "USD" : pair.quote;
    return `${pair.base}-${quote}`;
  }
  if (marketType === "forex") {
    if (!pair) return s.endsWith("=X") ? s : `${s}=X`;
    return provider === "delta" ? `${pair.base}${pair.quote}` : `${pair.base}${pair.quote}=X`;
  }
  // Stocks: uppercase, share-class dots become hyphens (BRK.B -> BRK-B) but exchange suffixes stay (RELIANCE.NS).
  return s.replace(/^([A-Z]+)\.([A-Z])$/, "$1-$2");
}

const DAY = 86400;
// Maximum historical lookback (days) the provider serves per interval, per asset class.
const YAHOO_LIMITS: Record<Interval, number> = { "1m": 7, "5m": 60, "15m": 60, "30m": 60, "1h": 730, "4h": 730, "1d": Infinity, "1wk": Infinity };
export function maxLookbackDays(interval: Interval, _marketType: MarketType = "stock"): number {
  // Yahoo applies the same intraday caps to all asset classes; keep the hook per market for other providers.
  return YAHOO_LIMITS[interval];
}

export const PERIOD_DAYS: Record<Period, number> = { "7d": 7, "30d": 30, "3mo": 92, "6mo": 183, "1y": 365, "2y": 730, all: Infinity };

/** Requested window clamped to what the provider supports; `clamped` tells the UI to show a notice. */
export function resolveLookback(period: Period, interval: Interval, marketType?: MarketType) {
  const requested = PERIOD_DAYS[period];
  const max = maxLookbackDays(interval, marketType);
  return { requestedDays: requested, days: Math.min(requested, max), maxDays: max, clamped: requested > max };
}
export const daysToSeconds = (d: number) => Math.ceil(d * DAY);

export class MarketDataError extends Error {
  constructor(message: string, public status: number, public symbol: string) { super(message); this.name = "MarketDataError"; }
}

export const marketErrorMessage = (asset: string) =>
  `Unable to load market data for ${asset || "this asset"} on the selected timeframe. Please try a shorter duration or verify the ticker symbol.`;
