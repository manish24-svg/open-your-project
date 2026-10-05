import { useEffect, useRef } from "react";
import type { Candle, Trade } from "@/lib/strategy";

type ExecutionMark = { time: number; price: number; kind: "buy" | "sell" | "stop" | "target" };

// Series primitives draw in price/time coordinates, unlike built-in bar markers (which sit above/below candles).
class ExecutionMarks {
  private attachedApi: { chart: any; series: any; requestUpdate: () => void } | null = null;
  private marks: ExecutionMark[] = [];
  constructor(private colors: { up: string; down: string }) {}
  attached(api: { chart: any; series: any; requestUpdate: () => void }) { this.attachedApi = api; }
  detached() { this.attachedApi = null; }
  setMarks(marks: ExecutionMark[]) { this.marks = marks; this.attachedApi?.requestUpdate(); }
  paneViews() {
    return [{ zOrder: () => "top" as const, renderer: () => ({ draw: (target: any) => {
      const api = this.attachedApi;
      if (!api) return;
      target.useMediaCoordinateSpace(({ context: ctx }: { context: CanvasRenderingContext2D }) => {
        for (const mark of this.marks) {
          const x = api.chart.timeScale().timeToCoordinate(mark.time);
          const y = api.series.priceToCoordinate(mark.price);
          if (x == null || y == null) continue;
          ctx.fillStyle = mark.kind === "buy" || mark.kind === "target" ? this.colors.up : this.colors.down;
          ctx.beginPath();
          if (mark.kind === "buy" || mark.kind === "sell") {
            ctx.arc(x, y, 3.5, 0, Math.PI * 2);
          } else if (mark.kind === "stop") {
            // Tip touches the exact stop price.
            ctx.moveTo(x, y); ctx.lineTo(x - 4, y - 7); ctx.lineTo(x + 4, y - 7);
          } else {
            // Tip touches the exact target price.
            ctx.moveTo(x, y); ctx.lineTo(x - 4, y + 7); ctx.lineTo(x + 4, y + 7);
          }
          ctx.closePath(); ctx.fill();
        }
      });
    } }) }];
  }
}

function cssVar(name: string) {
  const el = document.createElement("div");
  el.style.color = `var(${name})`;
  document.body.appendChild(el);
  const c = getComputedStyle(el).color;
  el.remove();
  const cv = document.createElement("canvas");
  cv.width = cv.height = 1;
  const ctx = cv.getContext("2d")!;
  ctx.fillStyle = c;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return [r ?? 0, g ?? 0, b ?? 0] as const;
}
const rgb = (c: readonly number[], a = 1) => `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${a})`;

interface Props {
  candles: Candle[];
  trades: Trade[];
  open?: { time: number; price: number; side?: "long" | "short" } | null;
  liveFrom?: number | null; // bars at/after this time are paper-trading bars
  fitKey?: string;
  intraday?: boolean;
}

export function CandleChart({ candles, trades, open, liveFrom, fitKey, intraday }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const api = useRef<any>(null);
  const fitted = useRef<string | null>(null);

  useEffect(() => {
    let disposed = false;
    import("lightweight-charts").then((lw) => {
      if (disposed || !ref.current) return;
      const up = cssVar("--bull"), down = cssVar("--bear"), fg = cssVar("--muted-foreground"), grid = cssVar("--grid"), pri = cssVar("--primary");
      const chart = lw.createChart(ref.current, {
        autoSize: true,
        layout: { background: { type: lw.ColorType.Solid, color: "transparent" }, textColor: rgb(fg), fontFamily: "JetBrains Mono, monospace" },
        grid: { vertLines: { color: rgb(grid) }, horzLines: { color: rgb(grid) } },
        rightPriceScale: { borderVisible: false },
        timeScale: { borderVisible: false },
        crosshair: { mode: 0 },
        localization: { locale: "en-US" },
      });
      const series = chart.addSeries(lw.CandlestickSeries, { upColor: rgb(up), downColor: rgb(down), borderVisible: false, wickUpColor: rgb(up), wickDownColor: rgb(down) });
      const vol = chart.addSeries(lw.HistogramSeries, { priceScaleId: "vol", priceFormat: { type: "volume" } });
      chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.85, bottom: 0 } });
      const marks = new ExecutionMarks({ up: rgb(up), down: rgb(down) });
      series.attachPrimitive(marks);
      api.current = { chart, series, vol, marks, up, down, pri, lineRefs: [] as any[] };
      setTimeout(() => api.current?.render?.(), 0);
    });
    return () => { disposed = true; api.current?.chart.remove(); api.current = null; };
  }, []);

  useEffect(() => {
    const render = () => {
      const a = api.current;
      if (!a) return;
      const { series, vol, marks, up, down, pri } = a;
      series.setData(candles.map((c) => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close })));
      vol.setData(candles.map((c) => ({ time: c.time, value: c.volume, color: rgb(c.close >= c.open ? up : down, 0.25) })));
      const isLive = (t: number) => liveFrom != null && t >= liveFrom;
      const m: ExecutionMark[] = [];
      for (const t of trades) {
        m.push({ time: t.entryTime, price: t.entryPrice, kind: t.side === "short" ? "sell" : "buy" });
        if (t.reason === "Stop loss" || t.reason === "Take profit") {
          m.push({ time: t.exitTime, price: t.exitPrice, kind: t.reason === "Stop loss" ? "stop" : "target" });
        }
      }
      if (open) m.push({ time: open.time, price: open.price, kind: open.side === "short" ? "sell" : "buy" });
      marks.setMarks(m);
      a.lineRefs.forEach((l: any) => series.removePriceLine(l));
      a.lineRefs = open ? [series.createPriceLine({ price: open.price, color: rgb(pri), lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: isLive(open.time) ? "Paper entry" : "Entry" })] : [];
      a.chart.applyOptions({ timeScale: { timeVisible: !!intraday, secondsVisible: false } });
      const key = fitKey ?? String(candles[0]?.time ?? 0);
      if (fitted.current !== key) { a.chart.timeScale().fitContent(); fitted.current = key; }
    };
    if (api.current) { api.current.render = render; render(); return undefined; }
    else {
      const id = setInterval(() => { if (api.current) { api.current.render = render; render(); clearInterval(id); } }, 50);
      return () => clearInterval(id);
    }
  }, [candles, trades, open, liveFrom, fitKey, intraday]);

  return <div ref={ref} className="h-[440px] w-full" />;
}
