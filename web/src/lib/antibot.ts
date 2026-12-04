/**
 * Anti-bot client side (backend routes/antibot.ts): the server's human-check
 * settings, the signed paint ticket, the per-press commit id and the
 * Cloudflare Turnstile script. Everything is a no-op on a server without the
 * anti-bot settings (and in the mock).
 */
import { api } from "@/api";
import type { AntibotConfig } from "@/api/types";

const OFF: AntibotConfig = { turnstileSiteKey: null, stepUp: false, paintTicket: false };

let configPromise: Promise<AntibotConfig> | null = null;

/** The server's settings, read once per page load. A failed read counts as "off" and is retried next time. */
export function getAntibotConfig(): Promise<AntibotConfig> {
  configPromise ??= api.getAntibotConfig().catch(() => {
    configPromise = null;
    return OFF;
  });
  return configPromise;
}

let ticket: { value: string; expiresAt: number } | null = null;

/** The current paint ticket, fetched when missing or within a minute of expiry; null when the server needs none. */
export async function paintTicket(forceNew = false): Promise<string | null> {
  const config = await getAntibotConfig();
  if (!config.paintTicket) return null;
  if (!forceNew && ticket && ticket.expiresAt - Date.now() > 60_000) return ticket.value;
  const fresh = await api.getPaintTicket();
  ticket = { value: fresh.ticket, expiresAt: fresh.expiresAt };
  return ticket.value;
}

/** One id per paint press: the server groups the per-tile requests of one press. */
export function newCommitId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/* ---------------- Cloudflare Turnstile ---------------- */

export interface TurnstileApi {
  render(
    container: HTMLElement,
    options: {
      sitekey: string;
      callback: (token: string) => void;
      "expired-callback"?: () => void;
      "error-callback"?: () => void;
      theme?: "auto" | "light" | "dark";
      action?: string;
      appearance?: "always" | "execute" | "interaction-only";
      size?: "normal" | "flexible" | "compact";
    },
  ): string;
  reset(widgetId: string): void;
  remove(widgetId: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

export const TURNSTILE_SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

let scriptPromise: Promise<TurnstileApi> | null = null;

/** Loads the Turnstile script once (only on pages that show the check). */
export function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  scriptPromise ??= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = TURNSTILE_SCRIPT;
    script.async = true;
    script.defer = true;
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("Turnstile did not load")));
    script.onerror = () => {
      scriptPromise = null;
      script.remove();
      reject(new Error("Turnstile did not load"));
    };
    document.head.appendChild(script);
  });
  return scriptPromise;
}

/** Test hook: forget the cached config and ticket. */
export function resetAntibotForTests(): void {
  configPromise = null;
  ticket = null;
  scriptPromise = null;
}
