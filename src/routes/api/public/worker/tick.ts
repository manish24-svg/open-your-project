import { createFileRoute } from "@tanstack/react-router";
import { runBacktest, stopPriceAt, type Strategy } from "@/lib/strategy";
import { asInterval, getCandles } from "@/lib/candles";
import type { SavedStrategy, Settings } from "@/lib/store";

// 24/7 bot engine: called every minute by the database scheduler. Evaluates every live strategy
// on its latest CLOSED candle and places paper or Delta orders, independent of any browser.
export const Route = createFileRoute("/api/public/worker/tick")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const { data: cfg } = await supabaseAdmin.from("app_config").select("value").eq("key", "worker_secret").maybeSingle();
        const given = request.headers.get("x-worker-secret");
        if (!cfg?.value || !given || given !== cfg.value) return new Response("Unauthorized", { status: 401 });

        const { data: rows, error } = await supabaseAdmin.from("strategies").select("*").eq("status", "live").limit(200);
        if (error) { console.error(error); return Response.json({ ok: false }, { status: 500 }); }
        const userIds = [...new Set((rows ?? []).map((r) => r.user_id))];
        const { data: settingsRows } = userIds.length
          ? await supabaseAdmin.from("user_settings").select("user_id, data").in("user_id", userIds)
          : { data: [] as { user_id: string; data: unknown }[] };
        const settingsBy = new Map((settingsRows ?? []).map((r) => [r.user_id, r.data as Settings]));

        const results = await Promise.allSettled((rows ?? []).map((row) => runOne(supabaseAdmin, row, settingsBy.get(row.user_id) ?? ({} as Settings))));
        return Response.json({ ok: true, processed: results.length, failed: results.filter((r) => r.status === "rejected").length });
      },
    },
  },
});

async function runOne(db: any, row: any, settings: Settings) {
  const s = row.data as SavedStrategy;
  const strat = s.strategy as Strategy | null;
  if (!strat) return;
  const candles = (await getCandles(s.symbol, asInterval(s.range))).slice(0, -1); // drop forming candle
  const last = candles.at(-1);
  if (!last || (row.last_candle && last.time <= Number(row.last_candle))) return;

  const result = runBacktest(candles, strat, s.paperStartCapital ?? 10000, s.paperStartedAt);
  const holding = row.position_entry != null;
  // Strategy snapshot (taken at go-live) wins; account settings are the fallback for older strategies.
  const mode = (s.execMode ?? settings.execMode) === "delta" ? "delta" : "paper";
  const env = s.deltaEnv ?? settings.deltaEnv ?? "prod";
  const riskPct = s.riskPct ?? settings.riskPct ?? 1;
  const update: Record<string, unknown> = { last_candle: last.time, last_run_at: new Date().toISOString(), last_error: null };
  const log = (side: "buy" | "sell", status: string, extra: Record<string, unknown> = {}) =>
    db.from("trade_logs").insert({ user_id: row.user_id, strategy_id: row.id, strategy_name: s.name, symbol: s.symbol, side, price: last.close, mode, env: mode === "delta" ? env : null, status, ...extra });

  // Position direction lives in the sign of position_size (+ long, − short). Legacy rows with 0 = long.
  const cur: "long" | "short" | null = row.position_entry == null ? null : Number(row.position_size) < 0 ? "short" : "long";
  const want: "long" | "short" | null = result.openEntry?.side ?? null;
  // State-machine lock: while a position is active, no new entries or reversals are evaluated —
  // only a flat transition (bracket exit) is allowed. Scanning resumes once size returns to zero.
  const is_position_active = cur !== null;
  const actions: { side: "buy" | "sell"; open: "long" | "short" | null }[] = [];
  if (is_position_active) {
    if (want === null) actions.push({ side: cur === "long" ? "sell" : "buy", open: null }); // close / cover
  } else if (want) {
    actions.push({ side: want === "long" ? "buy" : "sell", open: want }); // open new
  }
  const side: "buy" | "sell" | null = actions.at(-1)?.side ?? null;
  for (const act of actions) {
    if (update["last_error"]) break;
    if (mode === "paper") {
      await log(act.side, "paper", { message: act.open ? `Open ${act.open}` : "Close position" });
      Object.assign(update, act.open ? { position_entry: last.close, position_size: act.open === "long" ? 1 : -1 } : { position_entry: null, position_size: 0 });
    } else {
      const { placeOrder, savedCreds, DeltaError } = await import("@/lib/delta.server");
      try {
        const creds = await savedCreds(db, row.user_id, env);
        const sl = stopPriceAt(candles, candles.length - 1, strat, last.close, act.open ?? "long");
        const closeSize = Math.abs(Number(row.position_size)) || undefined;
        const r = await placeOrder({ symbol: s.symbol, side: act.side, price: last.close, stopLoss: sl, riskPct,
          ...(act.open ? {} : { size: closeSize, reduceOnly: true }) }, creds);
        await log(act.side, "filled", { size: r.size, price: r.avgPrice ?? last.close, message: `${act.open ? `Open ${act.open}` : "Close"} · Order #${r.orderId} ${r.state}${r.allowedRisk ? ` · risk $${r.allowedRisk.toFixed(2)} of $${r.balance.toFixed(2)}` : ""}` });
        Object.assign(update, act.open ? { position_entry: r.avgPrice ?? last.close, position_size: act.open === "long" ? r.size : -r.size } : { position_entry: null, position_size: 0 });
      } catch (e) {
        const msg = e instanceof DeltaError ? e.message : "Unexpected error placing order";
        console.error("Bot order failed", row.id, e);
        await log(act.side, "failed", { message: msg });
        update["last_error"] = msg;
      }
    }
  }

  if (side) {
    if (settings.tgEnabled && settings.tgToken && settings.tgChatId && update["last_error"] == null) {
      const text = `<b>${side === "buy" ? "🟢 BUY" : "🔴 SELL"} ${s.symbol} @ ${last.close.toFixed(2)}</b> — ${s.name} (${mode === "delta" ? (env === "testnet" ? "Delta Demo" : "Delta Real") : "paper"})`;
      await fetch(`https://api.telegram.org/bot${settings.tgToken}/sendMessage`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: settings.tgChatId, text, parse_mode: "HTML" }),
      }).catch(() => undefined);
    }
  }
  await db.from("strategies").update(update).eq("user_id", row.user_id).eq("id", row.id);
}
