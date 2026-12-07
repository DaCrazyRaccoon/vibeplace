/**
 * Auto buy: the player's choice of one store upgrade to buy as soon as the
 * droplets are there. Only one upgrade can be on: a new choice replaces the old.
 *
 * It runs in the client, through the same POST /purchase as the Buy button.
 * The server does the balance check and the write under one row lock, so an
 * auto buy cannot spend more than the balance, also with two tabs open.
 * Droplets come from painting, which needs the game open, so the purchase
 * follows the droplets without a change to the server or its database. The
 * choice is kept in this browser, for each account.
 */
import { create } from "zustand";
import { toast } from "sonner";
import { api } from "@/api";
import { PRODUCT_MAX_CHARGES, PRODUCT_PAINT_CHARGES, STORE_PRODUCTS } from "@/api/types";
import { useAuthStore } from "@/stores/auth";
import { translate } from "@/i18n";
import { MAX_QUANTITY } from "@/lib/store-quantity";

/** The upgrades that can be bought again and again. */
export const AUTO_BUY_PRODUCTS: readonly number[] = [PRODUCT_MAX_CHARGES, PRODUCT_PAINT_CHARGES];

/** After a failed purchase the runner waits this long before the next try. */
export const AUTO_BUY_RETRY_MS = 60_000;

export const autoBuyStorageKey = (userId: number) => `openplace:store:auto-buy:${userId}`;

function readStored(userId: number): number[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(autoBuyStorageKey(userId)) ?? "[]");
    // One upgrade at most: a list saved with two keeps the first.
    return Array.isArray(parsed) ? AUTO_BUY_PRODUCTS.filter((id) => parsed.includes(id)).slice(0, 1) : [];
  } catch {
    return [];
  }
}

interface AutoBuyState {
  /** The account the list belongs to (null when signed out). */
  userId: number | null;
  /** The product id with auto buy on: none or one. */
  enabled: number[];
  setEnabled: (productId: number, on: boolean) => void;
}

export const useAutoBuy = create<AutoBuyState>((set, get) => ({
  userId: null,
  enabled: [],
  setEnabled: (productId, on) => {
    const { userId, enabled } = get();
    if (userId === null || !AUTO_BUY_PRODUCTS.includes(productId)) return;
    // Switching one on switches the other off.
    const next = on ? [productId] : enabled.filter((id) => id !== productId);
    try {
      window.localStorage.setItem(autoBuyStorageKey(userId), JSON.stringify(next));
    } catch {
      // Private mode: the choice lasts until the page closes.
    }
    set({ enabled: next });
  },
}));

const priceOf = (productId: number) => STORE_PRODUCTS.find((p) => p.id === productId)?.price ?? Infinity;
const nameOf = (productId: number) =>
  translate(productId === PRODUCT_MAX_CHARGES ? "store.upgrades.maxCharges.name" : "store.upgrades.paintCharges.name");

let running = false;
let pausedUntil = 0;

/** Buy what the balance pays for. One run at a time; a failure pauses it. */
async function run(): Promise<void> {
  if (running || Date.now() < pausedUntil) return;
  running = true;
  try {
    for (;;) {
      const user = useAuthStore.getState().user;
      const { userId, enabled } = useAutoBuy.getState();
      if (!user || user.id !== userId) return;
      const id = enabled[0];
      if (id === undefined || user.droplets < priceOf(id)) return;
      // One request for all that the balance pays for.
      const amount = Math.min(MAX_QUANTITY, Math.floor(user.droplets / priceOf(id)));
      // The account can change while the loop waits: never buy for another one.
      if (useAuthStore.getState().user?.id !== userId) return;
      await api.purchase({ product: amount > 1 ? { id, amount } : { id } });
      toast.success(
        amount > 1
          ? translate("store.auto.bought.many", { count: amount, name: nameOf(id) })
          : translate("store.auto.bought", { name: nameOf(id) }),
      );
      const after = await useAuthStore.getState().refresh();
      // The balance must go down, or the loop could buy on a stale number.
      if (!after || after.droplets >= user.droplets) return;
    }
  } catch {
    pausedUntil = Date.now() + AUTO_BUY_RETRY_MS;
  } finally {
    running = false;
  }
}

/**
 * Start auto buy for the app: it follows the signed-in account, its droplets
 * and the player's choices. Returns the stop function.
 */
export function startAutoBuy(): () => void {
  const follow = (userId: number | null) => {
    if (useAutoBuy.getState().userId === userId) return;
    useAutoBuy.setState({ userId, enabled: userId === null ? [] : readStored(userId) });
  };
  follow(useAuthStore.getState().user?.id ?? null);
  const stopAuth = useAuthStore.subscribe((state, prev) => {
    follow(state.user?.id ?? null);
    if (state.user && state.user.droplets !== prev.user?.droplets) void run();
  });
  const stopChoice = useAutoBuy.subscribe((state, prev) => {
    if (state.enabled !== prev.enabled) {
      // A new choice is a reason to try again now.
      pausedUntil = 0;
      void run();
    }
  });
  void run();
  return () => {
    stopAuth();
    stopChoice();
  };
}

/** Test hook: forget the pause. */
export function resetAutoBuyRunner(): void {
  pausedUntil = 0;
}
