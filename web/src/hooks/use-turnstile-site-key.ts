/**
 * The Turnstile site key of this server, or null while loading and on a
 * server without the human check (and in the mock).
 */
import { useEffect, useState } from "react";
import { getAntibotConfig } from "@/lib/antibot";

export function useTurnstileSiteKey(): string | null {
  const [siteKey, setSiteKey] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void getAntibotConfig().then((config) => {
      if (alive && config.turnstileSiteKey) setSiteKey(config.turnstileSiteKey);
    });
    return () => {
      alive = false;
    };
  }, []);
  return siteKey;
}
