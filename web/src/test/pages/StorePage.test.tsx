import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { api, ApiError } from "@/api";
import type { MeProfile } from "@/api/types";
import { COUNTRIES } from "@/game/countries";
import { encodeFlagsBitmap } from "@/game/flags";
import { PAID_INDICES, PALETTE, applyPalette } from "@/game/palette";
import { translate as t } from "@/i18n";
import { useAuthStore } from "@/stores/auth";
import StorePage from "@/pages/StorePage";
import { MAX_QUANTITY, parseQuantity } from "@/lib/store-quantity";
import { useAutoBuy } from "@/lib/auto-buy";
import { deferred, makeUser, renderAt, resetMockApi, type MockApi } from "./helpers";
import { builtInColors, paletteWith } from "../helpers/palette";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createMockApi } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createMockApi() };
});

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), loading: vi.fn(() => 1), info: vi.fn(), dismiss: vi.fn() },
}));

const mockApi = api as unknown as MockApi;
const refreshMock = vi.fn();
const PAID = PALETTE.filter((c) => c.access === "paid");
const AUSTRALIA = COUNTRIES.find((c) => c.name === "Australia")!;
const BELGIUM = COUNTRIES.find((c) => c.name === "Belgium")!;
const fmt = (n: number) => n.toLocaleString();

function withUser(overrides: Partial<MeProfile> = {}) {
  const user = makeUser({ droplets: 50_000, ...overrides });
  useAuthStore.setState({ user, status: "authenticated", refresh: refreshMock });
  return user;
}

function cardFor(name: string) {
  return within(screen.getByText(name).closest("[data-slot=card]") as HTMLElement);
}

function rowFor(label: string) {
  return within(screen.getByText(label).closest("li") as HTMLElement);
}

describe("StorePage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetMockApi(mockApi);
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    refreshMock.mockResolvedValue(makeUser());
    mockApi.setAutoBuy.mockImplementation(async (product: number | null) => ({ success: true, autoBuyProduct: product }));
  });

  it("shows the signed-out empty state without a user", () => {
    useAuthStore.setState({ user: null, status: "unauthenticated" });
    renderAt(<StorePage />, "/store");
    expect(screen.getByText(t("store.signedOut"))).toBeInTheDocument();
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
  });

  describe("header and tabs", () => {
    it("shows the balance and defaults to the upgrades tab", () => {
      withUser({ droplets: 1234 });
      renderAt(<StorePage />, "/store");
      expect(screen.getByRole("heading", { name: t("store.title") })).toBeInTheDocument();
      expect(screen.getByText(t("store.balance", { droplets: fmt(1234) }))).toBeInTheDocument();
      expect(screen.getByRole("tab", { name: t("store.tabs.upgrades") })).toHaveAttribute("aria-selected", "true");
      expect(screen.getByText(t("store.upgrades.maxCharges.name"))).toBeInTheDocument();
      expect(screen.queryByText(t("store.flags.search"))).not.toBeInTheDocument();
    });

    it("selects the tab named in ?tab= and falls back to upgrades for unknown values", () => {
      withUser();
      const first = renderAt(<StorePage />, "/store?tab=flags");
      expect(screen.getByRole("tab", { name: t("store.tabs.flags") })).toHaveAttribute("aria-selected", "true");
      expect(screen.getByLabelText(t("store.flags.search"))).toBeInTheDocument();
      first.unmount();
      renderAt(<StorePage />, "/store?tab=bogus");
      expect(screen.getByRole("tab", { name: t("store.tabs.upgrades") })).toHaveAttribute("aria-selected", "true");
    });

    it("treats an empty ?tab= as the upgrades tab", () => {
      withUser();
      renderAt(<StorePage />, "/store?tab=");
      expect(screen.getByRole("tab", { name: t("store.tabs.upgrades") })).toHaveAttribute("aria-selected", "true");
      expect(screen.getByText(t("store.upgrades.maxCharges.name"))).toBeInTheDocument();
    });

    it("clicking a tab rewrites ?tab= in place", async () => {
      withUser();
      renderAt(<StorePage />, "/store");
      await userEvent.click(screen.getByRole("tab", { name: t("store.tabs.colours") }));
      await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/store?tab=colours"));
      expect(screen.getByText(t("store.colours.body"))).toBeInTheDocument();
    });
  });

  describe("upgrades", () => {
    it("lists both upgrades at 500 droplets plus the profile-picture card", () => {
      withUser();
      renderAt(<StorePage />, "/store");
      const max = cardFor(t("store.upgrades.maxCharges.name"));
      expect(max.getByText(t("store.upgrades.maxCharges.body"))).toBeInTheDocument();
      expect(max.getByRole("button", { name: t("store.buyFor", { price: fmt(500) }) })).toBeEnabled();
      const paint = cardFor(t("store.upgrades.paintCharges.name"));
      expect(paint.getByText(t("store.upgrades.paintCharges.body"))).toBeInTheDocument();
      expect(paint.getByRole("button", { name: t("store.buyFor", { price: fmt(500) }) })).toBeEnabled();
      const pfp = cardFor(t("store.pfp.title"));
      expect(pfp.getByText(`${t("store.pfp.body")} (${fmt(20_000)} droplets)`)).toBeInTheDocument();
      expect(pfp.getByRole("link", { name: t("store.pfp.open") })).toHaveAttribute("href", "/profile-picture");
    });

    it("disables the buy buttons when the balance is below the price", () => {
      withUser({ droplets: 499 });
      renderAt(<StorePage />, "/store");
      expect(screen.getAllByRole("button", { name: t("store.buyFor", { price: fmt(500) }) })).toHaveLength(2);
      for (const b of screen.getAllByRole("button", { name: t("store.buyFor", { price: fmt(500) }) })) {
        expect(b).toBeDisabled();
      }
    });

    it("buys +5 max charges with {product:{id:70}}, toasts and refreshes /me", async () => {
      withUser();
      mockApi.purchase.mockResolvedValue({ success: true });
      renderAt(<StorePage />, "/store");
      await userEvent.click(cardFor(t("store.upgrades.maxCharges.name")).getByRole("button", { name: t("store.buyFor", { price: fmt(500) }) }));
      await waitFor(() => expect(mockApi.purchase).toHaveBeenCalledWith({ product: { id: 70 } }));
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith(t("store.purchase.success")));
      await waitFor(() => expect(refreshMock).toHaveBeenCalledTimes(1));
    });

    it("buys +30 paint charges with {product:{id:80}}", async () => {
      withUser();
      mockApi.purchase.mockResolvedValue({ success: true });
      renderAt(<StorePage />, "/store");
      await userEvent.click(cardFor(t("store.upgrades.paintCharges.name")).getByRole("button", { name: t("store.buyFor", { price: fmt(500) }) }));
      await waitFor(() => expect(mockApi.purchase).toHaveBeenCalledWith({ product: { id: 80 } }));
    });

    it("maps a 403 to the not-enough toast, other ApiErrors to their message, and the rest to the generic purchase error", async () => {
      withUser();
      renderAt(<StorePage />, "/store");
      const button = cardFor(t("store.upgrades.maxCharges.name")).getByRole("button", { name: t("store.buyFor", { price: fmt(500) }) });
      mockApi.purchase.mockRejectedValueOnce(new ApiError(403, "Forbidden"));
      await userEvent.click(button);
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t("store.notEnough")));
      mockApi.purchase.mockRejectedValueOnce(new ApiError(400, "Bad product"));
      await userEvent.click(button);
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Bad product"));
      mockApi.purchase.mockRejectedValueOnce(new Error("boom"));
      await userEvent.click(button);
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t("store.purchase.error")));
      expect(refreshMock).not.toHaveBeenCalled();
    });

    it("disables every buy button while a purchase is pending", async () => {
      withUser();
      const pending = deferred<{ success: true }>();
      mockApi.purchase.mockReturnValue(pending.promise);
      renderAt(<StorePage />, "/store");
      const buttons = screen.getAllByRole("button", { name: t("store.buyFor", { price: fmt(500) }) });
      await userEvent.click(buttons[0]);
      await waitFor(() => expect(buttons[1]).toBeDisabled());
      pending.resolve({ success: true });
      await waitFor(() => expect(buttons[1]).toBeEnabled());
    });

    it("buys a typed quantity with {product:{id, amount}} and shows the total price", async () => {
      withUser({ droplets: 2600 });
      mockApi.purchase.mockResolvedValue({ success: true });
      renderAt(<StorePage />, "/store");
      const card = cardFor(t("store.upgrades.maxCharges.name"));
      const field = card.getByRole("textbox", { name: t("store.quantity", { name: t("store.upgrades.maxCharges.name") }) });
      await userEvent.clear(field);
      await userEvent.type(field, "3x");
      expect(field).toHaveValue("3");
      await userEvent.click(card.getByRole("button", { name: t("store.buyFor", { price: fmt(1500) }) }));
      await waitFor(() => expect(mockApi.purchase).toHaveBeenCalledWith({ product: { id: 70, amount: 3 } }));
    });

    it("Max fills in the most the balance pays for, one card at a time", async () => {
      withUser({ droplets: 2600 });
      renderAt(<StorePage />, "/store");
      const card = cardFor(t("store.upgrades.paintCharges.name"));
      await userEvent.click(card.getByRole("button", { name: t("store.max") }));
      expect(card.getByRole("textbox")).toHaveValue("5");
      expect(card.getByRole("button", { name: t("store.buyFor", { price: fmt(2500) }) })).toBeEnabled();
      expect(cardFor(t("store.upgrades.maxCharges.name")).getByRole("textbox")).toHaveValue("1");
    });

    it("a quantity above the balance disables Buy; an empty field counts as 1", async () => {
      withUser({ droplets: 900 });
      renderAt(<StorePage />, "/store");
      const card = cardFor(t("store.upgrades.maxCharges.name"));
      const field = card.getByRole("textbox");
      await userEvent.clear(field);
      expect(card.getByRole("button", { name: t("store.buyFor", { price: fmt(500) }) })).toBeEnabled();
      await userEvent.type(field, "2");
      expect(card.getByRole("button", { name: t("store.buyFor", { price: fmt(1000) }) })).toBeDisabled();
      fireEvent.blur(field);
      expect(field).toHaveValue("2");
    });

    const autoLabel = () => t("store.auto", { price: fmt(500) });
    const askBody = () => t("store.auto.ask.body", { price: fmt(500) });

    it("auto buy is off by default; switching it on always asks, and names the upgrade", async () => {
      const user = withUser({ droplets: 300 });
      useAutoBuy.setState({ userId: user.id, enabled: [] });
      renderAt(<StorePage />, "/store");
      const [maxCheck, paintCheck] = screen.getAllByRole("checkbox", { name: autoLabel() });
      expect(maxCheck).not.toBeChecked();
      expect(paintCheck).not.toBeChecked();
      await userEvent.click(paintCheck);
      const dialog = within(screen.getByRole("alertdialog"));
      expect(dialog.getByText(t("store.auto.ask.title", { name: t("store.upgrades.paintCharges.name") }))).toBeInTheDocument();
      // Below the price nothing is spent now: only the rule is stated.
      expect(dialog.getByText(askBody())).toBeInTheDocument();
      expect(useAutoBuy.getState().enabled).toEqual([]);
      await userEvent.click(dialog.getByRole("button", { name: t("store.auto.ask.confirm") }));
      expect(useAutoBuy.getState().enabled).toEqual([80]);
      expect(paintCheck).toBeChecked();
      expect(maxCheck).not.toBeChecked();
      // Off needs no question; the label is part of the target.
      await userEvent.click(screen.getAllByText(autoLabel())[1]);
      expect(useAutoBuy.getState().enabled).toEqual([]);
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      expect(screen.getByText(t("store.auto.device"))).toBeInTheDocument();
    });

    it("only one upgrade has auto buy: the question names the one that switches off", async () => {
      const user = withUser({ droplets: 0 });
      useAutoBuy.setState({ userId: user.id, enabled: [80] });
      renderAt(<StorePage />, "/store");
      const [maxCheck, paintCheck] = screen.getAllByRole("checkbox", { name: autoLabel() });
      await userEvent.click(maxCheck);
      const dialog = within(await screen.findByRole("alertdialog"));
      expect(
        dialog.getByText(`${askBody()} ${t("store.auto.ask.replaces", { name: t("store.upgrades.paintCharges.name") })}`),
      ).toBeInTheDocument();
      await userEvent.click(dialog.getByRole("button", { name: t("store.auto.ask.confirm") }));
      expect(useAutoBuy.getState().enabled).toEqual([70]);
      expect(maxCheck).toBeChecked();
      expect(paintCheck).not.toBeChecked();
    });

    it("with droplets to spend, the question says so, and Cancel leaves auto buy off", async () => {
      const user = withUser({ droplets: 12_000 });
      useAutoBuy.setState({ userId: user.id, enabled: [] });
      renderAt(<StorePage />, "/store");
      const check = screen.getAllByRole("checkbox", { name: autoLabel() })[0];
      await userEvent.click(check);
      const dialog = within(screen.getByRole("alertdialog"));
      expect(
        dialog.getByText(`${askBody()} ${t("store.auto.ask.now", { droplets: fmt(12_000) })}`),
      ).toBeInTheDocument();
      await userEvent.click(dialog.getByRole("button", { name: t("common.cancel") }));
      expect(useAutoBuy.getState().enabled).toEqual([]);
      expect(check).not.toBeChecked();
    });

    it("a purchase puts the quantity back to 1", async () => {
      withUser({ droplets: 2600 });
      mockApi.purchase.mockResolvedValue({ success: true });
      renderAt(<StorePage />, "/store");
      const card = cardFor(t("store.upgrades.maxCharges.name"));
      await userEvent.click(card.getByRole("button", { name: t("store.max") }));
      await userEvent.click(card.getByRole("button", { name: t("store.buyFor", { price: fmt(2500) }) }));
      await waitFor(() => expect(card.getByRole("textbox")).toHaveValue("1"));
    });

    it("parseQuantity keeps 1 to 9999", () => {
      expect(parseQuantity("")).toBe(1);
      expect(parseQuantity("0")).toBe(1);
      expect(parseQuantity("12")).toBe(12);
      expect(parseQuantity("99999")).toBe(MAX_QUANTITY);
      expect(parseQuantity("1.5")).toBe(1);
    });
  });

  describe("colours", () => {
    it("lists the 32 paid colours with Owned / Buy depending on extraColorsBitmap", () => {
      // bit 1 → colour 33 is owned
      withUser({ extraColorsBitmap: 1 << 1 });
      renderAt(<StorePage />, "/store?tab=colours");
      expect(screen.getByText(t("store.colours.body"))).toBeInTheDocument();
      const rows = screen.getAllByRole("listitem");
      expect(rows).toHaveLength(PAID.length);
      expect(PAID).toHaveLength(32);
      expect(rowFor(PAID[1].name).getByText(t("store.owned"))).toBeInTheDocument();
      expect(rowFor(PAID[1].name).queryByRole("button")).toBeNull();
      expect(rowFor(PAID[0].name).getByRole("button", { name: `Buy ${PAID[0].name}, ${fmt(2000)} droplets` })).toBeEnabled();
      expect(screen.getAllByRole("button", { name: /^Buy .+, 2,000 droplets$/ })).toHaveLength(31);
    });

    it("a colour button is finger-sized on a phone, as wide as its neighbours, and still shows Buy and the price", () => {
      withUser({ extraColorsBitmap: 1 << 1 });
      renderAt(<StorePage />, "/store?tab=colours");
      const button = rowFor(PAID[0].name).getByRole("button");
      // "Buy", the droplet icon and the number.
      expect(button).toHaveTextContent(t("store.buy") + fmt(2000));
      expect(button.querySelector("[data-slot=droplet-cost] svg")).not.toBeNull();
      expect(button).toHaveClass("max-sm:h-11", "min-w-28");
      // The Owned mark takes the same room: the column is not ragged.
      expect(rowFor(PAID[1].name).getByText(t("store.owned"))).toHaveClass("max-sm:h-11", "min-w-28");
    });

    it("?colour=<id> scrolls that row into view and rings it for a moment", () => {
      vi.useFakeTimers();
      const scrolled = vi.fn();
      Element.prototype.scrollIntoView = scrolled;
      try {
        withUser();
        renderAt(<StorePage />, `/store?tab=colours&colour=${PAID[3].index}`);
        const row = screen.getByText(PAID[3].name).closest("li") as HTMLElement;
        expect(scrolled).toHaveBeenCalledTimes(1);
        expect(scrolled.mock.contexts[0]).toBe(row);
        expect(row).toHaveAttribute("data-highlighted");
        expect(row).toHaveClass("ring-2", "ring-focus", "motion-reduce:transition-none");
        // Every row has the (clear) ring: the highlight takes no room.
        const other = screen.getByText(PAID[0].name).closest("li") as HTMLElement;
        expect(other).toHaveClass("ring-2", "ring-transparent");
        expect(other).not.toHaveAttribute("data-highlighted");
        act(() => vi.advanceTimersByTime(3000));
        expect(row).not.toHaveAttribute("data-highlighted");
        expect(row).not.toHaveClass("ring-focus");
      } finally {
        vi.useRealTimers();
        delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
      }
    });

    it("an unknown ?colour= value is ignored", () => {
      withUser();
      renderAt(<StorePage />, "/store?tab=colours&colour=nope");
      expect(document.querySelector("[data-highlighted]")).toBeNull();
    });

    it("buys a colour with {product:{id:100, variant:<index>}}", async () => {
      withUser();
      mockApi.purchase.mockResolvedValue({ success: true });
      renderAt(<StorePage />, "/store?tab=colours");
      await userEvent.click(rowFor(PAID[0].name).getByRole("button", { name: `Buy ${PAID[0].name}, ${fmt(2000)} droplets` }));
      await waitFor(() =>
        expect(mockApi.purchase).toHaveBeenCalledWith({ product: { id: 100, variant: PAID[0].index } }),
      );
      expect(PAID[0].index).toBe(32);
    });

    it("disables colour purchases below 2,000 droplets", () => {
      withUser({ droplets: 1999 });
      renderAt(<StorePage />, "/store?tab=colours");
      for (const b of screen.getAllByRole("button", { name: /^Buy .+, 2,000 droplets$/ })) expect(b).toBeDisabled();
    });

    describe("with the owner's palette", () => {
      /** Custom premium "Rose" (64) at 750, custom free "Mint" (65), built-in Dark Red (33) repriced to 1,234. */
      const ownerPalette = () =>
        paletteWith([{ name: "Rose", hex: "#FF0077", paid: true, price: 750 }, { name: "Mint", hex: "#AAFFCC" }], { 33: { price: 1234 } });

      it("each row shows its own price: Buy · 750 for the custom colour, Buy · 1,234 for the repriced one", () => {
        applyPalette(ownerPalette());
        withUser();
        renderAt(<StorePage />, "/store?tab=colours");
        expect(screen.getAllByRole("listitem")).toHaveLength(33);
        expect(rowFor("Rose").getByRole("button", { name: "Buy Rose, 750 droplets" })).toBeEnabled();
        expect(rowFor("Dark Red").getByRole("button", { name: "Buy Dark Red, 1,234 droplets" })).toBeEnabled();
        expect(screen.getAllByRole("button", { name: /^Buy .+, 750 droplets$/ })).toHaveLength(1);
        expect(screen.getAllByRole("button", { name: /^Buy .+, 1,234 droplets$/ })).toHaveLength(1);
        expect(screen.getAllByRole("button", { name: /^Buy .+, 2,000 droplets$/ })).toHaveLength(31);
        expect(screen.queryByText("Mint")).toBeNull();
      });

      it("lists the custom premium colour after the built-in ones, in id order", () => {
        applyPalette(ownerPalette());
        withUser();
        renderAt(<StorePage />, "/store?tab=colours");
        const names = screen.getAllByRole("listitem").map((row) => row.querySelector("span[dir=auto]")?.textContent);
        expect(names).toEqual(PAID_INDICES.map((index) => PALETTE[index].name));
        expect(names[names.length - 1]).toBe("Rose");
      });

      it("the toast names the colour that was bought", async () => {
        applyPalette(ownerPalette());
        withUser();
        mockApi.purchase.mockResolvedValue({ success: true });
        renderAt(<StorePage />, "/store?tab=colours");
        await userEvent.click(rowFor("Rose").getByRole("button"));
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Rose bought."));
      });

      it("a colour owned through ownedColors shows Owned and no button", () => {
        applyPalette(ownerPalette());
        withUser({ ownedColors: [64] });
        renderAt(<StorePage />, "/store?tab=colours");
        expect(rowFor("Rose").getByText(t("store.owned"))).toBeInTheDocument();
        expect(rowFor("Rose").queryByRole("button")).toBeNull();
        expect(rowFor("Dark Red").getByRole("button", { name: "Buy Dark Red, 1,234 droplets" })).toBeInTheDocument();
      });

      it("a full bitmap owns the built-in colours but not the custom one", () => {
        applyPalette(ownerPalette());
        withUser({ extraColorsBitmap: -1 });
        renderAt(<StorePage />, "/store?tab=colours");
        expect(screen.getAllByText(t("store.owned"))).toHaveLength(32);
        expect(rowFor("Rose").getByRole("button", { name: "Buy Rose, 750 droplets" })).toBeEnabled();
      });

      it("a built-in free colour made premium is listed and owned only through ownedColors", () => {
        applyPalette(builtInColors({ 5: { paid: true, price: 300 } }));
        withUser({ extraColorsBitmap: -1 });
        const first = renderAt(<StorePage />, "/store?tab=colours");
        expect(screen.getAllByRole("listitem")).toHaveLength(33);
        expect(rowFor("White").getByRole("button", { name: "Buy White, 300 droplets" })).toBeEnabled();
        first.unmount();
        withUser({ extraColorsBitmap: -1, ownedColors: [5] });
        renderAt(<StorePage />, "/store?tab=colours");
        expect(rowFor("White").getByText(t("store.owned"))).toBeInTheDocument();
      });

      it("a built-in premium colour made free and a retired colour are not for sale", () => {
        applyPalette(paletteWith([{ name: "Rose", paid: true, price: 750, enabled: false }], { 32: { paid: false, price: 0 } }));
        withUser();
        renderAt(<StorePage />, "/store?tab=colours");
        expect(screen.getAllByRole("listitem")).toHaveLength(31);
        expect(screen.queryByText("Rose")).toBeNull();
        expect(screen.queryByText("Medium Gray")).toBeNull();
      });

      it("the purchase carries the custom colour's id as the variant", async () => {
        applyPalette(ownerPalette());
        withUser();
        mockApi.purchase.mockResolvedValue({ success: true });
        renderAt(<StorePage />, "/store?tab=colours");
        await userEvent.click(rowFor("Rose").getByRole("button", { name: "Buy Rose, 750 droplets" }));
        await waitFor(() => expect(mockApi.purchase).toHaveBeenCalledWith({ product: { id: 100, variant: 64 } }));
        await waitFor(() => expect(refreshMock).toHaveBeenCalledTimes(1));
      });

      it("each button is disabled when the droplets are below that colour's price", () => {
        applyPalette(ownerPalette());
        withUser({ droplets: 749 });
        const first = renderAt(<StorePage />, "/store?tab=colours");
        expect(rowFor("Rose").getByRole("button", { name: "Buy Rose, 750 droplets" })).toBeDisabled();
        first.unmount();
        withUser({ droplets: 750 });
        const second = renderAt(<StorePage />, "/store?tab=colours");
        expect(rowFor("Rose").getByRole("button", { name: "Buy Rose, 750 droplets" })).toBeEnabled();
        expect(rowFor("Dark Red").getByRole("button", { name: "Buy Dark Red, 1,234 droplets" })).toBeDisabled();
        second.unmount();
        withUser({ droplets: 1234 });
        renderAt(<StorePage />, "/store?tab=colours");
        expect(rowFor("Dark Red").getByRole("button", { name: "Buy Dark Red, 1,234 droplets" })).toBeEnabled();
        for (const b of screen.getAllByRole("button", { name: /^Buy .+, 2,000 droplets$/ })) expect(b).toBeDisabled();
      });

      it("with no premium colour the tab says so and lists nothing", () => {
        applyPalette(builtInColors(Object.fromEntries(PAID_INDICES.map((id) => [id, { paid: false, price: 0 }]))));
        withUser();
        renderAt(<StorePage />, "/store?tab=colours");
        expect(screen.getByText(t("store.colours.empty"))).toBeInTheDocument();
        expect(screen.queryByText(t("store.colours.body"))).toBeNull();
        expect(screen.queryAllByRole("listitem")).toHaveLength(0);
      });

      it("follows a palette that changes while the page is open", () => {
        withUser();
        renderAt(<StorePage />, "/store?tab=colours");
        expect(screen.getAllByRole("listitem")).toHaveLength(32);
        act(() => {
          applyPalette(ownerPalette());
        });
        expect(screen.getAllByRole("listitem")).toHaveLength(33);
        expect(rowFor("Rose").getByRole("button", { name: "Buy Rose, 750 droplets" })).toBeEnabled();
        expect(rowFor("Dark Red").getByRole("button", { name: "Buy Dark Red, 1,234 droplets" })).toBeEnabled();
      });

      it("a colour bought while the page is open turns to Owned when /me brings ownedColors", () => {
        applyPalette(ownerPalette());
        const user = withUser();
        renderAt(<StorePage />, "/store?tab=colours");
        expect(rowFor("Rose").getByRole("button", { name: "Buy Rose, 750 droplets" })).toBeInTheDocument();
        act(() => {
          useAuthStore.setState({ user: { ...user, ownedColors: [64] } });
        });
        expect(rowFor("Rose").getByText(t("store.owned"))).toBeInTheDocument();
      });
    });
  });

  describe("flags", () => {
    it("lists every country with a buy button at 20,000 droplets", () => {
      withUser();
      renderAt(<StorePage />, "/store?tab=flags");
      expect(screen.getByText(t("store.flags.body", { price: fmt(20_000) }))).toBeInTheDocument();
      expect(screen.getAllByRole("listitem")).toHaveLength(COUNTRIES.length);
      expect(screen.getAllByRole("button", { name: t("store.buyFor", { price: fmt(20_000) }) })).toHaveLength(
        COUNTRIES.length,
      );
      const group = screen.getByRole("group", { name: t("store.flags.filter") });
      expect(within(group).getByRole("button", { name: t("store.flags.filter.all") })).toHaveAttribute("aria-pressed", "true");
    });

    it("filters by name substring or exact code, case-insensitively, and shows an empty state for no match", () => {
      withUser();
      renderAt(<StorePage />, "/store?tab=flags");
      const search = screen.getByLabelText(t("store.flags.search"));
      fireEvent.change(search, { target: { value: "  BELG " } });
      expect(screen.getAllByRole("listitem")).toHaveLength(1);
      expect(screen.getByText("Belgium")).toBeInTheDocument();
      fireEvent.change(search, { target: { value: "be" } });
      const expected = COUNTRIES.filter((c) => c.name.toLowerCase().includes("be") || c.code.toLowerCase() === "be");
      expect(screen.getAllByRole("listitem")).toHaveLength(expected.length);
      fireEvent.change(search, { target: { value: "xqz" } });
      expect(screen.getByText(t("store.flags.empty"))).toBeInTheDocument();
      expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
    });

    it("B-73: the flag image is decorative, so the country name is read once", () => {
      withUser();
      renderAt(<StorePage />, "/store?tab=flags");
      const search = screen.getByLabelText(t("store.flags.search"));
      fireEvent.change(search, { target: { value: "belgium" } });
      const row = screen.getByRole("listitem");
      expect(row.querySelector("img")).toHaveAttribute("alt", "");
      expect(within(row).queryByRole("img", { name: "Belgium" })).toBeNull();
      expect(within(row).getByText("Belgium")).toBeInTheDocument();
    });

    it("filters owned / not-owned flags from flagsBitmap", async () => {
      withUser({ flagsBitmap: encodeFlagsBitmap([AUSTRALIA.id, BELGIUM.id]) });
      renderAt(<StorePage />, "/store?tab=flags");
      await userEvent.click(screen.getByRole("button", { name: t("store.flags.filter.owned") }));
      expect(screen.getAllByRole("listitem")).toHaveLength(2);
      expect(screen.getByRole("button", { name: t("store.flags.filter.owned") })).toHaveAttribute("aria-pressed", "true");
      await userEvent.click(screen.getByRole("button", { name: t("store.flags.filter.unowned") }));
      expect(screen.getAllByRole("listitem")).toHaveLength(COUNTRIES.length - 2);
      await userEvent.click(screen.getByRole("button", { name: t("store.flags.filter.all") }));
      expect(screen.getAllByRole("listitem")).toHaveLength(COUNTRIES.length);
    });

    it("shows Equip for owned flags and Equipped + Unequip for the equipped one", () => {
      withUser({ flagsBitmap: encodeFlagsBitmap([AUSTRALIA.id, BELGIUM.id]), equippedFlag: AUSTRALIA.id });
      renderAt(<StorePage />, "/store?tab=flags");
      const au = rowFor("Australia");
      expect(au.getByText(t("store.equipped"))).toBeInTheDocument();
      expect(au.getByRole("button", { name: t("store.unequip") })).toBeEnabled();
      const be = rowFor("Belgium");
      expect(be.getByRole("button", { name: t("store.equip") })).toBeEnabled();
      expect(be.queryByText(t("store.equipped"))).toBeNull();
    });

    it("equips an owned flag with its id and unequips with 0, toasting and refreshing", async () => {
      withUser({ flagsBitmap: encodeFlagsBitmap([AUSTRALIA.id, BELGIUM.id]), equippedFlag: AUSTRALIA.id });
      mockApi.equipFlag.mockResolvedValue({ success: true });
      renderAt(<StorePage />, "/store?tab=flags");
      await userEvent.click(rowFor("Belgium").getByRole("button", { name: t("store.equip") }));
      await waitFor(() => expect(mockApi.equipFlag).toHaveBeenCalledWith(BELGIUM.id));
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith(t("store.equip.success")));
      await userEvent.click(rowFor("Australia").getByRole("button", { name: t("store.unequip") }));
      await waitFor(() => expect(mockApi.equipFlag).toHaveBeenLastCalledWith(0));
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith(t("store.unequip.success")));
      await waitFor(() => expect(refreshMock).toHaveBeenCalledTimes(2));
    });

    it("toasts the ApiError message or the generic title when equipping fails", async () => {
      withUser({ flagsBitmap: encodeFlagsBitmap([BELGIUM.id]) });
      renderAt(<StorePage />, "/store?tab=flags");
      mockApi.equipFlag.mockRejectedValueOnce(new ApiError(400, "Not owned"));
      await userEvent.click(rowFor("Belgium").getByRole("button", { name: t("store.equip") }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Not owned"));
      mockApi.equipFlag.mockRejectedValueOnce(new Error("boom"));
      await userEvent.click(rowFor("Belgium").getByRole("button", { name: t("store.equip") }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t("common.error.title")));
      expect(refreshMock).not.toHaveBeenCalled();
    });

    it("buys an unowned flag with {product:{id:110, variant:<countryId>}}", async () => {
      withUser();
      mockApi.purchase.mockResolvedValue({ success: true });
      renderAt(<StorePage />, "/store?tab=flags");
      await userEvent.click(rowFor("Belgium").getByRole("button", { name: t("store.buyFor", { price: fmt(20_000) }) }));
      await waitFor(() => expect(mockApi.purchase).toHaveBeenCalledWith({ product: { id: 110, variant: BELGIUM.id } }));
    });

    it("disables flag purchases below 20,000 droplets but still allows equipping", () => {
      withUser({ droplets: 19_999, flagsBitmap: encodeFlagsBitmap([BELGIUM.id]) });
      renderAt(<StorePage />, "/store?tab=flags");
      expect(rowFor("Australia").getByRole("button")).toBeDisabled();
      expect(rowFor("Belgium").getByRole("button", { name: t("store.equip") })).toBeEnabled();
    });
  });

  describe("tools tab", () => {
    it("lists the tools by level, with what is unlocked and what is left", () => {
      withUser({ pixelsPainted: 200_000 });
      renderAt(<StorePage />, "/store?tab=tools");
      const panel = screen.getByRole("tabpanel");
      expect(within(panel).getByText(/You are level 306\./)).toBeInTheDocument();
      const names = within(panel).getAllByText(/Line tool|Rectangle and circle|3×3 brush|5×5 brush|Paint bucket/).map((el) => el.textContent);
      expect(names).toEqual(["Line tool", "Rectangle and circle", "3×3 brush", "5×5 brush", "Paint bucket"]);
      expect(within(panel).getAllByText("Unlocked")).toHaveLength(4);
      expect(within(panel).getByText("Level 500")).toBeInTheDocument();
      expect(within(panel).getByText("224,664 px to go")).toBeInTheDocument();
    });
  });
});
