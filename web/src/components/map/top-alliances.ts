/**
 * The level 10 alliances (GET /alliance-levels/top) for the crest by their
 * name: fetched once and kept for five minutes, shared by every crest.
 */
import { useEffect, useState } from "react";
import { api, type TopAlliance } from "@/api";

const KEEP_MS = 5 * 60 * 1000;
let cache: { at: number; list: Promise<TopAlliance[]> } | null = null;
const listeners = new Set<(list: TopAlliance[]) => void>();
let latest: TopAlliance[] = [];

function load(): Promise<TopAlliance[]> {
  if (!cache || Date.now() - cache.at >= KEEP_MS) {
    const list = api
      .getTopAlliances()
      .then((res) => res.alliances)
      .catch(() => {
        cache = null;
        return latest;
      });
    cache = { at: Date.now(), list };
    void list.then((value) => {
      latest = value;
      for (const listener of listeners) listener(value);
    });
  }
  return cache.list;
}

/** Forgets the list (tests). */
export function resetTopAlliances(): void {
  cache = null;
  latest = [];
}

export function useTopAlliances(): TopAlliance[] {
  const [list, setList] = useState(latest);
  useEffect(() => {
    listeners.add(setList);
    void load();
    return () => {
      listeners.delete(setList);
    };
  }, []);
  return list;
}
