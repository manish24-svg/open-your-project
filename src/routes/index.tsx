import { createFileRoute, Link } from "@tanstack/react-router";
import { Bot, LineChart, Scale, Server, ShieldCheck, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Quantprompt — AI Trading Bots for Delta Exchange" },
      { name: "description", content: "Describe a strategy in plain English or Hinglish. Quantprompt backtests it, sizes every position by risk, and trades it 24/7 on Delta Exchange." },
      { property: "og:title", content: "Quantprompt — AI Trading Bots for Delta Exchange" },
      { property: "og:description", content: "AI strategy builder, automated technical analysis and risk-based position sizing that runs 24/7 on Delta Exchange." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Landing,
});

const FEATURES = [
  { icon: Bot, title: "AI strategy builder", text: "Type your idea in English or Hinglish. AI turns it into exact RSI, EMA, SMA and MACD rules with your stop loss and target." },
  { icon: LineChart, title: "Automated technical analysis", text: "Backtest on real candles, see every entry and exit on the chart, and track weekly growth before going live." },
  { icon: Scale, title: "Dynamic risk position sizing", text: "Each order is sized as Balance × Risk % ÷ stop-loss distance, rounded down to whole Delta contracts." },
  { icon: Server, title: "Runs 24/7 on our servers", text: "Live bots keep checking every candle and placing orders even when your browser is closed — until you switch them off." },
  { icon: ShieldCheck, title: "Encrypted keys, fixed IP", text: "Your Delta API keys are stored encrypted. Orders leave from one static IP you whitelist in Delta." },
  { icon: Zap, title: "Real or Demo account", text: "Switch between Delta India production and Testnet with one toggle. Practise first, then go live." },
];

function Landing() {
  return (
    <main>
      <section className="mx-auto max-w-[1200px] px-5 pb-16 pt-20 text-center">
        <span className="num inline-flex items-center gap-2 rounded-full border border-primary/40 bg-primary/10 px-3 py-1 text-[11px] uppercase tracking-widest text-primary">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-primary" />AI trading for Delta Exchange India
        </span>
        <h1 className="mx-auto mt-6 max-w-3xl text-4xl font-semibold leading-tight tracking-tight sm:text-6xl">
          Turn a sentence into a <span className="text-primary">24/7 trading bot</span>.
        </h1>
        <p className="mx-auto mt-5 max-w-2xl text-base text-muted-foreground sm:text-lg">
          Quantprompt builds your strategy with AI, backtests it with automated technical analysis, sizes every position by your risk, and executes it on Delta Exchange around the clock.
        </p>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <Button asChild size="lg" className="font-semibold"><Link to="/auth" search={{ mode: "signup" }}>Start free</Link></Button>
          <Button asChild size="lg" variant="secondary"><Link to="/auth" search={{ mode: "login" }}>Log in</Link></Button>
        </div>
      </section>
      <section className="mx-auto grid max-w-[1200px] gap-4 px-5 pb-20 sm:grid-cols-2 lg:grid-cols-3">
        {FEATURES.map(({ icon: Icon, title, text }) => (
          <div key={title} className="rounded-xl border border-border bg-card p-5">
            <Icon className="h-5 w-5 text-primary" />
            <h3 className="mt-3 font-semibold">{title}</h3>
            <p className="mt-1.5 text-sm text-muted-foreground">{text}</p>
          </div>
        ))}
      </section>
      <footer className="border-t border-border py-6 text-center text-xs text-muted-foreground">
        Trading involves risk. Quantprompt is a tool, not financial advice.
      </footer>
    </main>
  );
}
