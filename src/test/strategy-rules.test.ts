import { describe, expect, it } from "vitest";
import { stopPriceAt, targetPriceAt, type Candle, type Strategy } from "@/lib/strategy";

const c = (low: number, close: number, t: number): Candle => ({ time: t, open: close, high: close + 1, low, close, volume: 1 });
const base: Strategy = { name: "t", summary: "", entry: { logic: "all", conditions: [] }, exit: { logic: "all", conditions: [] } };

describe("stop loss placement", () => {
  const candles = [c(90, 100, 1), c(95, 101, 2), c(97, 102, 3), c(99, 104, 4)];

  it("puts the stop at the lowest low of the last N candles (swing low)", () => {
    expect(stopPriceAt(candles, 3, { ...base, stopLossSwingLookback: 2 }, 104)).toBe(95);
  });

  it("uses a percent stop when no swing rule is set", () => {
    expect(stopPriceAt(candles, 3, { ...base, stopLossPct: 1 }, 100)).toBeCloseTo(99);
  });
});

describe("short side brackets invert", () => {
  const candles = [c(90, 100, 1), c(95, 101, 2), c(97, 102, 3), c(99, 104, 4)];
  it("short percent stop sits above entry (SL -2% -> +2% rise)", () => {
    expect(stopPriceAt(candles, 3, { ...base, stopLossPct: 2 }, 100, "short")).toBeCloseTo(102);
  });
  it("short take profit +3% triggers on a 3% drop", () => {
    expect(targetPriceAt({ ...base, takeProfitPct: 3 }, 100, 102, "short")).toBeCloseTo(97);
  });
  it("short swing stop uses the highest high of last N candles", () => {
    expect(stopPriceAt(candles, 3, { ...base, stopLossSwingLookback: 2 }, 100, "short")).toBe(105);
  });
});

import { runBacktest as rb } from "@/lib/strategy";
import { getDateRange } from "@/lib/candles";
describe("risk model & date range", () => {
  it("1% risk stop-out loses exactly 1% and TP at RR 3 gains 3%", () => {
    const mk = (t: number, o: number, h: number, l: number, c: number) => ({ time: t, open: o, high: h, low: l, close: c, volume: 1 });
    const strat: any = { name: "x", summary: "", entry: { logic: "all", conditions: [{ left: { type: "PRICE" }, op: ">", right: { type: "VALUE", value: 0 } }] }, exit: { logic: "all", conditions: [] }, stopLossPoints: 1, riskRewardRatio: 3 };
    const loss = rb([mk(1, 100, 100, 100, 100), mk(2, 100, 100, 98, 99)], strat, 10000, undefined, { riskPct: 1 });
    expect(loss.trades[0]!.pnl).toBeCloseTo(-100);
    expect(loss.totalTrades).toBe(loss.trades.length);
    const win = rb([mk(1, 100, 100, 100, 100), mk(2, 100, 104, 100, 103)], strat, 10000, undefined, { riskPct: 1 });
    expect(win.trades[0]!.pnl).toBeCloseTo(300);
    expect(win.trades[0]!.rMultiple).toBeCloseTo(3);
  });
  it("computes start date from period", () => {
    const now = Date.UTC(2026, 0, 31);
    expect(getDateRange("30d", "1d", now).startDate).toBe(now / 1000 - 30 * 86400);
  });
});
