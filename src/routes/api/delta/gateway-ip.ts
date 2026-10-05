import { createFileRoute } from "@tanstack/react-router";

// Returns the public egress IP Delta requests leave from (detected live through the proxy tunnel).
const cache: Record<string, { ip: string; at: number } | undefined> = {};
const TTL = 10 * 60 * 1000;

async function detectIp(env: "prod" | "testnet"): Promise<{ ip: string; viaProxy: boolean }> {
  const proxyUrl = env === "testnet" ? process.env["DELTA_TESTNET_PROXY_URL"] || process.env["DELTA_PROXY_URL"] : process.env["DELTA_PROXY_URL"];
  // Strict: never report a direct egress IP — Delta whitelists the proxy IP only.
  if (!proxyUrl) throw new Error("Proxy tunnel not configured");
  const target = "https://api.ipify.org?format=json";
  const { proxyFetch } = await import("@/lib/proxy-fetch.server");
  const r = await proxyFetch(proxyUrl, target, { method: "GET", headers: { Accept: "application/json", "User-Agent": "quantprompt" }, body: null });
  return { ip: String(JSON.parse(r.text).ip), viaProxy: true };
}

export const Route = createFileRoute("/api/delta/gateway-ip")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const env = new URL(request.url).searchParams.get("env") === "testnet" ? "testnet" : "prod";
        try {
          const hit = cache[env];
          if (!hit || Date.now() - hit.at > TTL) {
            const { ip, viaProxy } = await detectIp(env);
            if (!/^[0-9a-f.:]+$/i.test(ip)) throw new Error("Unexpected IP format");
            cache[env] = { ip, at: Date.now() };
            if (!viaProxy) console.warn(`No proxy set for ${env} — reporting direct egress IP`);
          }
          return Response.json({ ip: cache[env]!.ip, env }, { headers: { "Cache-Control": "no-store" } });
        } catch (e) {
          console.error("Gateway IP detection failed", e);
          return Response.json({ error: "Could not detect gateway IP" }, { status: 502 });
        }
      },
    },
  },
});
