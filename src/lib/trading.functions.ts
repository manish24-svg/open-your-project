import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { strategySchema, type Candle } from "./strategy";
import { getCandles } from "./candles";

const SYSTEM = `You convert natural-language trading strategies into strict JSON. Long-only. Input may be English or Hinglish (Hindi in Latin script, e.g. 'jab RSI 30 se neeche jaye tab kharido, 70 ke upar becho'); kharido/lo = buy, becho = sell, neeche = below, upar = above. Write name and summary in English.
Return ONLY a JSON object, no prose, with shape:
{"name":string,"summary":string (one sentence),
 "entry":{"logic":"all"|"any","conditions":[Condition]},
 "exit":{"logic":"all"|"any","conditions":[Condition]},
 "stopLossPct":number|null,"takeProfitPct":number|null,
 "stopLossPoints":number|null,"takeProfitPoints":number|null,"riskRewardRatio":number|null}
Condition = {"left":Operand,"op":"<"|">"|"crosses_above"|"crosses_below"|"confirms_above"|"confirms_below"|"rejects_above"|"rejects_below","right":Operand}
Operand = {"type":"PRICE"|"RSI"|"SMA"|"EMA"|"MACD"|"MACD_SIGNAL"|"VALUE","period":number|null,"value":number|null}
Use VALUE with "value" for constants. Default RSI period 14. Auto-select indicators and periods without asking. Risk values supplied under Additional details are mandatory and exact: put percentages in stopLossPct/takeProfitPct, points in stopLossPoints/takeProfitPoints, and convert RR such as 1:3 to riskRewardRatio 3. Never invent or replace these values. If one of SL/TP is omitted, derive it from RR and the supplied counterpart in the same unit. If no exit is given, infer a sensible opposite exit.`;

export async function callAI(instructions: string, input: string): Promise<string> {
  const apiKey = process.env['LOVABLE_API_KEY'];
  if (!apiKey) throw new Error("AI is not configured.");
  const res = await fetch("https://ai.gateway.lovable.dev/v1/responses", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Lovable-API-Key": apiKey, "X-Lovable-AIG-SDK": "fetch" },
    body: JSON.stringify({
      model: "openai/gpt-6-astra", instructions, input, stream: true, store: false,
      reasoning: { effort: "low", summary: "auto" }, include: ["reasoning.encrypted_content"],
    }),
  });
  if (!res.ok || !res.body) {
    const body = await res.text().catch(() => "");
    if (res.status === 429) throw new Error("Too many requests. Please wait a moment and try again.");
    if (res.status === 402) throw new Error("AI credits are exhausted. Add credits in workspace settings.");
    throw new Error(`AI request failed (${res.status}). ${body.slice(0, 200)}`);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "", text = "", streamErr = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      try {
        const ev = JSON.parse(payload);
        if (ev.type === "response.output_text.delta") text += ev.delta ?? "";
        else if (ev.type === "error" || ev.type === "response.failed")
          streamErr = ev.error?.message ?? ev.response?.error?.message ?? "AI error";
      } catch { /* ignore */ }
    }
  }
  if (!text) throw new Error(streamErr || "The AI returned an empty response.");
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) throw new Error("Could not understand the strategy. Try rephrasing.");
  return match[0];
}

export const parseStrategy = createServerFn({ method: "POST" })
  .inputValidator((d) => z.object({ text: z.string().min(3).max(4000) }).parse(d))
  .handler(async ({ data }) => {
    const raw = await callAI(SYSTEM, data.text);
    const parsed = strategySchema.safeParse(JSON.parse(raw));
    if (!parsed.success) throw new Error("Could not convert this strategy into rules. Try rephrasing.");
    return parsed.data;
  });

const ANALYZE = `You check whether a trading strategy description (English, Hinglish or Hindi) already specifies these details. Return ONLY JSON:
{"timeframe":"1m"|"5m"|"15m"|"30m"|"1h"|"1d"|null,
 "hasRisk":boolean (stop loss or risk % given),
 "hasTarget":boolean (take profit / target given),
 "hasIndicatorConfig":boolean (every indicator mentioned has its length/period given, or no indicator needs one; plain price levels count as true),
 "language":"hinglish"|"hindi"|"english"}
Map "15 min"/"15 minute" to "15m", "hourly"/"1 ghanta" to "1h", "daily"/"din" to "1d". Unsupported timeframes: pick the nearest supported one.`;

export const analyzeStrategy = createServerFn({ method: "POST" })
  .inputValidator((d) => z.object({ text: z.string().min(3).max(2000) }).parse(d))
  .handler(async ({ data }) => {
    const raw = await callAI(ANALYZE, data.text);
    return z.object({
      timeframe: z.enum(["1m", "5m", "15m", "30m", "1h", "1d"]).nullable().catch(null),
      hasRisk: z.boolean().catch(false),
      hasTarget: z.boolean().catch(false),
      hasIndicatorConfig: z.boolean().catch(false),
      language: z.enum(["hinglish", "hindi", "english"]).catch("hinglish"),
    }).parse(JSON.parse(raw));
  });

export const fetchCandles = createServerFn({ method: "GET" })
  .inputValidator((d) =>
    z.object({
      symbol: z.string().min(1).max(20).regex(/^[A-Za-z0-9.\-^=]+$/),
      range: z.enum(["1d", "5d", "1mo", "3mo", "6mo", "1y", "2y", "5y"]).optional(),
      interval: z.enum(["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1wk"]),
      period: z.enum(["7d", "30d", "3mo", "6mo", "1y", "2y", "all"]).optional(),
      startDate: z.number().int().nonnegative().optional(),
      endDate: z.number().int().positive().optional(),
    }).parse(d),
  )
  .handler(async ({ data }): Promise<Candle[]> => getCandles(data.symbol, data.interval, data.range, data.period, data.startDate, data.endDate));
