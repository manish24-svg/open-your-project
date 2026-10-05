import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export type DeltaEnv = "prod" | "testnet";
const envSchema = z.enum(["prod", "testnet"]);
const credsSchema = { apiKey: z.string().trim().max(200).optional(), apiSecret: z.string().trim().max(200).optional(), env: envSchema.optional() };

export function toDeltaSymbol(symbol: string) {
  const base = symbol.toUpperCase().replace(/[-/]?(USDT|USD)$/, "");
  return `${base}USD`;
}

type Kind = "auth" | "balance" | "keys" | "size" | "other";
async function wrap<T>(fn: () => Promise<T>) {
  const { DeltaError } = await import("./delta.server");
  return fn().then((data) => ({ ok: true as const, data })).catch((e) => ({
    ok: false as const, kind: (e instanceof DeltaError ? e.kind : "other") as Kind,
    error: e instanceof DeltaError ? e.message : "Could not reach Delta Exchange.",
  }));
}

// Typed-in keys win; otherwise the signed-in user's saved (encrypted) keys for that environment.
async function resolveCreds(userId: string, d: { apiKey?: string | undefined; apiSecret?: string | undefined; env?: DeltaEnv | undefined }) {
  const env = d.env ?? "prod";
  if (d.apiKey && d.apiSecret) return { env, apiKey: d.apiKey, apiSecret: d.apiSecret };
  const { savedCreds } = await import("./delta.server");
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return savedCreds(supabaseAdmin, userId, env);
}

export const deltaStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object(credsSchema).parse(d ?? {}))
  .handler(async ({ data, context }) => {
    const { usdtBalance } = await import("./delta.server");
    return wrap(async () => ({ balance: await usdtBalance(await resolveCreds(context.userId, data)) }));
  });

export const placeDeltaOrder = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({
    symbol: z.string().min(1).max(20),
    side: z.enum(["buy", "sell"]),
    price: z.number().positive(),
    stopLoss: z.number().positive(),
    riskPct: z.number().min(1).max(5),
    size: z.number().int().positive().optional(),
    ...credsSchema,
  }).parse(d))
  .handler(async ({ data, context }) => {
    const { placeOrder } = await import("./delta.server");
    return wrap(async () => placeOrder(data, await resolveCreds(context.userId, data)));
  });

export const saveDeltaKeys = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ env: envSchema, apiKey: z.string().trim().min(8).max(200), apiSecret: z.string().trim().min(8).max(200) }).parse(d))
  .handler(async ({ data, context }) => {
    const { encrypt } = await import("./delta.server");
    const row = {
      user_id: context.userId, env: data.env,
      api_key_enc: await encrypt(data.apiKey), api_secret_enc: await encrypt(data.apiSecret),
      key_hint: `••••${data.apiKey.slice(-4)}`, updated_at: new Date().toISOString(),
    };
    const { error } = await context.supabase.from("delta_credentials").upsert(row, { onConflict: "user_id,env" });
    if (error) { console.error(error); throw new Error("Could not save your keys."); }
    return { keyHint: row.key_hint };
  });

export const deleteDeltaKeys = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ env: envSchema }).parse(d))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.from("delta_credentials").delete().eq("user_id", context.userId).eq("env", data.env);
    if (error) throw new Error("Could not remove keys.");
    return { ok: true };
  });
