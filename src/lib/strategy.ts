import { z } from "zod";

export const operandSchema = z.object({
  type: z.enum([
    "PRICE", "OPEN", "HIGH", "LOW", "VOLUME", "VOLUME_SMA", "RSI", "SMA", "EMA", "MACD", "MACD_SIGNAL", "VALUE",
    "HIGHEST", "LOWEST", "ATR", "BB_UPPER", "BB_LOWER", "TRENDLINE_RES", "TRENDLINE_SUP", "BODY_PCT",
  ]),
  period: z.number().nullable().optional(),
  value: z.number().nullable().optional(),
});
export const conditionSchema = z.object({
  left: operandSchema,
  op: z.enum(["<", ">", "crosses_above", "crosses_below", "confirms_above", "confirms_below", "rejects_above", "rejects_below"]),
  right: operandSchema,
});
const ruleSchema = z.object({
  logic: z.enum(["all", "any"]).default("all"),
  conditions: z.array(conditionSchema).default([]),
});
export const strategySchema = z.object({
  name: z.string().default("Custom strategy"),
  summary: z.string().default(""),
  entry: ruleSchema,
  exit: ruleSchema,
  // Optional short side: Sell to Open on shortEntry, Buy to Cover on shortExit. Brackets invert automatically.
  shortEntry: ruleSchema.nullable().optional(),
  shortExit: ruleSchema.nullable().optional(),
  stopLossPct: z.number().nullable().optional(),
  takeProfitPct: z.number().nullable().optional(),
  stopLossPoints: z.number().nullable().optional(),
  takeProfitPoints: z.number().nullable().optional(),
  riskRewardRatio: z.number().positive().nullable().optional(),
  // Structural stop: SL at the lowest low of the last N closed candles before entry (swing low).
  stopLossSwingLookback: z.number().int().positive().nullable().optional(),
  asset: z.string().nullable().optional(),
  timeframe: z.string().nullable().optional(),
});

export type Operand = z.infer<typeof operandSchema>;
export type Condition = z.infer<typeof conditionSchema>;
export type Strategy = z.infer<typeof strategySchema>;

export interface Candle {
  time: number; // unix seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface Trade {
  entryTime: number;
  entryPrice: number;
  exitTime: number;
  exitPrice: number;
  pnlPct: number;
  pnl: number;
  reason: string;
  side: "long" | "short";
  // R-multiple: realised move divided by the initial stop distance (1R = the amount risked).
  rMultiple: number;
}

export interface BacktestOptions {
  // Fixed-fractional account risk: each trade risks this % of current equity at the stop.
  // When omitted, the full account is deployed per trade (used by live/paper position tracking).
  riskPct?: number | null;
}

export interface BacktestResult {
  trades: Trade[];
  totalTrades: number;
  startCapital: number;
  endCapital: number;
  totalPnl: number;
  totalPnlPct: number;
  buyHoldPct: number;
  winRate: number;
  maxDrawdownPct: number;
  equity: { time: number; value: number }[];
  openPosition: boolean;
  openEntry: { time: number; price: number; side: "long" | "short" } | null;
}

export function sma(v: number[], p: number) {
  const out: (number | null)[] = new Array(v.length).fill(null);
  let s = 0;
  for (let i = 0; i < v.length; i++) {
    s += v[i]!;
    if (i >= p) s -= v[i - p]!;
    if (i >= p - 1) out[i] = s / p;
  }
  return out;
}
export function ema(v: number[], p: number) {
  const out: (number | null)[] = new Array(v.length).fill(null);
  const k = 2 / (p + 1);
  let prev: number | null = null;
  for (let i = 0; i < v.length; i++) {
    if (i < p - 1) continue;
    if (prev === null) prev = v.slice(i - p + 1, i + 1).reduce((a, b) => a + b, 0) / p;
    else prev = v[i]! * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}
export function rsi(v: number[], p: number) {
  const out: (number | null)[] = new Array(v.length).fill(null);
  let g = 0, l = 0;
  for (let i = 1; i < v.length; i++) {
    const d = v[i]! - v[i - 1]!;
    const up = Math.max(d, 0), dn = Math.max(-d, 0);
    if (i <= p) {
      g += up; l += dn;
      if (i === p) { g /= p; l /= p; out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l); }
    } else {
      g = (g * (p - 1) + up) / p;
      l = (l * (p - 1) + dn) / p;
      out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
    }
  }
  return out;
}

type Cols = { o: number[]; h: number[]; l: number[]; c: number[]; v: number[] };
const colsOf = (cs: Candle[]): Cols => ({ o: cs.map((x) => x.open), h: cs.map((x) => x.high), l: cs.map((x) => x.low), c: cs.map((x) => x.close), v: cs.map((x) => x.volume) });

// Pivot highs/lows (left/right = 2 bars). A pivot at j is only known once bar j+2 has closed.
function pivots(vals: number[], high: boolean) {
  const out: number[] = [];
  for (let j = 2; j < vals.length - 2; j++) {
    const x = vals[j]!;
    const ok = high
      ? x >= vals[j - 1]! && x >= vals[j - 2]! && x > vals[j + 1]! && x > vals[j + 2]!
      : x <= vals[j - 1]! && x <= vals[j - 2]! && x < vals[j + 1]! && x < vals[j + 2]!;
    if (ok) out.push(j);
  }
  return out;
}

// Trendline through the last N confirmed pivots (least squares), projected to bar i. No look-ahead.
function trendline(vals: number[], touches: number, high: boolean) {
  const piv = pivots(vals, high);
  const out: (number | null)[] = new Array(vals.length).fill(null);
  const n = Math.max(2, touches);
  for (let i = 0; i < vals.length; i++) {
    const known = piv.filter((j) => j + 2 <= i - 1);
    if (known.length < n) continue;
    const pts = known.slice(-n);
    const mx = pts.reduce((a, j) => a + j, 0) / n, my = pts.reduce((a, j) => a + vals[j]!, 0) / n;
    let num = 0, den = 0;
    for (const j of pts) { num += (j - mx) * (vals[j]! - my); den += (j - mx) ** 2; }
    const slope = den ? num / den : 0;
    out[i] = my + slope * (i - mx);
  }
  return out;
}

function series(op: Operand, d: Cols, cache: Map<string, (number | null)[]>) {
  const closes = d.c;
  const p = Math.max(1, Math.round(op.period ?? (op.type === "RSI" || op.type === "ATR" ? 14 : op.type.startsWith("TRENDLINE") ? 3 : 20)));
  const key = `${op.type}:${p}:${op.value}`;
  if (cache.has(key)) return cache.get(key)!;
  let s: (number | null)[];
  switch (op.type) {
    case "PRICE": s = closes; break;
    case "OPEN": s = d.o; break;
    case "HIGH": s = d.h; break;
    case "LOW": s = d.l; break;
    case "VOLUME": s = d.v; break;
    case "VOLUME_SMA": s = sma(d.v, p); break;
    case "VALUE": s = closes.map(() => op.value ?? 0); break;
    case "RSI": s = rsi(closes, p); break;
    case "SMA": s = sma(closes, p); break;
    case "EMA": s = ema(closes, p); break;
    case "HIGHEST": s = closes.map((_, i) => (i < p ? null : Math.max(...d.h.slice(i - p, i)))); break;
    case "LOWEST": s = closes.map((_, i) => (i < p ? null : Math.min(...d.l.slice(i - p, i)))); break;
    case "ATR": {
      const tr = closes.map((_, i) => (i === 0 ? d.h[0]! - d.l[0]! : Math.max(d.h[i]! - d.l[i]!, Math.abs(d.h[i]! - closes[i - 1]!), Math.abs(d.l[i]! - closes[i - 1]!))));
      s = sma(tr, p); break;
    }
    case "BB_UPPER":
    case "BB_LOWER": {
      const m = sma(closes, p), k = op.value ?? 2;
      s = closes.map((_, i) => {
        if (m[i] == null) return null;
        const w = closes.slice(i - p + 1, i + 1), sd = Math.sqrt(w.reduce((a, x) => a + (x - m[i]!) ** 2, 0) / p);
        return op.type === "BB_UPPER" ? m[i]! + k * sd : m[i]! - k * sd;
      });
      break;
    }
    case "TRENDLINE_RES": s = trendline(d.h, p, true); break;
    case "TRENDLINE_SUP": s = trendline(d.l, p, false); break;
    case "BODY_PCT": s = closes.map((c, i) => { const r = d.h[i]! - d.l[i]!; return r ? (Math.abs(c - d.o[i]!) / r) * 100 : 0; }); break;
    case "MACD":
    case "MACD_SIGNAL": {
      const f = ema(closes, 12), sl = ema(closes, 26);
      const macd = closes.map((_, i) => (f[i] != null && sl[i] != null ? f[i]! - sl[i]! : null));
      if (op.type === "MACD") { s = macd; break; }
      const start = macd.findIndex((x) => x != null);
      const sig = ema(macd.slice(start).map((x) => x ?? 0), 9);
      s = closes.map((_, i) => (i < start ? null : sig[i - start] ?? null));
      break;
    }
  }
  cache.set(key, s);
  return s;
}

function check(c: Condition, i: number, d: Cols, cache: Map<string, (number | null)[]>) {
  const L = series(c.left, d, cache), R = series(c.right, d, cache);
  const l = L[i], r = R[i];
  if (l == null || r == null) return false;
  if (c.op === "<") return l < r;
  if (c.op === ">") return l > r;
  if (i === 0) return false;
  const lp = L[i - 1], rp = R[i - 1];
  if (lp == null || rp == null) return false;
  if (c.op === "crosses_above") return lp <= rp && l > r;
  if (c.op === "crosses_below") return lp >= rp && l < r;
  // Two-candle confirmation: candle[n-1] breaches the boundary, candle[n] CLOSE validates it.
  const close = d.c[i]!;
  if (c.op === "confirms_above") return lp > rp && close > r;   // breakout held above
  if (c.op === "confirms_below") return lp < rp && close < r;   // breakdown held below
  if (c.op === "rejects_above") return lp > rp && close < r;    // poked above, closed back inside
  if (c.op === "rejects_below") return lp < rp && close > r;    // poked below, closed back inside
  return false;
}

function rule(r: Strategy["entry"], i: number, d: Cols, cache: Map<string, (number | null)[]>) {
  if (!r.conditions.length) return false;
  const res = r.conditions.map((c) => check(c, i, d, cache));
  return r.logic === "any" ? res.some(Boolean) : res.every(Boolean);
}

// Absolute stop-loss price for an entry at bar i. Shared by backtests, paper and live sizing.
// Long: stop below entry (swing low). Short: stop above entry (swing high).
export function stopPriceAt(candles: Candle[], i: number, s: Strategy, entry: number, side: "long" | "short" = "long"): number {
  const dir = side === "long" ? 1 : -1;
  if (s.stopLossSwingLookback) {
    const n = s.stopLossSwingLookback, from = Math.max(0, i - n);
    const win = candles.slice(from, i + 1);
    const sw = side === "long" ? Math.min(...win.map((c) => c.low)) : Math.max(...win.map((c) => c.high));
    if ((entry - sw) * dir > 0) return sw;
  }
  if (s.stopLossPoints) return entry - dir * Math.abs(s.stopLossPoints);
  return entry * (1 - dir * Math.abs(s.stopLossPct ?? 2) / 100);
}

// Absolute take-profit price (0 = none). RR uses the stop distance; otherwise points/pct, inverted for shorts.
export function targetPriceAt(s: Strategy, entry: number, sl: number, side: "long" | "short" = "long"): number {
  const dir = side === "long" ? 1 : -1;
  if (s.takeProfitPoints) return entry + dir * Math.abs(s.takeProfitPoints);
  if (s.takeProfitPct) return entry * (1 + dir * Math.abs(s.takeProfitPct) / 100);
  if (s.riskRewardRatio) return entry + (entry - sl) * s.riskRewardRatio;
  return 0;
}

// All headline metrics are derived from the executed trades array only — no separate
// static accumulators, no fallbacks. Given the same trades, the numbers are exact.
export interface TradeMetrics {
  totalPnlPct: number;   // algebraic sum of every trade's pnlPct
  totalPnl: number;      // startCapital * totalPnlPct / 100
  winRate: number;       // (take-profit exits / total trades) * 100
  maxDrawdownPct: number; // worst peak-to-trough drop of the per-trade equity curve (negative)
  wins: number;
}

export function computeMetrics(trades: Trade[], startCapital: number): TradeMetrics {
  const totalPnlPct = trades.reduce((sum, t) => sum + t.pnlPct, 0);
  const wins = trades.filter((t) => t.reason === "Take profit").length;
  // Peak-to-trough over the cumulative balance after each closed trade.
  let balance = startCapital, peak = startCapital, maxDd = 0;
  for (const t of trades) {
    balance += startCapital * (t.pnlPct / 100);
    peak = Math.max(peak, balance);
    maxDd = Math.min(maxDd, ((balance - peak) / peak) * 100);
  }
  return {
    totalPnlPct,
    totalPnl: startCapital * (totalPnlPct / 100),
    winRate: trades.length ? (wins / trades.length) * 100 : 0,
    maxDrawdownPct: maxDd,
    wins,
  };
}

/** Zeroed metrics: used when data is missing or failed, never a simulated fallback. */
export function emptyBacktestResult(startCapital = 10000): BacktestResult {
  return { trades: [], totalTrades: 0, startCapital, endCapital: startCapital, totalPnl: 0, totalPnlPct: 0, buyHoldPct: 0, winRate: 0, maxDrawdownPct: 0, equity: [], openPosition: false } as unknown as BacktestResult;
}

const isVerifiedCandle = (c: Candle) =>
  c != null && Number.isFinite(c.time) && [c.open, c.high, c.low, c.close].every((v) => Number.isFinite(v) && v > 0);

export function runBacktest(candles: Candle[], s: Strategy, startCapital = 10000, tradeFrom?: number, opts: BacktestOptions = {}): BacktestResult {
  const riskPct = opts.riskPct && opts.riskPct > 0 ? opts.riskPct : null;
  // Only a verified, non-empty candle array is ever executed; otherwise return a zero result.
  if (!Array.isArray(candles) || candles.length === 0 || !candles.every(isVerifiedCandle)) return emptyBacktestResult(startCapital);
  const d = colsOf(candles);
  const closes = d.c;
  const cache = new Map<string, (number | null)[]>();
  const trades: Trade[] = [];
  const equity: { time: number; value: number }[] = [];
  let cash = startCapital, units = 0, side: "long" | "short" = "long", entryPrice = 0, entryTime = 0, slPrice = 0, tpPrice = 0;
  const hasShort = !!s.shortEntry?.conditions.length;
  // Risk mode keeps equity in cash and marks the open position as Position Size * price move.
  const value = (px: number) => (units === 0 ? cash
    : riskPct ? cash + units * (px - entryPrice) * (side === "long" ? 1 : -1)
    : side === "long" ? units * px : cash + units * (entryPrice - px));

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i]!;
    if (units > 0) {
      const dir = side === "long" ? 1 : -1;
      let reason = "", exitPx = c.close;
      const slHit = side === "long" ? c.low <= slPrice : c.high >= slPrice;
      const tpHit = tpPrice > 0 && (side === "long" ? c.high >= tpPrice : c.low <= tpPrice);
      if (slHit) { reason = "Stop loss"; exitPx = slPrice; }
      else if (tpHit) { reason = "Take profit"; exitPx = tpPrice; }
      // Position lock (is_position_active): while in a trade, entry/reverse scanning is frozen and only the
      // protective/target brackets close it. Exit rules run only when no take-profit bracket exists.
      else if (tpPrice <= 0 && (side === "long" ? rule(s.exit, i, d, cache) : (s.shortExit ? rule(s.shortExit, i, d, cache) : false))) reason = "Exit signal";
      if (reason) {
        const v = value(exitPx);
        const pnlPct = ((exitPx - entryPrice) / entryPrice) * 100 * dir;
        const riskDist = Math.abs(entryPrice - slPrice);
        const rMultiple = riskDist > 0 ? ((exitPx - entryPrice) * dir) / riskDist : 0;
        const pnl = riskPct ? v - cash : v - (side === "long" ? units * entryPrice : cash);
        trades.push({ entryTime, entryPrice, exitTime: c.time, exitPrice: exitPx, pnlPct, pnl, reason, side, rMultiple });
        cash = v; units = 0;
      }
    }
    if (units === 0 && (tradeFrom == null || c.time >= tradeFrom)) {
      const goLong = rule(s.entry, i, d, cache);
      const goShort = !goLong && hasShort && rule(s.shortEntry!, i, d, cache);
      if (goLong || goShort) {
        side = goLong ? "long" : "short";
        entryPrice = c.close; entryTime = c.time;
        slPrice = stopPriceAt(candles, i, s, c.close, side);
        tpPrice = targetPriceAt(s, c.close, slPrice, side);
        if (riskPct) {
          // Position Size = (equity * risk%) / stop distance, capped at 1x equity notional.
          const dist = Math.abs(c.close - slPrice);
          units = dist > 0 ? Math.min((cash * riskPct) / 100 / dist, cash / c.close) : 0;
        } else {
          units = cash / c.close;
          if (side === "long") cash = 0;
        }
      }
    }
    const v = value(c.close);
    equity.push({ time: c.time, value: v });
  }
  const endCapital = equity.at(-1)?.value ?? startCapital;
  const m = computeMetrics(trades, startCapital);
  return {
    trades, totalTrades: trades.length, startCapital, endCapital,
    totalPnl: m.totalPnl,
    totalPnlPct: m.totalPnlPct,
    buyHoldPct: closes.length ? (closes.at(-1)! / closes[0]! - 1) * 100 : 0,
    winRate: m.winRate,
    maxDrawdownPct: m.maxDrawdownPct, equity, openPosition: units > 0,
    openEntry: units > 0 ? { time: entryTime, price: entryPrice, side } : null,
  };
}

export function describeOperand(o: Operand) {
  if (o.type === "VALUE") return String(o.value ?? 0);
  if (o.type === "PRICE") return "Close";
  if (["OPEN", "HIGH", "LOW", "VOLUME"].includes(o.type)) return o.type[0] + o.type.slice(1).toLowerCase();
  if (o.type === "TRENDLINE_RES") return `Resistance trendline (${o.period ?? 3} touches)`;
  if (o.type === "TRENDLINE_SUP") return `Support trendline (${o.period ?? 3} touches)`;
  if (o.type === "HIGHEST") return `Highest high(${o.period ?? 20})`;
  if (o.type === "LOWEST") return `Lowest low(${o.period ?? 20})`;
  if (o.type === "BODY_PCT") return "Candle body %";
  if (o.type === "VOLUME_SMA") return `Avg volume(${o.period ?? 20})`;
  if (o.type === "MACD" || o.type === "MACD_SIGNAL") return o.type === "MACD" ? "MACD" : "MACD Signal";
  return `${o.type}(${o.period ?? (o.type === "RSI" ? 14 : 20)})`;
}
export function describeCondition(c: Condition) {
  const op = { "<": "<", ">": ">", crosses_above: "crosses above", crosses_below: "crosses below", confirms_above: "breaks above (2-candle confirmed)", confirms_below: "breaks below (2-candle confirmed)", rejects_above: "rejected above (closed back inside)", rejects_below: "rejected below (closed back inside)" }[c.op];
  return `${describeOperand(c.left)} ${op} ${describeOperand(c.right)}`;
}
