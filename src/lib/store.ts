import { useEffect, useState } from "react";
import type { Strategy } from "./strategy";

export type StrategyStatus = "draft" | "saved" | "live";
export interface SavedStrategy {
  id: string;
  name: string;
  text: string;
  symbol: string;
  range: string;
  status: StrategyStatus;
  strategy: Strategy | null;
  weekly: number[] | null; // W1..W4 growth %
  updatedAt: number;
  paperStartedAt?: number;
  paperStartCapital?: number;
  // Execution target captured when the strategy goes live; the server bot uses it over account settings.
  execMode?: "paper" | "delta";
  deltaEnv?: "prod" | "testnet";
  riskPct?: number;
}
export interface Settings {
  tgToken: string;
  tgChatId: string;
  tgEnabled: boolean;
  paperMode: boolean;
  execMode?: "paper" | "delta";
  riskPct?: number;
  deltaEnv?: "prod" | "testnet";
}

export function useLocal<T>(key: string, initial: T) {
  const [val, setVal] = useState<T>(initial);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    try {
      const raw = localStorage.getItem(key);
      if (raw) setVal(JSON.parse(raw));
    } catch { /* ignore */ }
    setReady(true);
  }, [key]);
  useEffect(() => {
    if (ready) localStorage.setItem(key, JSON.stringify(val));
  }, [key, val, ready]);
  return [val, setVal] as const;
}

export function weeklyGrowth(equity: { time: number; value: number }[]): number[] {
  if (equity.length < 2) return [0, 0, 0, 0];
  const end = equity.at(-1)!.time, W = 7 * 86400;
  const at = (t: number) => {
    let v = equity[0]!.value;
    for (const e of equity) { if (e.time <= t) v = e.value; else break; }
    return v;
  };
  return [4, 3, 2, 1].map((k) => {
    const a = at(end - k * W), b = at(end - (k - 1) * W);
    return a ? (b / a - 1) * 100 : 0;
  });
}
