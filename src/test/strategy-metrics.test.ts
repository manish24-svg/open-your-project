import { describe, expect, it } from "vitest";
import { computeMetrics, type Trade } from "@/lib/strategy";

const trade = (pnlPct: number, reason: string): Trade => ({
  entryTime: 0, entryPrice: 100, exitTime: 1, exitPrice: 100,
  pnlPct, pnl: 0, reason, side: "long", rMultiple: 0,
});

describe("computeMetrics", () => {
  it("sums trade percentages algebraically (5 wins of +3%, 6 losses of -2% = +3%)", () => {
    const trades = [
      ...Array.from({ length: 5 }, () => trade(3, "Take profit")),
      ...Array.from({ length: 6 }, () => trade(-2, "Stop loss")),
    ];
    const m = computeMetrics(trades, 10000);
    expect(m.totalPnlPct).toBeCloseTo(3, 10);
    expect(m.totalPnl).toBeCloseTo(300, 10);
  });

  it("win rate counts take-profit exits over total trades", () => {
    const trades = [trade(3, "Take profit"), trade(2, "Exit signal"), trade(-2, "Stop loss"), trade(-1, "Stop loss")];
    expect(computeMetrics(trades, 10000).winRate).toBeCloseTo(25, 10);
  });

  it("win rate is 0 with no trades", () => {
    expect(computeMetrics([], 10000).winRate).toBe(0);
  });

  it("max drawdown is the worst peak-to-trough drop of the trade equity curve", () => {
    // balance: 10100 (peak) -> 10000 -> 9900 (trough) => (9900-10100)/10100 = -1.9801...%
    const trades = [trade(1, "Take profit"), trade(-1, "Stop loss"), trade(-1, "Stop loss")];
    expect(computeMetrics(trades, 10000).maxDrawdownPct).toBeCloseTo(-200 / 101, 6);
  });

  it("drawdown stays 0 when equity only rises", () => {
    expect(computeMetrics([trade(2, "Take profit"), trade(2, "Take profit")], 10000).maxDrawdownPct).toBe(0);
  });
});
