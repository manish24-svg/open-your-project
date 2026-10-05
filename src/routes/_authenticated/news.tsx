import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { useState } from "react";
import { Bitcoin, Gem, DollarSign, RefreshCw, ExternalLink } from "lucide-react";
import { getNews, type Impact } from "@/lib/news.functions";

export const Route = createFileRoute("/_authenticated/news")({
  head: () => ({
    meta: [
      { title: "News Terminal — Quantprompt" },
      { name: "description", content: "Live market-moving news for crypto, metals & commodities, and forex with High, Medium and Low impact ratings." },
      { property: "og:title", content: "News Terminal — Quantprompt" },
      { property: "og:description", content: "Live impact-rated news feed for crypto, metals and forex traders." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: NewsTerminal,
});

const CATS = [
  { id: "crypto", label: "Crypto Impact", icon: Bitcoin },
  { id: "metals", label: "Metal Impact", icon: Gem },
  { id: "forex", label: "Forex Impact", icon: DollarSign },
] as const;
type Cat = (typeof CATS)[number]["id"];

const impactStyle: Record<Impact, string> = {
  High: "bg-bear/15 text-bear border-bear/40",
  Medium: "bg-chart-4/15 text-chart-4 border-chart-4/40",
  Low: "bg-muted text-muted-foreground border-border",
};

function ago(t: number) {
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
}

function NewsTerminal() {
  const [cat, setCat] = useState<Cat>("crypto");
  const [filter, setFilter] = useState<Impact | "All">("All");
  const fetchNews = useServerFn(getNews);
  const q = useQuery({
    queryKey: ["news", cat],
    queryFn: () => fetchNews({ data: { category: cat } }),
    refetchInterval: 60_000,
    placeholderData: keepPreviousData,
    retry: 4,
    retryDelay: (n) => Math.min(2000 * 2 ** n, 15000),
  });
  const items = (q.data ?? []).filter((n) => filter === "All" || n.impact === filter);
  const counts = { High: 0, Medium: 0, Low: 0 } as Record<Impact, number>;
  (q.data ?? []).forEach((n) => counts[n.impact]++);

  return (
    <main className="mx-auto max-w-[1500px] px-5 py-6">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">News Terminal</h1>
          <p className="text-sm text-muted-foreground">Live market news from Finnhub, rated by likely price impact. Refreshes every minute.</p>
        </div>
        <button onClick={() => q.refetch()} className="num flex items-center gap-2 text-xs text-muted-foreground hover:text-foreground">
          <RefreshCw className={`h-3.5 w-3.5 ${q.isFetching ? "animate-spin" : ""}`} />
          {q.dataUpdatedAt ? `Updated ${new Date(q.dataUpdatedAt).toLocaleTimeString()}` : "Loading…"}
        </button>
      </div>

      <div className="mb-4 flex flex-wrap gap-2">
        {CATS.map(({ id, label, icon: Icon }) => (
          <button key={id} onClick={() => setCat(id)}
            className={`flex items-center gap-2 rounded-lg border px-4 py-2 text-sm transition ${cat === id ? "border-primary bg-primary/10 text-foreground shadow-glow" : "border-border bg-card text-muted-foreground hover:text-foreground"}`}>
            <Icon className="h-4 w-4" />{label}
          </button>
        ))}
      </div>

      <div className="mb-5 flex flex-wrap gap-2">
        {(["All", "High", "Medium", "Low"] as const).map((f) => (
          <button key={f} onClick={() => setFilter(f)}
            className={`num rounded-md px-3 py-1 text-xs transition ${filter === f ? "bg-foreground text-background" : "bg-secondary text-muted-foreground hover:text-foreground"}`}>
            {f}{f !== "All" && ` · ${counts[f]}`}
          </button>
        ))}
      </div>

      {q.isError && !q.data && <p className="rounded-lg border border-border bg-card p-3 text-sm text-muted-foreground">Live news is briefly unavailable — we will keep retrying automatically.</p>}
      {q.isLoading ? (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{Array.from({ length: 9 }).map((_, i) => <div key={i} className="h-32 animate-pulse rounded-xl bg-card" />)}</div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {items.map((n) => (
            <a key={n.id} href={n.link} target="_blank" rel="noreferrer"
              className="group flex flex-col rounded-xl border border-border bg-card p-4 transition hover:border-primary/60">
              <div className="mb-2 flex items-center gap-2">
                <span className={`num rounded border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${impactStyle[n.impact]}`}>{n.impact} impact</span>
                {n.tags.map((t) => <span key={t} className="num rounded bg-secondary px-1.5 py-0.5 text-[10px] text-secondary-foreground">{t}</span>)}
              </div>
              <h3 className="text-[15px] font-medium leading-snug">{n.title}</h3>
              {n.summary && n.summary !== n.title && <p className="mt-1.5 line-clamp-3 flex-1 text-xs leading-relaxed text-muted-foreground">{n.summary}</p>}
              {(!n.summary || n.summary === n.title) && <div className="flex-1" />}
              <div className="num mt-3 flex items-center justify-between text-xs text-muted-foreground">
                <span>{n.source} · {ago(n.published)}</span>
                <ExternalLink className="h-3.5 w-3.5 opacity-0 transition group-hover:opacity-100" />
              </div>
            </a>
          ))}
          {!items.length && <p className="text-sm text-muted-foreground">No headlines match this filter right now.</p>}
        </div>
      )}
    </main>
  );
}
