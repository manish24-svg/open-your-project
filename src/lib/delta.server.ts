// Server-only Delta Exchange client: signing, env routing, balance and risk-sized orders.
export type DeltaEnv = "prod" | "testnet";
const BASES: Record<DeltaEnv, string[]> = {
  prod: ["https://api.india.delta.exchange"],
  testnet: ["https://cdn-ind.testnet.deltaex.org", "https://testnet-api.delta.exchange"],
};
// Testnet may use its own fixed-IP proxy; falls back to the production proxy.
export const proxyFor = (env: DeltaEnv) =>
  env === "testnet" ? process.env["DELTA_TESTNET_PROXY_URL"] || process.env["DELTA_PROXY_URL"] : process.env["DELTA_PROXY_URL"];

// Hard requirement: every Delta request MUST egress through the fixed-IP proxy tunnel.
// Never fall back to a direct connection — a random server IP fails Delta's whitelist.
export function requireProxy(env: DeltaEnv): string {
  const url = proxyFor(env);
  if (!url) {
    throw new DeltaError(
      "The secure gateway (fixed IP) is not configured yet, so Delta orders are paused. Add the proxy tunnel address and try again.",
      "other",
    );
  }
  return url;
}

export class DeltaError extends Error {
  constructor(message: string, public kind: "auth" | "balance" | "keys" | "size" | "other") { super(message); }
}
export type Creds = { apiKey?: string | undefined; apiSecret?: string | undefined; env?: DeltaEnv | undefined };

async function hmac(secret: string, msg: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(msg));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function delta(method: "GET" | "POST", path: string, body?: unknown, signed = true, creds: Creds = {}) {
  const { apiKey, apiSecret: secret } = creds;
  const payload = body ? JSON.stringify(body) : "";
  const headers: Record<string, string> = { "Content-Type": "application/json", "User-Agent": "quantprompt" };
  if (signed) {
    if (!apiKey || !secret) throw new DeltaError("Delta API keys are not connected yet.", "keys");
    const ts = Math.floor(Date.now() / 1000).toString();
    headers["api-key"] = apiKey;
    headers["timestamp"] = ts;
    headers["signature"] = await hmac(secret, method + ts + path + payload);
  }
  const env: DeltaEnv = creds.env ?? "prod";
  const proxyUrl = requireProxy(env);
  const bases = BASES[env];
  let res: { ok: boolean; status: number } = { ok: false, status: 0 }, json: any = {}, BASE = bases[0]!;
  for (let i = 0; i < bases.length; i++) {
    BASE = bases[i]!;
    const last = i === bases.length - 1;
    try {
      const { proxyFetch } = await import("./proxy-fetch.server");
      const r = await proxyFetch(proxyUrl, BASE + path, { method, headers, body: payload || null });
      res = { ok: r.status >= 200 && r.status < 300, status: r.status };
      try { json = JSON.parse(r.text); } catch { json = {}; }
      if (res.status >= 500 && !last) continue;
      break;
    } catch (e) {
      console.error("Delta network error", BASE, e);
      if (!last) continue;
      throw new DeltaError(`Could not reach Delta ${env === "testnet" ? "Testnet " : ""}through our secure gateway. Please try again in a moment.`, "other");
    }
  }
  if (!res.ok || json?.success === false) {
    const code = String(json?.error?.code ?? res.status);
    const ctx = json?.error?.context ? ` ${JSON.stringify(json.error.context).slice(0, 300)}` : "";
    const raw = ` [HTTP ${res.status} · ${code}${ctx} · ${method} ${new URL(BASE).host}${path.split("?")[0]} · ts ${headers["timestamp"] ?? "-"}]`;
    console.error("Delta error", res.status, JSON.stringify(json?.error ?? json ?? {}));
    const tag = env === "testnet" ? "[Testnet] " : "";
    if (/ip_not|whitelist/i.test(code))
      throw new DeltaError(tag + "Delta blocked our server IP. Add the gateway IP shown in Step 1 to your API key's Whitelisted IP field." + raw, "auth");
    if (/expired|timestamp/i.test(code)) throw new DeltaError(tag + "Delta rejected the request timestamp (signature expired)." + raw, "auth");
    if (res.status === 401 || /signature|api_key|unauthor/i.test(code)) throw new DeltaError(tag + "Delta rejected your API keys." + raw, "auth");
    if (/insufficient|margin|balance/i.test(code)) throw new DeltaError(tag + "Not enough balance on Delta for this order." + raw, "balance");
    throw new DeltaError(tag + "Delta request failed." + raw, "other");
  }
  return json.result;
}

export async function usdtBalance(creds: Creds) {
  const rows: any[] = await delta("GET", "/v2/wallet/balances", undefined, true, creds);
  const row = rows.find((r) => ["USDT", "USD"].includes(r.asset_symbol));
  return Number(row?.available_balance ?? 0);
}

export function toDeltaSymbol(symbol: string) {
  const base = symbol.toUpperCase().replace(/[-/]?(USDT|USD)$/, "");
  return `${base}USD`;
}

export type OrderInput = { symbol: string; side: "buy" | "sell"; price: number; stopLoss: number; riskPct: number; size?: number | undefined; reduceOnly?: boolean | undefined };

// Integer lot sizing: floor((balance * risk%) / |entry - SL| / contract_value).
export async function placeOrder(data: OrderInput, creds: Creds) {
  const productSymbol = toDeltaSymbol(data.symbol);
  const product = await delta("GET", `/v2/products/${productSymbol}`, undefined, false, { env: creds.env });
  let size = data.size;
  let balance = 0, allowedRisk = 0;
  if (!size) {
    balance = await usdtBalance(creds);
    if (balance <= 0) throw new DeltaError("Your Delta USDT balance is 0.", "balance");
    allowedRisk = balance * (data.riskPct / 100);
    const perUnitRisk = Math.abs(data.price - data.stopLoss);
    if (!perUnitRisk) throw new DeltaError("Stop loss equals entry price.", "size");
    const contractValue = Number(product.contract_value) || 1;
    size = Math.floor(allowedRisk / perUnitRisk / contractValue);
    if (size < 1) throw new DeltaError(`Risk of $${allowedRisk.toFixed(2)} is too small for one ${productSymbol} contract.`, "size");
  }
  const order = await delta("POST", "/v2/orders", { product_id: product.id, size, side: data.side, order_type: "market_order", ...(data.reduceOnly ? { reduce_only: true } : {}) }, true, creds);
  return { orderId: order.id as number, state: String(order.state), size, side: data.side, product: productSymbol,
    avgPrice: order.average_fill_price ? Number(order.average_fill_price) : null, balance, allowedRisk };
}

// AES-GCM encryption for stored user keys, keyed from the DELTA_ENC_KEY server secret.
async function encKey() {
  const raw = process.env["DELTA_ENC_KEY"];
  if (!raw) throw new Error("Encryption key missing");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
}
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export async function encrypt(text: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await encKey(), new TextEncoder().encode(text)));
  return `${b64(iv)}.${b64(ct)}`;
}
export async function decrypt(blob: string) {
  const [iv, ct] = blob.split(".");
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv!) }, await encKey(), unb64(ct!));
  return new TextDecoder().decode(pt);
}

// Loads a user's saved keys for an environment (any client able to read the row: user-scoped or admin).
export async function savedCreds(client: any, userId: string, env: DeltaEnv): Promise<Creds> {
  const { data } = await client.from("delta_credentials").select("api_key_enc, api_secret_enc").eq("user_id", userId).eq("env", env).maybeSingle();
  if (!data) return { env };
  return { env, apiKey: await decrypt(data.api_key_enc), apiSecret: await decrypt(data.api_secret_enc) };
}
