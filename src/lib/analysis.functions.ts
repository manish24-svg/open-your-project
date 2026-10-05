import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { callAI } from "./trading.functions";
import { getNews } from "./news.functions";

const PROMPT = `You are a senior multi-asset market analyst. You receive an asset, timeframe, computed technical indicator readings, and recent news headlines.
Return ONLY JSON:
{"sentiment":{"score":number (-100 very bearish .. 100 very bullish),"label":"Bullish"|"Bearish"|"Neutral","summary":string (2-3 sentences on how the news impacts THIS asset),"drivers":[{"headline":string,"effect":"Bullish"|"Bearish"|"Neutral"}] (max 4, only relevant ones)},
 "verdict":{"direction":"Bullish"|"Bearish"|"Sideways","confidence":number (0-100),"summary":string (3-4 sentence executive summary combining chart and news),"keyLevels":{"support":number,"resistance":number},"action":string (one short actionable line)}}
If no relevant news is provided, set sentiment Neutral with score near 0 and say so. Be concrete and decisive. Not financial advice is implied; do not add disclaimers.`;

export const runChartAnalysis = createServerFn({ method: "POST" })
  .inputValidator((d) =>
    z.object({
      asset: z.string().min(1).max(40),
      keywords: z.string().max(200),
      newsCategory: z.enum(["crypto", "metals", "forex"]),
      timeframe: z.string().max(5),
      technical: z.record(z.string(), z.union([z.string(), z.number()])),
    }).parse(d),
  )
  .handler(async ({ data }) => {
    let headlines: { title: string; source: string; impact: string }[] = [];
    let newsNote = "";
    try {
      const all = await getNews({ data: { category: data.newsCategory } });
      const re = new RegExp(data.keywords, "i");
      const rel = all.filter((n) => re.test(`${n.title} ${n.summary}`));
      headlines = (rel.length ? rel : all).slice(0, 12).map((n) => ({ title: n.title, source: n.source, impact: n.impact }));
    } catch (e) {
      newsNote = e instanceof Error ? e.message : "News unavailable";
    }
    const input = JSON.stringify({ asset: data.asset, timeframe: data.timeframe, technical: data.technical, headlines });
    const raw = await callAI(PROMPT, input);
    const res = z.object({
      sentiment: z.object({
        score: z.number().catch(0),
        label: z.enum(["Bullish", "Bearish", "Neutral"]).catch("Neutral"),
        summary: z.string().catch(""),
        drivers: z.array(z.object({ headline: z.string(), effect: z.enum(["Bullish", "Bearish", "Neutral"]).catch("Neutral") })).catch([]),
      }),
      verdict: z.object({
        direction: z.enum(["Bullish", "Bearish", "Sideways"]).catch("Sideways"),
        confidence: z.number().catch(50),
        summary: z.string().catch(""),
        keyLevels: z.object({ support: z.number().catch(0), resistance: z.number().catch(0) }).catch({ support: 0, resistance: 0 }),
        action: z.string().catch(""),
      }),
    }).parse(JSON.parse(raw));
    return { ...res, newsCount: headlines.length, newsNote };
  });
