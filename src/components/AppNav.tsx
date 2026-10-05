import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Newspaper, FlaskConical, TrendingUp, ScanLine, Radio, LogOut } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { STRATEGIES_EVENT } from "@/lib/cloud-store";
import type { SavedStrategy } from "@/lib/store";
import { fetchCandles } from "@/lib/trading.functions";
import { runBacktest } from "@/lib/strategy";

const tabs = [
  { to: "/news", label: "News Terminal", icon: Newspaper },
  { to: "/strategy", label: "Strategy Builder", icon: FlaskConical },
  { to: "/analyze", label: "Chart Analyze", icon: ScanLine },
] as const;

export function AppNav() {
  const load = useServerFn(fetchCandles);
  const { user, ready } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [strategies, setStrategies] = useState<SavedStrategy[]>([]);
  useEffect(() => {
    if (!user) { setStrategies([]); return; }
    const after = sessionStorage.getItem("qp.after-login");
    if (after) { sessionStorage.removeItem("qp.after-login"); navigate({ to: after }); }
    const read = () => { supabase.from("strategies").select("data").eq("status", "live").then(({ data }) => setStrategies((data ?? []).map((r) => r.data as unknown as SavedStrategy))); };
    read();
    window.addEventListener(STRATEGIES_EVENT, read);
    return () => window.removeEventListener(STRATEGIES_EVENT, read);
  }, [user?.id]);
  async function signOut() {
    await qc.cancelQueries(); qc.clear();
    await supabase.auth.signOut();
    navigate({ to: "/", replace: true });
  }
  const live = strategies.filter((s) => s.status === "live");
  const liveKey = live.map((s) => `${s.id}:${s.updatedAt}`).join("|");
  const portfolio = useQuery({
    queryKey: ["live-portfolio", liveKey],
    enabled: live.length > 0,
    refetchInterval: 15_000,
    queryFn: async () => Promise.all(live.map(async (item) => {
      if (!item.strategy || !item.paperStartedAt) return 0;
      const candles = await load({ data: { symbol: item.symbol, interval: asLiveInterval(item.range) } });
      const result = runBacktest(candles, item.strategy, item.paperStartCapital ?? 10000, item.paperStartedAt);
      return (result.endCapital / (item.paperStartCapital ?? 10000) - 1) * 100;
    })),
  });
  const growth = useMemo(() => {
    const values = portfolio.data ?? [];
    return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
  }, [portfolio.data]);
  return (
    <header className="sticky top-0 z-30 border-b border-border/60 bg-background/85 backdrop-blur">
      <div className="mx-auto flex max-w-[1500px] items-center gap-6 px-5 py-3">
        <Link to="/" className="flex items-center gap-2">
          <div className="grid h-8 w-8 place-items-center rounded-lg bg-primary text-primary-foreground"><TrendingUp className="h-4 w-4" /></div>
          <span className="text-lg font-semibold tracking-tight">Quantprompt</span>
        </Link>
        {user && <nav className="flex gap-1 rounded-lg bg-secondary p-1">
          {tabs.map(({ to, label, icon: Icon }) => (
            <Link key={to} to={to} activeOptions={{ exact: true }}
              className="flex items-center gap-2 rounded-md px-3 py-1.5 text-sm text-muted-foreground transition hover:text-foreground"
              activeProps={{ className: "bg-background text-foreground shadow-sm" }}>
              <Icon className="h-4 w-4" /><span className="hidden sm:inline">{label}</span>
            </Link>
          ))}
        </nav>}
        {!user ? (
          <div className="ml-auto flex gap-2">
            {ready && <>
              <Button asChild size="sm" variant="ghost"><Link to="/auth" search={{ mode: "login" }}>Log in</Link></Button>
              <Button asChild size="sm"><Link to="/auth" search={{ mode: "signup" }}>Sign up</Link></Button>
            </>}
          </div>
        ) : <>
        <div className="num ml-auto flex items-center gap-3 rounded-md border border-border bg-card px-2.5 py-1.5 text-[10px] sm:text-xs">
          <span className="flex items-center gap-1.5 text-muted-foreground"><Radio className="h-3.5 w-3.5 text-bull" />Live Strategies: <strong className="text-foreground">{live.length}</strong></span>
          <span className={growth >= 0 ? "text-bull" : "text-bear"}>Portfolio: {growth >= 0 ? "+" : ""}{growth.toFixed(1)}%</span>
        </div>
        <Button size="sm" variant="ghost" onClick={signOut} aria-label="Sign out" title={user.email ?? "Sign out"}><LogOut /></Button>
        </>}
      </div>
    </header>
  );
}

function asLiveInterval(value: string): "1m" | "5m" | "15m" | "30m" | "1h" | "1d" | "1wk" {
  return ["1m", "5m", "15m", "30m", "1h", "1d", "1wk"].includes(value)
    ? value as "1m" | "5m" | "15m" | "30m" | "1h" | "1d" | "1wk"
    : "1d";
}
