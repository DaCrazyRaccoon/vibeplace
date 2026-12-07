import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { api, ApiError } from "@/api";
import { translate as t } from "@/i18n";
import { useAuthStore } from "@/stores/auth";
import {
  AUTO_BUY_RETRY_MS,
  autoBuyStorageKey,
  resetAutoBuyRunner,
  startAutoBuy,
  useAutoBuy,
} from "@/lib/auto-buy";
import { makeUser, resetMockApi, type MockApi } from "../pages/helpers";
import { installLocalStorage } from "../components/helpers/dom";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createMockApi } = await import("../pages/helpers");
  return { ...types, API_MODE: "real", api: createMockApi() };
});

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), loading: vi.fn(() => 1), info: vi.fn(), dismiss: vi.fn() },
}));

const mockApi = api as unknown as MockApi;
const USER_ID = makeUser().id;
const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

/** A fake account: the purchase takes the droplets, refresh reads them back, and it keeps the auto buy choice. */
function account(droplets: number, choice: number | null = null) {
  let balance = droplets;
  const profile = () => makeUser({ droplets: balance, autoBuyProduct: choice });
  const setBalance = (next: number) => {
    balance = next;
    useAuthStore.setState({ user: profile() });
  };
  mockApi.setAutoBuy.mockImplementation(async (product: number | null) => {
    choice = product;
    return { success: true, autoBuyProduct: product };
  });
  mockApi.purchase.mockImplementation(async (req: { product: { id: number; amount?: number } }) => {
    const cost = 500 * (req.product.amount ?? 1);
    if (balance < cost) throw new ApiError(403, "Forbidden");
    balance -= cost;
    return { success: true };
  });
  useAuthStore.setState({
    user: profile(),
    status: "authenticated",
    refresh: vi.fn(async () => {
      const user = profile();
      useAuthStore.setState({ user });
      return user;
    }),
  });
  /** What another device did: the next answer of the server carries it. */
  const setChoice = (next: number | null) => {
    choice = next;
    useAuthStore.setState({ user: profile() });
  };
  return { setBalance, setChoice, balance: () => balance, choice: () => choice };
}

describe("auto buy", () => {
  let stop: () => void = () => {};

  beforeEach(() => {
    vi.clearAllMocks();
    resetMockApi(mockApi);
    installLocalStorage();
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    useAutoBuy.setState({ userId: null, enabled: [] });
    resetAutoBuyRunner();
  });

  afterEach(() => {
    stop();
    vi.useRealTimers();
  });

  it("is off by default: droplets alone buy nothing", async () => {
    const acct = account(5000);
    stop = startAutoBuy();
    acct.setBalance(6000);
    await flush();
    expect(useAutoBuy.getState().enabled).toEqual([]);
    expect(mockApi.purchase).not.toHaveBeenCalled();
  });

  it("buys when the choice goes on, with all the balance pays for in one request", async () => {
    const acct = account(1700);
    stop = startAutoBuy();
    useAutoBuy.getState().setEnabled(70, true);
    await flush();
    expect(mockApi.purchase).toHaveBeenCalledTimes(1);
    expect(mockApi.purchase).toHaveBeenCalledWith({ product: { id: 70, amount: 3 } });
    expect(acct.balance()).toBe(200);
    expect(toast.success).toHaveBeenCalledWith(
      t("store.auto.bought.many", { count: 3, name: t("store.upgrades.maxCharges.name") }),
    );
  });

  it("waits below the price and buys when the droplets arrive", async () => {
    const acct = account(499);
    stop = startAutoBuy();
    useAutoBuy.getState().setEnabled(80, true);
    await flush();
    expect(mockApi.purchase).not.toHaveBeenCalled();
    acct.setBalance(500);
    await flush();
    expect(mockApi.purchase).toHaveBeenCalledWith({ product: { id: 80 } });
    expect(toast.success).toHaveBeenCalledWith(t("store.auto.bought", { name: t("store.upgrades.paintCharges.name") }));
    expect(acct.balance()).toBe(0);
  });

  it("only one upgrade is on: a new choice switches the other off", async () => {
    const acct = account(0);
    stop = startAutoBuy();
    useAutoBuy.getState().setEnabled(70, true);
    useAutoBuy.getState().setEnabled(80, true);
    expect(useAutoBuy.getState().enabled).toEqual([80]);
    await flush();
    expect(mockApi.setAutoBuy.mock.calls.map((c) => c[0])).toEqual([70, 80]);
    expect(acct.choice()).toBe(80);
    expect(window.localStorage.getItem(autoBuyStorageKey(USER_ID))).toBeNull();
    acct.setBalance(1600);
    await flush();
    await flush();
    expect(mockApi.purchase.mock.calls.map((c) => c[0])).toEqual([{ product: { id: 80, amount: 3 } }]);
    expect(acct.balance()).toBe(100);
    useAutoBuy.getState().setEnabled(70, false);
    expect(useAutoBuy.getState().enabled).toEqual([80]);
  });

  it("a choice an older version kept in the browser moves to the account once; two saved upgrades keep one", async () => {
    window.localStorage.setItem(autoBuyStorageKey(USER_ID), JSON.stringify([70, 80]));
    const acct = account(0);
    stop = startAutoBuy();
    expect(useAutoBuy.getState().enabled).toEqual([70]);
    await flush();
    expect(mockApi.setAutoBuy).toHaveBeenCalledExactlyOnceWith(70);
    expect(acct.choice()).toBe(70);
    expect(window.localStorage.getItem(autoBuyStorageKey(USER_ID))).toBeNull();
  });

  it("the account's choice wins over an old one in the browser", async () => {
    window.localStorage.setItem(autoBuyStorageKey(USER_ID), JSON.stringify([70]));
    account(0, 80);
    stop = startAutoBuy();
    await flush();
    expect(useAutoBuy.getState().enabled).toEqual([80]);
    expect(mockApi.setAutoBuy).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(autoBuyStorageKey(USER_ID))).toBeNull();
  });

  it("follows a choice made on another device", async () => {
    const acct = account(600);
    stop = startAutoBuy();
    acct.setChoice(70);
    await flush();
    expect(useAutoBuy.getState().enabled).toEqual([70]);
    expect(mockApi.purchase).toHaveBeenCalledWith({ product: { id: 70 } });
    acct.setChoice(null);
    expect(useAutoBuy.getState().enabled).toEqual([]);
    expect(mockApi.setAutoBuy).not.toHaveBeenCalled();
  });

  it("a choice the server refuses goes back and says so", async () => {
    account(0, 80);
    stop = startAutoBuy();
    mockApi.setAutoBuy.mockRejectedValue(new ApiError(500, "down"));
    useAutoBuy.getState().setEnabled(70, true);
    expect(useAutoBuy.getState().enabled).toEqual([70]);
    await flush();
    expect(useAutoBuy.getState().enabled).toEqual([80]);
    expect(useAuthStore.getState().user?.autoBuyProduct).toBe(80);
    expect(toast.error).toHaveBeenCalledWith(t("store.auto.saveError"));
  });

  it("switched off again, it stops buying", async () => {
    const acct = account(100);
    stop = startAutoBuy();
    useAutoBuy.getState().setEnabled(70, true);
    useAutoBuy.getState().setEnabled(70, false);
    acct.setBalance(5000);
    await flush();
    expect(mockApi.purchase).not.toHaveBeenCalled();
  });

  it("a failed purchase pauses the runner; it does not loop", async () => {
    vi.useFakeTimers();
    const acct = account(100);
    stop = startAutoBuy();
    useAutoBuy.getState().setEnabled(70, true);
    mockApi.purchase.mockRejectedValue(new ApiError(500, "down"));
    acct.setBalance(600);
    await flush();
    acct.setBalance(700);
    await flush();
    expect(mockApi.purchase).toHaveBeenCalledTimes(1);
    expect(toast.success).not.toHaveBeenCalled();
    vi.setSystemTime(Date.now() + AUTO_BUY_RETRY_MS + 1);
    mockApi.purchase.mockResolvedValue({ success: true });
    acct.setBalance(800);
    await flush();
    expect(mockApi.purchase).toHaveBeenCalledTimes(2);
  });

  it("stops when the balance does not go down after a purchase", async () => {
    account(5000);
    mockApi.purchase.mockResolvedValue({ success: true });
    stop = startAutoBuy();
    useAutoBuy.setState({ enabled: [70, 80] });
    await flush();
    expect(mockApi.purchase).toHaveBeenCalledTimes(1);
  });

  it("keeps the choice on the account", async () => {
    const acct = account(0);
    stop = startAutoBuy();
    useAutoBuy.getState().setEnabled(80, true);
    await flush();
    expect(acct.choice()).toBe(80);
    expect(useAuthStore.getState().user?.autoBuyProduct).toBe(80);
    stop();
    useAutoBuy.setState({ userId: null, enabled: [] });
    stop = startAutoBuy();
    expect(useAutoBuy.getState().enabled).toEqual([80]);
    // Another account starts with nothing on.
    useAuthStore.setState({ user: makeUser({ id: USER_ID + 1 }) });
    expect(useAutoBuy.getState().enabled).toEqual([]);
    // Signed out: no list, and a choice is not taken.
    useAuthStore.setState({ user: null, status: "unauthenticated" });
    useAutoBuy.getState().setEnabled(70, true);
    expect(useAutoBuy.getState().enabled).toEqual([]);
  });

  it("ignores stored junk and products that are not upgrades", () => {
    window.localStorage.setItem(autoBuyStorageKey(USER_ID), JSON.stringify([110, 80, "x"]));
    account(0);
    stop = startAutoBuy();
    expect(useAutoBuy.getState().enabled).toEqual([80]);
    useAutoBuy.getState().setEnabled(110, true);
    expect(useAutoBuy.getState().enabled).toEqual([80]);
    window.localStorage.setItem(autoBuyStorageKey(USER_ID + 5), "{not json");
    useAuthStore.setState({ user: makeUser({ id: USER_ID + 5 }) });
    expect(useAutoBuy.getState().enabled).toEqual([]);
  });
});
