import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Activity, Brain, Loader2, Newspaper, ScanLine } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CandleChart } from "@/components/CandleChart";
import { fetchCandles } from "@/lib/trading.functions";
import { runChartAnalysis } from "@/lib/analysis.functions";
import { ema, rsi, sma, type Candle } from "@/lib/strategy";

export const Route = createFileRoute("/_authenticated/analyze")({
  head: () => ({
    meta: [
      { title: "Chart Analyze — AI Market Intelligence | Quantprompt" },
      { name: "description", content: "Live candlestick charts with a 3-in-1 AI report: technicals, news sentiment and a final market verdict." },
      { property: "og:title", content: "Chart Analyze — AI Market Intelligence | Quantprompt" },
      { property: "og:description", content: "Technical gauge, news impact and AI verdict for crypto, gold, forex and NIFTY50." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: AnalyzePage,
});

const ASSETS = [
  { id: "BTC/USD", symbol: "BTC-USD", news: "crypto", kw: "bitcoin|btc|crypto" },
  { id: "ETH/USD", symbol: "ETH-USD", news: "crypto", kw: "ether|eth\\b|crypto" },
  { id: "GOLD", symbol: "GC=F", news: "metals", kw: "gold|bullion|xau" },
  { id: "EUR/USD", symbol: "EURUSD=X", news: "forex", kw: "euro|eur|ecb|dollar|fed" },
  { id: "NIFTY50", symbol: "^NSEI", news: "forex", kw: "india|rupee|rbi|nifty|sensex|asia" },
] as const;
const TFS = ["5m", "15m", "1h", "4h", "1d"] as const;
type TF = (typeof TFS)[number];

function to4h(c: Candle[]): Candle[] {
  const out: Candle[] = [];
  for (const k of c) {
    const b = Math.floor(k.time / 14400) * 14400;
    const last = out.at(-1);
    if (last && last.time === b) {
      last.high = Math.max(last.high, k.high); last.low = Math.min(last.low, k.low); last.close = k.close; last.volume += k.volume;
    } else out.push({ ...k, time: b });
  }
  return out;
}

function technicals(c: Candle[]) {
  const cl = c.map((x) => x.close);
  const n = cl.length - 1;
  const price = cl[n] ?? 0;
  const r = rsi(cl, 14)[n] ?? 50;
  const e12 = ema(cl, 12), e26 = ema(cl, 26);
  const macd = cl.map((_, i) => (e12[i] != null && e26[i] != null ? e12[i]! - e26[i]! : 0));
  const sig = ema(macd, 9);
  const m = macd[n] ?? 0, s = sig[n] ?? 0;
  const s20 = sma(cl, 20)[n] ?? price, s50 = sma(cl, 50)[n] ?? price, e200 = ema(cl, 200)[n] ?? null;
  const signals = [
    { name: "RSI (14)", value: r.toFixed(1), score: r < 30 ? 1 : r > 70 ? -1 : r > 55 ? 0.5 : r < 45 ? -0.5 : 0 },
    { name: "MACD (12,26,9)", value: (m - s).toFixed(4), score: m > s ? 1 : -1 },
    { name: "Price vs SMA 20", value: s20.toFixed(2), score: price > s20 ? 1 : -1 },
    { name: "Price vs SMA 50", value: s50.toFixed(2), score: price > s50 ? 1 : -1 },
    { name: "SMA 20 vs SMA 50", value: s20 > s50 ? "Golden" : "Death", score: s20 > s50 ? 1 : -1 },
    ...(e200 != null ? [{ name: "Price vs EMA 200", value: e200.toFixed(2), score: price > e200 ? 1 : -1 }] : []),
  ];
  const score = signals.reduce((a, b) => a + b.score, 0) / signals.length; // -1..1
  const label = score > 0.5 ? "Strong Buy" : score > 0.15 ? "Buy" : score < -0.5 ? "Strong Sell" : score < -0.15 ? "Sell" : "Neutral";
  return { price, signals, score, label };
}

const tone = (v: string) => (/buy|bull/i.test(v) ? "text-bull" : /sell|bear/i.test(v) ? "text-bear" : "text-muted-foreground");

function Gauge({ score, label }: { score: number; label: string }) {
  const pct = ((score + 1) / 2) * 100;
  return (
    <div>
      <div className="relative h-2.5 rounded-full bg-gradient-to-r from-bear via-muted to-bull">
        <div className="absolute -top-1 h-4.5 w-1.5 -translate-x-1/2 rounded-full bg-foreground shadow" style={{ left: `${pct}%` }} />
      </div>
      <div className="mt-1.5 flex justify-between text-[10px] uppercase tracking-wider text-muted-foreground">
        <span>Strong Sell</span><span>Neutral</span><span>Strong Buy</span>
      </div>
      <div className={`mt-3 text-2xl font-semibold ${tone(label)}`}>{label}</div>
    </div>
  );
}

function Panel({ icon: Icon, title, children }: { icon: typeof Activity; title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-border/60 bg-card p-5">
      <div className="mb-4 flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-muted-foreground"><Icon className="h-4 w-4 text-primary" />{title}</div>
      {children}
    </section>
  );
}

function AnalyzePage() {
  const load = useServerFn(fetchCandles);
  const run = useServerFn(runChartAnalysis);
  const [assetId, setAssetId] = useState<string>("BTC/USD");
  const [tf, setTf] = useState<TF>("1h");
  const asset = ASSETS.find((a) => a.id === assetId)!;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [report, setReport] = useState<Awaited<ReturnType<typeof runChartAnalysis>> & { key: string } | null>(null);

  const q = useQuery({
    queryKey: ["analyze-candles", asset.symbol, tf],
    queryFn: async () => {
      const c = await load({ data: { symbol: asset.symbol, interval: tf === "4h" ? "1h" : tf, ...(tf === "4h" ? { range: "3mo" as const } : {}) } });
      return tf === "4h" ? to4h(c) : c;
    },
    refetchInterval: tf === "1d" ? 60_000 : 15_000,
    placeholderData: keepPreviousData,
    retry: 2,
  });
  const candles = q.data ?? [];
  const tech = useMemo(() => (candles.length > 30 ? technicals(candles) : null), [candles]);
  const key = `${assetId}-${tf}`;
  const rep = report?.key === key ? report : null;

  async function analyze() {
    if (!tech) return;
    setBusy(true); setErr("");
    try {
      const t: Record<string, string | number> = { price: tech.price, gauge: tech.label, gaugeScore: +tech.score.toFixed(2) };
      tech.signals.forEach((s) => (t[s.name] = s.value));
      const r = await run({ data: { asset: asset.id, keywords: asset.kw, newsCategory: asset.news, timeframe: tf, technical: t } });
      setReport({ ...r, key });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Analysis failed");
    } finally { setBusy(false); }
  }

  return (
    <div className="mx-auto grid max-w-[1500px] gap-5 px-5 py-6 lg:grid-cols-[280px_1fr]">
      <aside className="h-fit space-y-5 rounded-xl border border-border/60 bg-card p-5 lg:sticky lg:top-20">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-semibold"><ScanLine className="h-5 w-5 text-primary" />Chart Analyze</h1>
          <p className="mt-1 text-xs text-muted-foreground">Technicals + live news, fused by AI.</p>
        </div>
        <label className="block space-y-1.5">
          <span className="text-xs text-muted-foreground">Asset</span>
          <Select value={assetId} onValueChange={setAssetId}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>{ASSETS.map((a) => <SelectItem key={a.id} value={a.id}>{a.id}</SelectItem>)}</SelectContent>
          </Select>
        </label>
        <label className="block space-y-1.5">
          <span className="text-xs text-muted-foreground">Timeframe</span>
          <Select value={tf} onValueChange={(v) => setTf(v as TF)}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>{TFS.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}</SelectContent>
          </Select>
        </label>
        <Button className="h-auto w-full whitespace-normal py-3" onClick={analyze} disabled={busy || !tech}>
          {busy ? <Loader2 className="animate-spin" /> : <Brain />}Run Multi-Dimensional AI Analysis
        </Button>
        {err && <p className="text-xs text-destructive">{err}</p>}
        {tech && (
          <div className="num border-t border-border/60 pt-4 text-xs text-muted-foreground">
            Last price <span className="ml-1 text-base text-foreground">{tech.price.toFixed(tech.price < 10 ? 5 : 2)}</span>
          </div>
        )}
      </aside>

      <main className="min-w-0 space-y-5">
        <section className="rounded-xl border border-border/60 bg-card p-3">
          <div className="flex items-center justify-between px-2 pb-2 text-sm">
            <span className="font-medium">{asset.id} · {tf}</span>
            <span className="num flex items-center gap-2 text-xs text-muted-foreground"><span className="h-2 w-2 animate-pulse rounded-full bg-bull" />Live</span>
          </div>
          <div className="h-[420px]">
            {q.isError && !candles.length ? (
              <div className="grid h-full place-items-center text-sm text-muted-foreground">Could not load chart data. Retrying…</div>
            ) : (
              <CandleChart candles={candles} trades={[]} fitKey={key} intraday={tf !== "1d"} />
            )}
          </div>
        </section>

        <div className="grid gap-5 xl:grid-cols-3">
          <Panel icon={Activity} title="1 · Technical Analysis">
            {tech ? (
              <>
                <Gauge score={tech.score} label={tech.label} />
                <ul className="num mt-4 space-y-1.5 text-xs">
                  {tech.signals.map((s) => (
                    <li key={s.name} className="flex justify-between gap-2">
                      <span className="text-muted-foreground">{s.name}</span>
                      <span className={s.score > 0 ? "text-bull" : s.score < 0 ? "text-bear" : ""}>{s.value} · {s.score > 0 ? "Buy" : s.score < 0 ? "Sell" : "Neutral"}</span>
                    </li>
                  ))}
                </ul>
              </>
            ) : <p className="text-sm text-muted-foreground">Loading chart data…</p>}
          </Panel>

          <Panel icon={Newspaper} title="2 · News Sentiment Impact">
            {rep ? (
              <>
                <div className={`text-2xl font-semibold ${tone(rep.sentiment.label)}`}>{rep.sentiment.label} <span className="num text-sm text-muted-foreground">({rep.sentiment.score > 0 ? "+" : ""}{Math.round(rep.sentiment.score)})</span></div>
                <p className="mt-2 text-sm text-muted-foreground">{rep.sentiment.summary}</p>
                {rep.sentiment.drivers.length > 0 && (
                  <ul className="mt-3 space-y-2 text-xs">
                    {rep.sentiment.drivers.map((d, i) => (
                      <li key={i} className="flex gap-2"><span className={`shrink-0 font-medium ${tone(d.effect)}`}>{d.effect}</span><span>{d.headline}</span></li>
                    ))}
                  </ul>
                )}
                {rep.newsNote && <p className="mt-3 text-xs text-muted-foreground">Live news not available: {rep.newsNote}</p>}
              </>
            ) : <p className="text-sm text-muted-foreground">Run the analysis to see how live news is moving {asset.id}.</p>}
          </Panel>

          <Panel icon={Brain} title="3 · AI Final Verdict">
            {rep ? (
              <>
                <div className="flex items-baseline justify-between">
                  <span className={`text-2xl font-semibold ${tone(rep.verdict.direction)}`}>{rep.verdict.direction}</span>
                  <span className="num text-xs text-muted-foreground">{Math.round(rep.verdict.confidence)}% confidence</span>
                </div>
                <div className="mt-2 h-1.5 rounded-full bg-muted"><div className="h-full rounded-full bg-primary" style={{ width: `${rep.verdict.confidence}%` }} /></div>
                <p className="mt-3 text-sm">{rep.verdict.summary}</p>
                <div className="num mt-3 grid grid-cols-2 gap-2 text-xs">
                  <div className="rounded-md bg-secondary p-2"><div className="text-muted-foreground">Support</div><div className="text-bull">{rep.verdict.keyLevels.support}</div></div>
                  <div className="rounded-md bg-secondary p-2"><div className="text-muted-foreground">Resistance</div><div className="text-bear">{rep.verdict.keyLevels.resistance}</div></div>
                </div>
                {rep.verdict.action && <p className="mt-3 rounded-md border border-primary/40 bg-primary/10 p-2 text-xs">{rep.verdict.action}</p>}
              </>
            ) : <p className="text-sm text-muted-foreground">Your executive summary will appear here.</p>}
          </Panel>
        </div>
      </main>
    </div>
  );
}
