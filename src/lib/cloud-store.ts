import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";
import type { SavedStrategy, Settings } from "./store";

export const STRATEGIES_EVENT = "qp-strategies";

// Strategies persisted per user; setter keeps the useState-style API and syncs changes to the database.
export function useCloudStrategies() {
  const [list, setListState] = useState<SavedStrategy[]>([]);
  const [loaded, setLoaded] = useState(false);
  const prev = useRef<SavedStrategy[]>([]);

  useEffect(() => {
    supabase.from("strategies").select("data").order("updated_at", { ascending: false }).then(({ data }) => {
      const rows = (data ?? []).map((r) => r.data as unknown as SavedStrategy);
      prev.current = rows; setListState(rows); setLoaded(true);
    });
  }, []);

  const setList = useCallback((u: SavedStrategy[] | ((l: SavedStrategy[]) => SavedStrategy[])) => {
    setListState((cur) => {
      const next = typeof u === "function" ? u(cur) : u;
      const before = new Map(prev.current.map((s) => [s.id, s]));
      const changed = next.filter((s) => before.get(s.id) !== s);
      const ids = new Set(next.map((s) => s.id));
      const removed = prev.current.filter((s) => !ids.has(s.id)).map((s) => s.id);
      prev.current = next;
      void (async () => {
        if (changed.length) {
          const { error } = await supabase.from("strategies").upsert(changed.map((s) => ({
            id: s.id, data: s as unknown as Json, status: s.status, updated_at: new Date().toISOString(),
          })), { onConflict: "user_id,id" });
          if (error) console.error("Save strategies failed", error);
        }
        if (removed.length) await supabase.from("strategies").delete().in("id", removed);
        window.dispatchEvent(new Event(STRATEGIES_EVENT));
      })();
      return next;
    });
  }, []);

  return [list, setList, loaded] as const;
}

export function useCloudSettings(initial: Settings) {
  const [val, setVal] = useState<Settings>(initial);
  const ready = useRef(false);
  useEffect(() => {
    supabase.from("user_settings").select("data").maybeSingle().then(({ data }) => {
      if (data?.data) setVal((v) => ({ ...v, ...(data.data as unknown as Settings) }));
      ready.current = true;
    });
  }, []);
  useEffect(() => {
    if (!ready.current) return;
    const t = setTimeout(async () => {
      const { data: u } = await supabase.auth.getUser();
      if (!u.user) return;
      const { error } = await supabase.from("user_settings").upsert(
        { user_id: u.user.id, data: val as unknown as Json, updated_at: new Date().toISOString() },
        { onConflict: "user_id" },
      );
      if (error) console.error("Save settings failed", error);
    }, 400);
    return () => clearTimeout(t);
  }, [val]);
  return [val, setVal] as const;
}
