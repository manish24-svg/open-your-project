import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  Loader2, ArrowUpRight, ArrowDownRight, FileText, Bookmark, Radio, Trash2, Send, Bell, Save, Play, Plus, Bot, CornerDownLeft,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { CandleChart } from "@/components/CandleChart";
import { fetchCandles } from "@/lib/trading.functions";
import { cacheKey, cleanCandles, isRateLimit, RATE_LIMIT_MESSAGE, RateLimitError, readCache, writeCache } from "@/lib/candle-cache";

// Cached datasets are reused for 60s; live polling also runs at this pace to stay under provider limits.
const CACHE_MS = 60_000;
import { PERIODS, effectiveHistoryDays, getDateRange, type Period } from "@/lib/candles";
import { strategyAgentTurn } from "@/lib/agent.functions";
import { sendTelegram } from "@/lib/telegram.functions";
import { deltaStatus, saveDeltaKeys, deleteDeltaKeys } from "@/lib/delta.functions";
import { useCloudSettings, useCloudStrategies } from "@/lib/cloud-store";
import { supabase } from "@/integrations/supabase/client";
import { Slider } from "@/components/ui/slider";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ShieldAlert, CheckCircle2, Copy, Check, PlugZap } from "lucide-react";

// Fixed gateway IP all Delta orders leave from — users whitelist this once in Delta.
const GATEWAY_IP = "31.59.20.176";
import { describeCondition, emptyBacktestResult, runBacktest, type BacktestResult, type Candle, type Strategy } from "@/lib/strategy";
import { marketErrorMessage } from "@/lib/market";
import { weeklyGrowth, type SavedStrategy, type Settings, type StrategyStatus } from "@/lib/store";

export const Route = createFileRoute("/_authenticated/strategy")({
  head: () => ({
    meta: [
      { title: "Strategy Builder & Backtester — Quantprompt" },
      { name: "description", content: "Write trading strategies in English or Hinglish, backtest on real data, paper trade live and get Telegram alerts." },
      { property: "og:title", content: "Strategy Builder & Backtester — Quantprompt" },
      { property: "og:description", content: "Plain-language strategies, AI-parsed rules, candlestick backtests and paper trading." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: StrategyPage,
});

const EXAMPLES = [
  "Buy when RSI is below 30, sell when RSI is above 70",
  "Jab 20 EMA 50 SMA ke upar cross kare tab kharido, neeche cross kare to becho. 8% stop loss.",
  "Buy when MACD crosses above its signal line, take profit at 15%",
];
const SYMBOLS = ["AAPL", "TSLA", "NVDA", "BTC-USD", "ETH-USD", "GC=F", "EURUSD=X"];
const TFS = ["5m", "15m", "1h", "4h", "1d"] as const;
type TF = (typeof TFS)[number];
const asTf = (r: string): TF => ((TFS as readonly string[]).includes(r) ? (r as TF) : "1d");
type Msg = { role: "ai" | "user"; text: string };
type Locked = { asset: string | null; timeframe: string | null; validation: string | null; trigger: string | null; stopLoss: string | null; target: string | null };
const LOCK_LABELS: [keyof Locked, string][] = [["asset", "Asset"], ["timeframe", "Timeframe"], ["validation", "Validation"], ["trigger", "Trigger"], ["stopLoss", "Stop loss"], ["target", "Target"]];

const op = (type: any, period: number | null = null, value: number | null = null) => ({ type, period, value });
const SEED: SavedStrategy[] = [
  { id: "seed-1", name: "RSI Mean Reversion", text: EXAMPLES[0]!, symbol: "AAPL", range: "1d", status: "saved", weekly: null, updatedAt: Date.now(),
    strategy: { name: "RSI Mean Reversion", summary: "Buy oversold, sell overbought.", entry: { logic: "all", conditions: [{ left: op("RSI", 14), op: "<", right: op("VALUE", null, 30) }] }, exit: { logic: "all", conditions: [{ left: op("RSI", 14), op: ">", right: op("VALUE", null, 70) }] }, stopLossPct: null, takeProfitPct: null } },
  { id: "seed-2", name: "BTC EMA Crossover", text: "Buy BTC when 10 EMA crosses above 30 EMA, sell on cross below", symbol: "BTC-USD", range: "1h", status: "saved", weekly: null, updatedAt: Date.now(),
    strategy: { name: "BTC EMA Crossover", summary: "Trend-following EMA cross.", entry: { logic: "all", conditions: [{ left: op("EMA", 10), op: "crosses_above", right: op("EMA", 30) }] }, exit: { logic: "all", conditions: [{ left: op("EMA", 10), op: "crosses_below", right: op("EMA", 30) }] }, stopLossPct: null, takeProfitPct: null } },
  { id: "seed-3", name: "Gold MACD Momentum", text: "Gold: buy when MACD crosses above signal, take profit 6%", symbol: "GC=F", range: "1d", status: "draft", weekly: null, updatedAt: Date.now(), strategy: null },
];

const fmt = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const pct = (n: number, d = 2) => `${n >= 0 ? "+" : ""}${n.toFixed(d)}%`;
const fmtT = (t: number, intra: boolean) => (intra ? new Date(t * 1000).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : new Date(t * 1000).toLocaleDateString());
const tone = (n: number) => (n >= 0 ? "text-bull" : "text-bear");

function StrategyPage() {
  const agent = useServerFn(strategyAgentTurn);
  const load = useServerFn(fetchCandles);
  const tg = useServerFn(sendTelegram);
  const deltaCheck = useServerFn(deltaStatus);
  const saveKeys = useServerFn(saveDeltaKeys);
  const removeKeys = useServerFn(deleteDeltaKeys);
  const [deltaConn, setDeltaConn] = useState<{ state: "idle" | "checking" | "ok" | "error"; msg: string }>({ state: "idle", msg: "" });
  const [deltaKey, setDeltaKey] = useState("");
  const [deltaSecret, setDeltaSecret] = useState("");
  const [maskedKey, setMaskedKey] = useState(true);
  const [copied, setCopied] = useState(false);
  const creds = () => ({ env: deltaEnv, ...(deltaKey.trim() ? { apiKey: deltaKey.trim() } : {}), ...(deltaSecret.trim() ? { apiSecret: deltaSecret.trim() } : {}) });
  async function copyIp() {
    try { await navigator.clipboard.writeText(GATEWAY_IP); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { toast.error("Could not copy — select the IP manually."); }
  }

  const [list, setList, listLoaded] = useCloudStrategies();
  const [settings, setSettings] = useCloudSettings({ tgToken: "", tgChatId: "", tgEnabled: false, paperMode: false });
  const deltaEnv = settings.deltaEnv ?? "prod";
  const setDeltaEnv = (v: "prod" | "testnet") => setSettings((x) => ({ ...x, deltaEnv: v }));
  useEffect(() => {
    if (listLoaded && !list.length && !localStorage.getItem("qp.seeded")) { localStorage.setItem("qp.seeded", "1"); setList(SEED); }
  }, [listLoaded]);
  const keyStatus = useQuery({
    queryKey: ["delta-keys"],
    queryFn: async () => {
      const { data } = await supabase.from("delta_credentials").select("env, key_hint, updated_at");
      return Object.fromEntries((data ?? []).map((r) => [r.env, r.key_hint])) as Record<string, string | null>;
    },
  });
  const tradeLogs = useQuery({
    queryKey: ["trade-logs"],
    refetchInterval: 20_000,
    queryFn: async () => (await supabase.from("trade_logs").select("*").order("created_at", { ascending: false }).limit(25)).data ?? [],
  });
  async function storeKeys() {
    try {
      const r = await saveKeys({ data: { env: deltaEnv, apiKey: deltaKey.trim(), apiSecret: deltaSecret.trim() } });
      setDeltaKey(""); setDeltaSecret(""); await keyStatus.refetch();
      toast.success(`Keys saved for ${deltaEnv === "testnet" ? "Demo" : "Real"} account`, { description: r.keyHint });
    } catch (e) { toast.error((e as Error).message); }
  }
  async function forgetKeys() {
    await removeKeys({ data: { env: deltaEnv } }); await keyStatus.refetch(); toast.success("Saved keys removed");
  }
  const [section, setSection] = useState<StrategyStatus>("saved");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [text, setText] = useState(EXAMPLES[0]!);
  const [symbol, setSymbol] = useState("AAPL");
  const [tf, setTf] = useState<TF>("1d");
  const [period, setPeriod] = useState<Period>("1y");
  const [busy, setBusy] = useState(false);
  const [chat, setChat] = useState<Msg[]>([]);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [locked, setLocked] = useState<Locked | null>(null);
  const [reply, setReply] = useState("");
  const chatEnd = useRef<HTMLDivElement>(null);
  useEffect(() => { chatEnd.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }); }, [chat, busy]);
  const [paperStart, setPaperStart] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [strategy, setStrategy] = useState<Strategy | null>(null);
  const [ran, setRan] = useState("");

  // Fill W1–W4 for saved strategies from real data
  const filling = useRef(new Set<string>());
  useEffect(() => {
    list.filter((s) => s.status !== "draft" && s.strategy && !s.weekly && !filling.current.has(s.id)).forEach(async (s) => {
      filling.current.add(s.id);
      try {
        const c = await load({ data: { symbol: s.symbol, range: "3mo", interval: "1d" } });
        const w = weeklyGrowth(runBacktest(c, s.strategy!).equity);
        setList((l) => l.map((x) => (x.id === s.id ? { ...x, weekly: w } : x)));
      } catch { /* leave empty */ }
    });
  }, [list]);

  // Live candles: real market data, polled so the latest bar keeps updating
  // Period buttons update instantly, but data is only requested once clicks settle for 800ms.
  const [fetchPeriod, setFetchPeriod] = useState<Period>(period);
  useEffect(() => { const id = setTimeout(() => setFetchPeriod(period), 800); return () => clearTimeout(id); }, [period]);
  const q = useQuery({
    queryKey: ["candles", ran, tf, fetchPeriod],
    // Boundaries are recomputed from "now" on every fetch, so each period is a true rolling window.
    queryFn: async () => {
      const key = cacheKey(ran, tf, fetchPeriod);
      const cached = readCache(key, CACHE_MS - 5_000);
      if (cached) return cached;
      try {
        const { startDate, endDate } = getDateRange(fetchPeriod, tf);
        const data = cleanCandles(await load({ data: { symbol: ran, interval: tf, period: fetchPeriod, startDate, endDate: endDate ?? undefined } }));
        writeCache(key, data);
        return data;
      } catch (e) {
        if (isRateLimit(e)) throw new RateLimitError();
        throw e;
      }
    },
    enabled: !!ran,
    refetchInterval: CACHE_MS,
    placeholderData: keepPreviousData,
    retry: (n, e) => !isRateLimit(e) && n < 2,
  });
  const debouncing = period !== fetchPeriod;
  // Never backtest stale or previous-window data: a failed or pending request shows no candles.
  const candles: Candle[] = ran && !q.isError && !debouncing ? q.data ?? [] : [];
  const historyDays = effectiveHistoryDays(tf, period);
  const requestedDays = PERIODS.find((p) => p.id === period)?.days ?? Infinity;
  const lastTime = candles.at(-1)?.time ?? null;
  useEffect(() => {
    if (!settings.paperMode) { setPaperStart(null); return; }
    const savedStart = list.find((item) => item.id === activeId)?.paperStartedAt;
    if (savedStart) setPaperStart(savedStart);
    else if (paperStart == null && lastTime != null) setPaperStart(lastTime);
  }, [settings.paperMode, lastTime, paperStart, list, activeId]);
  const liveFrom = settings.paperMode && paperStart != null ? paperStart + 1 : null;
  const newBars = liveFrom != null ? candles.filter((c) => c.time >= liveFrom).length : 0;
  // Backtest state: purged whenever the timeframe/period/symbol changes, then rerun on the fresh window only.
  const [result, setResult] = useState<BacktestResult | null>(null);
  useEffect(() => { setResult(null); }, [tf, period, ran]);
  const riskPct = settings.riskPct ?? 1;
  useEffect(() => {
    // Failed load: wipe old metrics to zero (0 trades, 0% P/L) instead of keeping stale numbers.
    if (q.isError) { setResult(strategy ? emptyBacktestResult(10000) : null); return; }
    if (!strategy || !candles.length || q.isPlaceholderData) { setResult(null); return; }
    const { startDate } = getDateRange(period, tf);
    setResult(runBacktest(candles, strategy, 10000, startDate || undefined, { riskPct }));
  }, [strategy, candles, riskPct, q.isPlaceholderData, q.isError, period, tf]);
  const intraday = tf !== "1d";

  // Alerts on new paper signals
  const sigCount = useRef(0);
  useEffect(() => {
    if (liveFrom == null || !result) { sigCount.current = 0; return; }
    const sigs: { side: "BUY" | "SELL"; price: number; time: number }[] = [];
    result.trades.forEach((t) => {
      const sh = t.side === "short";
      if (t.entryTime >= liveFrom) sigs.push({ side: sh ? "SELL" : "BUY", price: t.entryPrice, time: t.entryTime });
      if (t.exitTime >= liveFrom) sigs.push({ side: sh ? "BUY" : "SELL", price: t.exitPrice, time: t.exitTime });
    });
    if (result.openEntry && result.openEntry.time >= liveFrom) sigs.push({ side: result.openEntry.side === "short" ? "SELL" : "BUY", price: result.openEntry.price, time: result.openEntry.time });
    sigs.sort((a, b) => a.time - b.time);
    if (sigs.length > sigCount.current) {
      sigs.slice(sigCount.current).forEach((s) => {
        const msg = `${s.side} ${ran} @ ${s.price.toFixed(2)} — ${strategy?.name ?? "Strategy"} (paper)`;
        toast(s.side === "BUY" ? "Paper BUY signal" : "Paper SELL signal", { description: msg });
      });
    }
    sigCount.current = sigs.length;
  }, [result, liveFrom]);

  async function testDelta(silent = false) {
    setDeltaConn({ state: "checking", msg: "" });
    const typed = deltaKey.trim().length >= 8 && deltaSecret.trim().length >= 8;
    const r = await deltaCheck({ data: creds() });
    if (r.ok) {
      setDeltaConn({ state: "ok", msg: `Connected · ${r.data.balance.toFixed(2)} USDT available` });
      // First successful connect: store the keys encrypted on the server so they are never asked again.
      if (typed) await storeKeys();
    } else {
      setDeltaConn({ state: "error", msg: r.error });
      if (!silent) toast.error(r.kind === "balance" ? "Delta balance problem" : "Delta authentication failed", { description: r.error });
    }
  }
  // On load / env switch: if keys are saved for this environment, reconnect automatically in the background.
  const autoChecked = useRef<string>("");
  useEffect(() => {
    if (!keyStatus.data || settings.execMode !== "delta") return;
    if (!keyStatus.data[deltaEnv]) { setDeltaConn({ state: "idle", msg: "" }); return; }
    if (autoChecked.current === deltaEnv) return;
    autoChecked.current = deltaEnv;
    void testDelta(true);
  }, [keyStatus.data, deltaEnv, settings.execMode]);

  async function send(raw: string) {
    const v = raw.trim();
    if (!v || busy) return;
    setError(""); setReply(""); setSuggestions([]);
    const msgs: Msg[] = [...chat, { role: "user", text: v }];
    if (chat.length === 0) setText(v);
    setChat(msgs);
    setBusy(true);
    try {
      const r = await agent({ data: { messages: msgs } });
      setLocked(r.locked);
      setChat([...msgs, { role: "ai", text: r.reply }]);
      setSuggestions(r.suggestions);
      if (r.done && r.strategy) {
        const sym = r.asset || symbol;
        setStrategy(r.strategy);
        setSymbol(sym);
        if (r.timeframe) setTf(asTf(r.timeframe));
        setRan(sym.toUpperCase());
        setSuggestions([]);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
      setChat(msgs);
    } finally { setBusy(false); }
  }

  async function open(s: SavedStrategy) {
    setActiveId(s.id); setText(s.text); setSymbol(s.symbol); setTf(asTf(s.range)); setError("");
    setStrategy(s.strategy); setChat([]); setSuggestions([]); setLocked(null);
    if (s.status === "live" && !settings.paperMode) setSettings((x) => ({ ...x, paperMode: true }));
    setRan(s.strategy ? s.symbol.toUpperCase() : "");
  }

  function store(status: StrategyStatus) {
    const weekly = status !== "draft" && result ? weeklyGrowth(result.equity) : null;
    const liveFields = status === "live" ? {
      paperStartedAt: Math.floor(Date.now() / 1000), paperStartCapital: 10000,
      execMode: settings.execMode ?? "paper", deltaEnv, riskPct: settings.riskPct ?? 1,
    } : {};
    const item: SavedStrategy = {
      id: activeId ?? crypto.randomUUID(), name: strategy?.name ?? text.slice(0, 32), text, symbol: symbol.toUpperCase(), range: tf,
      status, strategy, weekly, updatedAt: Date.now(),
      ...liveFields,
    };
    setList((l) => [item, ...l.filter((x) => x.id !== item.id)]);
    setActiveId(item.id); setSection(status);
    if (status === "live") setSettings((x) => ({ ...x, paperMode: true }));
    toast.success(status === "draft" ? "Saved to drafts" : status === "saved" ? "Strategy saved" : settings.execMode === "delta" ? `Bot is live on Delta ${deltaEnv === "testnet" ? "Testnet" : "Production"} — runs 24/7 on our servers` : "Strategy is live (paper) — runs 24/7 on our servers");
  }

  function newStrategy() {
    setActiveId(null); setText(""); setStrategy(null); setRan(""); setChat([]); setSuggestions([]); setLocked(null); setError("");
  }

  async function testTelegram() {
    try {
      await tg({ data: { token: settings.tgToken.trim(), chatId: settings.tgChatId.trim(), text: "✅ Quantprompt alerts connected." } });
      toast.success("Test message sent to Telegram");
    } catch (e) { toast.error((e as Error).message); }
  }

  const shown = list.filter((s) => s.status === section);
  const counts = { draft: 0, saved: 0, live: 0 } as Record<StrategyStatus, number>;
  list.forEach((s) => counts[s.status]++);
  const paperPnl = result && liveFrom != null
    ? result.trades.filter((t) => t.entryTime >= liveFrom).reduce((a, t) => a + t.pnl, 0) : 0;

  return (
    <div className="mx-auto grid max-w-[1500px] gap-5 px-5 py-6 lg:grid-cols-[290px_1fr] xl:grid-cols-[290px_1fr_300px]">
      {/* LEFT SIDEBAR */}
      <aside className="space-y-3 lg:sticky lg:top-20 lg:self-start">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold">My strategies</h2>
          <Button size="sm" variant="ghost" onClick={newStrategy}><Plus />New</Button>
        </div>
        <div className="grid grid-cols-3 gap-1 rounded-lg bg-secondary p-1">
          {([["draft", "Drafts", FileText], ["saved", "Saved", Bookmark], ["live", "Live", Radio]] as const).map(([k, l, Icon]) => (
            <button key={k} onClick={() => setSection(k)}
              className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs transition ${section === k ? "bg-background text-foreground" : "text-muted-foreground hover:text-foreground"}`}>
              <Icon className="h-3.5 w-3.5" />{l}<span className="num text-[10px] opacity-60">{counts[k]}</span>
            </button>
          ))}
        </div>
        <div className="space-y-2">
          {shown.map((s) => (
            <div key={s.id} onClick={() => open(s)}
              className={`group cursor-pointer rounded-xl border bg-card p-3 transition hover:border-primary/60 ${activeId === s.id ? "border-primary shadow-glow" : "border-border"}`}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 truncate text-sm font-medium">
                    {s.status === "live" && <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-bull" />}{s.name}
                  </div>
                  <div className="num text-[11px] text-muted-foreground">{s.symbol} · {s.range}</div>
                </div>
                {s.status === "live" && (
                  <button onClick={(e) => { e.stopPropagation(); setList((l) => l.map((x) => (x.id === s.id ? { ...x, status: "saved", updatedAt: Date.now() } : x))); toast.success(`${s.name} stopped`); }}
                    className="num rounded border border-bear/40 px-1.5 py-0.5 text-[10px] text-bear hover:bg-bear/10" aria-label="Stop live strategy">Stop</button>
                )}
                <button onClick={(e) => { e.stopPropagation(); setList((l) => l.filter((x) => x.id !== s.id)); if (activeId === s.id) setActiveId(null); }}
                  className="text-muted-foreground opacity-0 transition hover:text-destructive group-hover:opacity-100" aria-label="Delete"><Trash2 className="h-3.5 w-3.5" /></button>
              </div>
              {s.status === "draft" ? (
                <p className="mt-1.5 line-clamp-2 text-xs text-muted-foreground">{s.text}</p>
              ) : (
                <div className="mt-2.5 grid grid-cols-4 gap-1">
                  {[0, 1, 2, 3].map((i) => {
                    const v = s.weekly?.[i];
                    return (
                      <div key={i} className="rounded-md bg-secondary px-1 py-1 text-center">
                        <div className="num text-[9px] text-muted-foreground">W{i + 1}</div>
                        <div className={`num text-[11px] font-semibold ${v == null ? "text-muted-foreground" : tone(v)}`}>{v == null ? "…" : pct(v, 1)}</div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ))}
          {!shown.length && <p className="rounded-xl border border-dashed border-border p-4 text-center text-xs text-muted-foreground">Nothing here yet.</p>}
        </div>
        <p className="text-[11px] text-muted-foreground">W1–W4 = strategy growth over each of the last 4 weeks (W4 most recent).</p>
      </aside>

      {/* MAIN */}
      <main className="min-w-0 space-y-4">
        <div className="rounded-xl border border-border bg-card p-4 shadow-glow">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold"><Bot className="h-4 w-4 text-primary" />AI Strategy Assistant</div>
            {chat.length > 0 && <Button size="sm" variant="ghost" onClick={newStrategy}><Plus />Start over</Button>}
          </div>
          {locked && (
            <div className="mb-3 flex flex-wrap gap-1.5">
              {LOCK_LABELS.map(([k, l]) => (
                <span key={k} title={locked[k] ?? "Not decided yet"}
                  className={`num max-w-[220px] truncate rounded-full border px-2 py-0.5 text-[10px] ${locked[k] ? "border-bull/40 bg-bull/10 text-bull" : "border-border text-muted-foreground"}`}>
                  {locked[k] ? "✓" : "○"} {l}{locked[k] ? `: ${locked[k]}` : ""}
                </span>
              ))}
            </div>
          )}
          <div className="max-h-[420px] space-y-2 overflow-y-auto">
            {chat.length === 0 && (
              <p className="rounded-lg bg-secondary px-3.5 py-3 text-sm text-muted-foreground">
                Describe your trading idea in your own words — English or Hinglish. I'll ask follow-up questions until every rule is exact, then turn it into a bot that can run 24/7.
              </p>
            )}
            {chat.map((m, i) => (
              <div key={i} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
                <div className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-3.5 py-2 text-sm ${m.role === "user" ? "rounded-br-sm bg-primary text-primary-foreground" : "rounded-bl-sm border border-border bg-secondary"}`}>{m.text}</div>
              </div>
            ))}
            {busy && (
              <div className="flex justify-start"><div className="flex items-center gap-2 rounded-2xl rounded-bl-sm border border-border bg-secondary px-3.5 py-2 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" />Thinking…</div></div>
            )}
            <div ref={chatEnd} />
          </div>
          <div className="mt-3 space-y-2 border-t border-border pt-3">
            {!busy && (chat.length === 0 ? EXAMPLES : suggestions).length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {(chat.length === 0 ? EXAMPLES : suggestions).map((c) => (
                  <button key={c} onClick={() => send(c)} className="rounded-full border border-border px-2.5 py-1 text-left text-[11px] text-muted-foreground transition hover:border-primary hover:text-foreground">{c}</button>
                ))}
              </div>
            )}
            <form onSubmit={(e) => { e.preventDefault(); void send(reply); }} className="flex items-end gap-2">
              <Textarea value={reply} onChange={(e) => setReply(e.target.value)} rows={2}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(reply); } }}
                placeholder={chat.length ? "Type your answer…" : "e.g. Buy BTC when a 5m candle closes above a 3-touch trendline, SL at swing low"}
                className="min-h-0 resize-none" />
              <Button type="submit" disabled={busy || !reply.trim()}>{busy ? <Loader2 className="animate-spin" /> : <CornerDownLeft />}</Button>
            </form>
          </div>
        </div>

        {(error || q.error) && <p className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">{error || (isRateLimit(q.error) ? RATE_LIMIT_MESSAGE : `Could not load market data: ${q.error instanceof Error ? q.error.message : "unknown error"}`)}</p>}

        {strategy && (
          <div className="grid gap-3 rounded-xl border border-border bg-card p-4 md:grid-cols-[1fr_1fr_1fr]">
            <div>
              <div className="num text-[11px] uppercase tracking-widest text-muted-foreground">AI parsed logic</div>
              <div className="mt-1 font-medium">{strategy.name}</div>
              <p className="text-xs text-muted-foreground">{strategy.summary}</p>
            </div>
            <RuleBox label="Long entry · Buy to open" cls="text-bull" logic={strategy.entry.logic} items={strategy.entry.conditions.map(describeCondition)} />
            <RuleBox label="Long exit · Sell to close" cls="text-bear" logic={strategy.exit.logic} items={[
              ...strategy.exit.conditions.map(describeCondition),
              ...(strategy.stopLossPct ? [`Stop loss −${Math.abs(strategy.stopLossPct)}%`] : []),
              ...(strategy.takeProfitPct ? [`Take profit +${Math.abs(strategy.takeProfitPct)}%`] : []),
              ...(strategy.stopLossPoints ? [`Stop loss −${Math.abs(strategy.stopLossPoints)} points`] : []),
              ...(strategy.takeProfitPoints ? [`Take profit +${Math.abs(strategy.takeProfitPoints)} points`] : []),
              ...(strategy.stopLossSwingLookback ? [`Stop loss at swing low (last ${strategy.stopLossSwingLookback} candles)`] : []),
              ...(strategy.riskRewardRatio ? [`Risk : Reward 1:${strategy.riskRewardRatio}`] : []),
            ]} />
            {!!strategy.shortEntry?.conditions.length && (
              <RuleBox label="Short entry · Sell to open" cls="text-bear" logic={strategy.shortEntry.logic} items={strategy.shortEntry.conditions.map(describeCondition)} />
            )}
            {!!strategy.shortEntry?.conditions.length && (
              <RuleBox label="Short exit · Buy to cover" cls="text-bull" logic={strategy.shortExit?.logic ?? "all"} items={[
                ...(strategy.shortExit?.conditions ?? []).map(describeCondition),
                "Stop loss / target brackets inverted (SL above entry, TP below)",
              ]} />
            )}
          </div>
        )}

        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Total P/L" value={result ? fmt(result.totalPnl) : "—"} sub={result ? pct(result.totalPnlPct) : "Start $10,000"} t={result?.totalPnl} />
          <div className="rounded-xl border border-bear/40 bg-bear/5 p-3">
            <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Maximum Drawdown (MDD)</div>
            <div className="num mt-1 text-xl font-bold text-bear">{result ? `${result.maxDrawdownPct.toFixed(1)}%` : "—"}</div>
            <div className="text-[11px] text-muted-foreground">Worst peak-to-trough · {tf} candles</div>
          </div>
          <Stat label="Win rate" value={result ? `${result.winRate.toFixed(0)}%` : "—"} sub={result ? `${result.totalTrades} trades` : undefined} />
          {liveFrom != null
            ? <Stat label="Paper P/L" value={fmt(paperPnl)} sub={`${newBars} new live bars`} t={paperPnl} />
            : <Stat label="Buy & hold" value={result ? pct(result.buyHoldPct) : "—"} t={result?.buyHoldPct} />}
        </div>

        <div className="rounded-xl border border-border bg-card p-4">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted-foreground">Backtest range</span>
            <div role="group" aria-label="Backtest range" className="inline-flex rounded-lg border border-border bg-secondary/40 p-0.5">
              {PERIODS.filter((p) => p.id !== "all").map((p) => (
                <button key={p.id} type="button" onClick={() => setPeriod(p.id)} aria-pressed={period === p.id}
                  className={`num rounded-md px-2.5 py-1 text-xs transition-colors ${period === p.id ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}>{p.label}</button>
              ))}
            </div>
            <span className="text-xs text-muted-foreground">Candle interval</span>
            <div role="group" aria-label="Candle interval" className="inline-flex rounded-lg border border-border bg-secondary/40 p-0.5">
              {TFS.map((t) => (
                <button key={t} type="button" onClick={() => setTf(t)} aria-pressed={tf === t}
                  className={`num rounded-md px-2.5 py-1 text-xs transition-colors ${tf === t ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}>{t === "1d" ? "1D" : t}</button>
              ))}
            </div>
            {ran && q.isFetching && <span className="text-[11px] text-muted-foreground">Loading history…</span>}
            {ran && candles.length > 0 && <span className="num text-[11px] text-muted-foreground">{candles.length} bars · {new Date(candles[0]!.time * 1000).toLocaleDateString()} → {new Date(candles.at(-1)!.time * 1000).toLocaleDateString()}</span>}
            {historyDays < requestedDays && <span className="text-[11px] text-muted-foreground">{tf} history is limited to the last {historyDays} days by the data provider.</span>}
          </div>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="num text-sm font-semibold">{ran || "Chart"}</span>
              {ran && <span className="num rounded bg-secondary px-1.5 py-0.5 text-[10px]">{tf}</span>}
              {ran && <span className="num flex items-center gap-1.5 text-[10px] text-bull"><span className={`h-1.5 w-1.5 rounded-full bg-bull ${q.isFetching ? "animate-ping" : "animate-pulse"}`} />LIVE{candles.length ? ` · ${candles.at(-1)!.close.toFixed(2)}` : ""}</span>}
              {liveFrom != null && <span className="num flex items-center gap-1.5 rounded bg-primary/15 px-2 py-0.5 text-[10px] font-semibold text-primary"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-primary" />PAPER LIVE</span>}
            </div>
            <div className="flex items-center gap-3">
              <label className="flex items-center gap-2 text-xs">
                <span className={settings.paperMode ? "text-muted-foreground" : "text-foreground"}>Backtest</span>
                <Switch checked={settings.paperMode} onCheckedChange={(v) => setSettings((x) => ({ ...x, paperMode: v }))} />
                <span className={settings.paperMode ? "text-primary" : "text-muted-foreground"}>Paper trading</span>
              </label>
            </div>
          </div>
          {candles.length ? (
            <CandleChart candles={candles} trades={result?.trades ?? []} open={result?.openEntry ?? null} liveFrom={liveFrom} fitKey={`${ran}-${tf}-${period}`} intraday={intraday} />
          ) : (
            <div className="grid h-[440px] place-items-center text-center text-sm text-muted-foreground">
              {ran && q.isLoading ? <Loader2 className="h-5 w-5 animate-spin" /> : "Build a strategy to see the live chart with buy and sell signals."}
            </div>
          )}
          <div className="num mt-2 flex flex-wrap gap-4 text-[11px] text-muted-foreground">
            <span><span className="text-bull">●</span> Buy entry</span><span><span className="text-bear">●</span> Sell entry</span>
            <span><span className="font-bold text-bear">▼</span> Stop loss</span><span><span className="font-bold text-bull">▲</span> Take profit</span><span><span className="text-primary">┅</span> Open entry price</span>
          </div>
        </div>

        {strategy && (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => store("draft")}><FileText />Save draft</Button>
            <Button variant="secondary" onClick={() => store("saved")} disabled={!result}><Save />Save strategy</Button>
            <Button onClick={() => store("live")} disabled={!result}><Play />{settings.execMode === "delta" ? `Go live on Delta ${deltaEnv === "testnet" ? "Demo" : "Real"}` : "Go live (paper)"}</Button>
          </div>
        )}

        {result && result.trades.length > 0 && (
          <div className="overflow-hidden rounded-xl border border-border bg-card">
            <table className="num w-full text-xs">
              <thead className="bg-secondary/60 text-muted-foreground">
                <tr>{["Mode", "Side", "Entry", "In", "Exit", "Out", "Reason", "P/L"].map((h) => <th key={h} className="px-3 py-2 text-left font-medium">{h}</th>)}</tr>
              </thead>
              <tbody>
                {[...result.trades].reverse().map((t, i) => (
                  <tr key={i} className="border-t border-border/60">
                    <td className="px-3 py-2">{liveFrom != null && t.entryTime >= liveFrom ? <span className="text-primary">Paper</span> : "Backtest"}</td>
                    <td className={`px-3 py-2 font-medium ${t.side === "short" ? "text-bear" : "text-bull"}`}>{t.side === "short" ? "Short" : "Long"}</td>
                    <td className="px-3 py-2">{fmtT(t.entryTime, intraday)}</td>
                    <td className="px-3 py-2">{t.entryPrice.toFixed(2)}</td>
                    <td className="px-3 py-2">{fmtT(t.exitTime, intraday)}</td>
                    <td className="px-3 py-2">{t.exitPrice.toFixed(2)}</td>
                    <td className="px-3 py-2 text-muted-foreground">{t.reason}</td>
                    <td className={`px-3 py-2 font-semibold ${tone(t.pnl)}`}>{pct(t.pnlPct)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </main>

      {/* RIGHT: ALERTS & INTEGRATION */}
      <aside className="space-y-4 lg:col-span-2 xl:col-span-1 xl:sticky xl:top-20 xl:self-start">
        <div className="rounded-xl border border-border bg-card p-4">
          <div className="mb-3 flex items-center gap-2 text-sm font-semibold"><Bell className="h-4 w-4 text-primary" />Alerts & Integration</div>
          <div className="space-y-3">
            <div className="flex items-center justify-between rounded-lg bg-secondary px-3 py-2">
              <span className="text-xs">Telegram alerts</span>
              <Switch checked={settings.tgEnabled} onCheckedChange={(v) => setSettings((x) => ({ ...x, tgEnabled: v }))} />
            </div>
            <div>
              <label className="text-xs text-muted-foreground">Telegram Bot Token</label>
              <Input type="password" value={settings.tgToken} onChange={(e) => setSettings((x) => ({ ...x, tgToken: e.target.value }))} placeholder="123456:ABC-DEF…" className="num mt-1 h-9" />
            </div>
            <div>
              <label className="text-xs text-muted-foreground">Telegram Chat ID</label>
              <Input value={settings.tgChatId} onChange={(e) => setSettings((x) => ({ ...x, tgChatId: e.target.value }))} placeholder="e.g. 987654321" className="num mt-1 h-9" />
            </div>
            <Button variant="secondary" size="sm" className="w-full" onClick={testTelegram} disabled={!settings.tgToken || !settings.tgChatId}><Send />Send test alert</Button>
            <p className="text-[11px] leading-relaxed text-muted-foreground">Create a bot with @BotFather to get a token. Message your bot once, then get your chat ID from @userinfobot. Saved only in this browser.</p>
          </div>
        </div>
        <div className="rounded-xl border border-border bg-card p-4">
          <div className="mb-3 flex items-center justify-between">
            <span className="text-sm font-semibold">Deployment</span>
            <Switch checked={settings.paperMode} onCheckedChange={(v) => setSettings((x) => ({ ...x, paperMode: v }))} />
          </div>
          <Tabs value={settings.execMode ?? "paper"} onValueChange={(v) => setSettings((x) => ({ ...x, execMode: v as "paper" | "delta" }))}>
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="paper">Paper Trading</TabsTrigger>
              <TabsTrigger value="delta">Delta Exchange Live</TabsTrigger>
            </TabsList>
          </Tabs>
          {(settings.execMode ?? "paper") === "paper" ? (
            <p className="mt-3 text-xs text-muted-foreground">
              {settings.paperMode ? "Running with $10,000 virtual money on the real live feed. Every new candle is checked; signals trigger alerts." : "Off — strategies are tested on past market data only."}
            </p>
          ) : (
            <div className="mt-3 space-y-3">
              <Tabs value={deltaEnv} onValueChange={(v) => { setDeltaEnv(v as "prod" | "testnet"); setDeltaConn({ state: "idle", msg: "" }); setDeltaKey(""); setDeltaSecret(""); }}>
                <TabsList className="grid w-full grid-cols-2">
                  <TabsTrigger value="prod">Real Account (Production)</TabsTrigger>
                  <TabsTrigger value="testnet">Demo Account (Testnet)</TabsTrigger>
                </TabsList>
              </Tabs>
              <p className="text-[11px] text-muted-foreground">
                {deltaEnv === "prod" ? "Live orders with real funds via api.india.delta.exchange." : "Demo funds only via Delta's India testnet. Use API keys created on testnet.delta.exchange."}
              </p>
              <div className="rounded-lg border border-border bg-background/40 p-3">
                <div className="mb-2 flex items-center gap-2 text-xs font-semibold">
                  <span className="num flex h-5 w-5 items-center justify-center rounded-full bg-primary text-[10px] text-primary-foreground">1</span>
                  Whitelist Our Gateway IP
                </div>
                <div className="flex items-center gap-2">
                  <div className="num flex-1 rounded-md border border-primary/40 bg-primary/10 px-3 py-2 text-sm font-semibold tracking-wide text-primary">{GATEWAY_IP}</div>
                  <Button variant="secondary" size="sm" onClick={copyIp}>{copied ? <Check /> : <Copy />}{copied ? "Copied" : "Copy"}</Button>
                </div>
                <p className="mt-2 text-[11px] text-muted-foreground">{`Copy this IP and paste it into your Delta ${deltaEnv === "testnet" ? "Testnet" : "Production"} API key's Whitelisted IP field.`}</p>
              </div>
              <div className="space-y-2 rounded-lg border border-border bg-background/40 p-3">
                <div className="flex items-center gap-2 text-xs font-semibold">
                  <span className="num flex h-5 w-5 items-center justify-center rounded-full bg-primary text-[10px] text-primary-foreground">2</span>
                  Enter Credentials
                </div>
                <div>
                  <label className="text-xs text-muted-foreground">Delta API Key</label>
                  <Input value={maskedKey ? deltaKey.replace(/.(?=.{4})/g, "•") : deltaKey} onFocus={() => setMaskedKey(false)} onBlur={() => setMaskedKey(true)}
                    onChange={(e) => setDeltaKey(e.target.value)} autoComplete="off" spellCheck={false} placeholder="Paste API key" className="num mt-1 h-9" />
                </div>
                <div>
                  <label className="text-xs text-muted-foreground">Delta API Secret</label>
                  <Input type="password" value={deltaSecret} onChange={(e) => setDeltaSecret(e.target.value)} autoComplete="new-password" placeholder="Paste API secret" className="num mt-1 h-9" />
                </div>
                <div>
                  <label className="text-xs text-muted-foreground">Risk Per Trade (%)</label>
                  <div className="mt-1 flex items-center gap-3">
                    <Slider min={1} max={5} step={0.5} value={[settings.riskPct ?? 1]} onValueChange={([v]) => setSettings((x) => ({ ...x, riskPct: v ?? 1 }))} className="flex-1" />
                    <Input type="number" min={1} max={5} step={0.5} value={settings.riskPct ?? 1}
                      onChange={(e) => setSettings((x) => ({ ...x, riskPct: Math.min(5, Math.max(1, Number(e.target.value) || 1)) }))} className="num h-8 w-16" />
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Button size="sm" variant="secondary" onClick={storeKeys} disabled={deltaKey.trim().length < 8 || deltaSecret.trim().length < 8}>Save keys securely</Button>
                  {keyStatus.data?.[deltaEnv] && <Button size="sm" variant="ghost" onClick={forgetKeys}>Remove</Button>}
                </div>
                <p className="text-[11px] text-muted-foreground">
                  {keyStatus.data?.[deltaEnv]
                    ? <>Saved {deltaEnv === "testnet" ? "Demo" : "Real"} key <span className="num text-foreground">{keyStatus.data[deltaEnv]}</span> — encrypted on our server and used by your 24/7 bots.</>
                    : "Keys are encrypted on our server and never sent back to the browser. Live bots need saved keys."}
                </p>
              </div>
              <div className="flex gap-2 rounded-md border border-bear/40 bg-bear/10 p-2 text-[11px] leading-relaxed text-bear">
                <ShieldAlert className="h-4 w-4 shrink-0" />
                Ensure your Delta API keys have 'Trading' and 'Read Data' permissions enabled, and 'Withdrawal' disabled.
              </div>
              <Button className="w-full" onClick={() => testDelta()} disabled={deltaConn.state === "checking"}>
                {deltaConn.state === "checking" ? <Loader2 className="animate-spin" /> : <PlugZap />}Connect
              </Button>
              {deltaConn.state !== "idle" && deltaConn.state !== "checking" && (
                <div className={`flex items-start gap-2 text-xs ${deltaConn.state === "ok" ? "text-bull" : "text-bear"}`}>
                  {deltaConn.state === "ok" ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <ShieldAlert className="h-4 w-4 shrink-0" />}{deltaConn.msg}
                </div>
              )}
              <p className="text-[11px] text-muted-foreground">Live bots run on our servers 24/7 — every new candle is checked and orders are sized as Balance × Risk % ÷ SL distance, rounded down to whole contracts. They keep running with this page closed until you press Stop.</p>
            </div>
          )}
        </div>
        <div className="rounded-xl border border-border bg-card p-4">
          <div className="mb-2 text-sm font-semibold">Bot trade log</div>
          {tradeLogs.data?.length ? (
            <ul className="num space-y-1.5 text-[11px]">
              {tradeLogs.data.map((t) => (
                <li key={t.id} className="rounded-md bg-secondary px-2 py-1.5">
                  <div className="flex justify-between gap-2">
                    <span className={t.side === "buy" ? "text-bull" : "text-bear"}>{t.side.toUpperCase()} {t.symbol}{t.size ? ` × ${t.size}` : ""}</span>
                    <span className={t.status === "failed" ? "text-bear" : "text-muted-foreground"}>{t.mode === "delta" ? (t.env === "testnet" ? "Demo" : "Real") : "Paper"} · {t.status}</span>
                  </div>
                  <div className="text-muted-foreground">{t.price ? `@ ${Number(t.price).toFixed(2)} · ` : ""}{new Date(t.created_at).toLocaleString()}</div>
                  {t.message && <div className="mt-0.5 line-clamp-3 text-muted-foreground">{t.message}</div>}
                </li>
              ))}
            </ul>
          ) : <p className="text-xs text-muted-foreground">No bot trades yet. Deploy a strategy as Live and the server will log every order here.</p>}
        </div>
      </aside>
    </div>
  );
}

function RuleBox({ label, cls, logic, items }: { label: string; cls: string; logic: string; items: string[] }) {
  return (
    <div>
      <div className={`num text-xs font-semibold ${cls}`}>{label}{items.length > 1 && <span className="text-muted-foreground"> ({logic === "all" ? "ALL" : "ANY"})</span>}</div>
      <ul className="num mt-1 space-y-1 text-xs">{items.length ? items.map((s, i) => <li key={i} className="rounded bg-secondary px-2 py-1">{s}</li>) : <li className="text-muted-foreground">—</li>}</ul>
    </div>
  );
}

function Stat({ label, value, sub, t }: { label: string; value: string; sub?: string | undefined; t?: number | undefined }) {
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <div className="num text-[11px] uppercase tracking-widest text-muted-foreground">{label}</div>
      <div className={`num mt-1 flex items-center gap-1 text-xl font-semibold ${t == null ? "" : tone(t)}`}>
        {t != null && (t >= 0 ? <ArrowUpRight className="h-4 w-4" /> : <ArrowDownRight className="h-4 w-4" />)}{value}
      </div>
      {sub && <div className="num text-xs text-muted-foreground">{sub}</div>}
    </div>
  );
}
