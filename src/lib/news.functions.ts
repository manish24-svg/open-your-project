import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

export type Impact = "High" | "Medium" | "Low";
export interface NewsItem {
  id: string;
  title: string;
  source: string;
  link: string;
  summary: string;
  published: number;
  impact: Impact;
  tags: string[];
}

const QUERIES = {
  crypto: "bitcoin OR ethereum OR crypto OR solana OR stablecoin",
  metals: "gold price OR silver price OR crude oil OR copper OR commodities OR OPEC",
  forex: "forex OR dollar index OR EUR/USD OR yen OR central bank rate OR rupee",
} as const;

const HIGH = /\b(fed|fomc|rate (hike|cut)|interest rate|cpi|inflation|sec|etf|ban|crash|plunge|soar|surge|record|war|sanction|opec|default|recession|tariff|hack|liquidat|halving|emergency|rbi|ecb|boj)\w*/i;
const MED = /\b(rally|drop|fall|rise|gain|slump|jump|forecast|outlook|demand|supply|jobs|payroll|gdp|earnings|approv|regulat|reserve|volatil|break)\w*/i;
const TAGS: [RegExp, string][] = [
  [/bitcoin|btc/i, "BTC"], [/ether|eth\b/i, "ETH"], [/solana|sol\b/i, "SOL"], [/gold/i, "XAU"], [/silver/i, "XAG"],
  [/oil|crude|brent|opec/i, "OIL"], [/copper/i, "COPPER"], [/dollar|usd/i, "USD"], [/euro|eur\b/i, "EUR"],
  [/yen|jpy/i, "JPY"], [/pound|gbp|sterling/i, "GBP"], [/rupee|inr/i, "INR"], [/fed|fomc/i, "FED"],
];

function decode(s: string) {
  return s.replace(/<!\[CDATA\[|\]\]>/g, "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
}

const METALS = /\b(gold|silver|platinum|palladium|copper|metal|bullion|commodit|crude|oil|brent|wti|opec|xau|xag|aluminium|aluminum|nickel|iron ore|lithium)/i;
const FOREX = /\b(forex|fx|currenc|dollar|usd|euro|eur|yen|jpy|sterling|pound|gbp|yuan|rupee|franc|fed|ecb|boj|boe|rbi|central bank|interest rate|treasury yield|inflation|cpi|payroll|tariff)/i;
const strip = (h: string) => decode(h.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

async function finnhub(category: string, token: string) {
  const res = await fetch(`https://finnhub.io/api/v1/news?category=${category}&token=${token}`);
  if (!res.ok) throw new Error(`Finnhub ${res.status}`);
  return (await res.json()) as { id: number; headline: string; source: string; summary: string; url: string; datetime: number }[];
}

export const getNews = createServerFn({ method: "GET" })
  .inputValidator((d) => z.object({ category: z.enum(["crypto", "metals", "forex"]) }).parse(d))
  .handler(async ({ data }): Promise<NewsItem[]> => {
    const token = process.env["FINNHUB_API_KEY"];
    if (!token) throw new Error("News service is not configured.");
    let raw;
    if (data.category === "metals") {
      const [g, f] = await Promise.allSettled([finnhub("general", token), finnhub("forex", token)]);
      const all = [...(g.status === "fulfilled" ? g.value : []), ...(f.status === "fulfilled" ? f.value : [])];
      if (!all.length) throw new Error("Live news is temporarily unavailable. Retrying…");
      raw = all.filter((n) => METALS.test(`${n.headline} ${n.summary}`));
    } else if (data.category === "forex") {
      const [f, g] = await Promise.allSettled([finnhub("forex", token), finnhub("general", token)]);
      const fx = f.status === "fulfilled" ? f.value : [];
      const gen = g.status === "fulfilled" ? g.value.filter((n) => FOREX.test(`${n.headline} ${n.summary}`)) : [];
      if (!fx.length && !gen.length && f.status === "rejected") throw new Error("Live news is temporarily unavailable. Retrying…");
      raw = [...fx, ...gen];
    } else {
      raw = await finnhub(data.category, token);
    }
    const seen = new Set<number>();
    return raw.filter((n) => n.headline && !seen.has(n.id) && seen.add(n.id)).slice(0, 60).map((n) => {
      const title = strip(n.headline);
      const summary = strip(n.summary ?? "").slice(0, 220);
      const text = `${title} ${summary}`;
      return {
        id: String(n.id), title, summary, source: n.source || "News", link: n.url,
        published: n.datetime * 1000,
        impact: (HIGH.test(title) ? "High" : MED.test(text) ? "Medium" : "Low") as Impact,
        tags: TAGS.filter(([r]) => r.test(text)).map(([, t]) => t).slice(0, 3),
      };
    }).sort((a, b) => b.published - a.published);
  });
