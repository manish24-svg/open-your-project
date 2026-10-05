import { describe, expect, it, vi } from "vitest";
import { effectiveHistoryDays, getCandles } from "@/lib/candles";

describe("historical candle intervals", () => {
  it("limits short-interval history instead of switching to hourly candles", () => {
    expect(effectiveHistoryDays("5m", "2y")).toBe(60);
    expect(effectiveHistoryDays("15m", "1y")).toBe(60);
    expect(effectiveHistoryDays("1d", "2y")).toBe(730);
  });

  it("requests the selected interval even when the requested range is larger than available", async () => {
    const original = globalThis.fetch;
    const mock = vi.fn(async (_url: string) => new Response(JSON.stringify({ chart: { result: [{ timestamp: [1], indicators: { quote: [{ open: [10], high: [11], low: [9], close: [10], volume: [1] }] } }] } }), { status: 200 }));
    globalThis.fetch = mock as unknown as typeof fetch;
    try {
      await getCandles("AAPL", "5m", undefined, "2y");
      const url = new URL(mock.mock.calls[0]?.[0] ?? "https://invalid.example");
      expect(url.searchParams.get("interval")).toBe("5m");
      const start = Number(url.searchParams.get("period1"));
      const end = Number(url.searchParams.get("period2"));
      expect(end - start).toBe(60 * 86400);
    } finally { globalThis.fetch = original; }
  });
});