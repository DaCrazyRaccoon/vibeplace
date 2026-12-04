import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api, ApiError } from "@/api";
import { resetAntibotForTests } from "@/lib/antibot";
import type { MockApi } from "./helpers";
import { translate as t } from "@/i18n";
import { useAuthStore } from "@/stores/auth";
import LoginPage from "@/pages/auth/LoginPage";
import { deferred, makeUser, renderAt } from "./helpers";

/**
 * LoginPage with the adapter reporting MOCK mode: the one-click dev-account
 * switcher renders under the form. vi.mock is hoisted per file, so this lives
 * apart from LoginPage.test.tsx (which locks the real-mode surface).
 */
vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createMockApi } = await import("./helpers");
  return { ...types, API_MODE: "mock", api: createMockApi() };
});

const loginMock = vi.fn();

/** The seeded accounts and the note shown under each, in page order. */
const DEV_ACCOUNTS: Array<[string, string]> = [
  ["demo", "player · droplets/colors/flags/Owls"],
  ["moderator", "moderation workspace"],
  ["admin", "admin area"],
  ["timeout", "active timeout (paint → 451)"],
  // T-18: the mock follows the server — banned players sign in and can appeal.
  ["griefer", "banned (can sign in; paint → 451)"],
];

function devButton(name: string): HTMLButtonElement {
  return screen.getByText(name, { selector: "span.font-medium" }).closest("button") as HTMLButtonElement;
}

describe("LoginPage (mock adapter)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAntibotForTests();
    (api as unknown as MockApi).getAntibotConfig.mockResolvedValue({ turnstileSiteKey: null, stepUp: false, paintTicket: false });
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    useAuthStore.setState({ login: loginMock });
    loginMock.mockResolvedValue(makeUser());
  });

  it("renders the dev-accounts card under the sign-in form with the five seeded accounts in order", () => {
    renderAt(<LoginPage />, "/login");
    expect(screen.getByLabelText("Username")).toBeInTheDocument();
    expect(screen.getByText("Dev accounts (mock adapter)")).toBeInTheDocument();
    expect(screen.getByText("One-click sign-in. Any password works in mock mode.")).toBeInTheDocument();
    for (const [name, note] of DEV_ACCOUNTS) {
      const button = devButton(name);
      expect(button).toBeEnabled();
      expect(button).toHaveAttribute("type", "button");
      expect(button).toHaveTextContent(note);
    }
    const buttons = screen.getAllByRole("button");
    // The form's submit button comes first, then the five switcher buttons.
    expect(buttons).toHaveLength(6);
    expect(buttons.slice(1).map((b) => b.querySelector("span.font-medium")?.textContent)).toEqual(
      DEV_ACCOUNTS.map(([name]) => name),
    );
  });

  it.each(DEV_ACCOUNTS.map(([name]) => name))(
    "signs in as %s with the literal password 'dev' and navigates home",
    async (name) => {
      renderAt(<LoginPage />, "/login");
      await userEvent.click(devButton(name));
      await waitFor(() => expect(loginMock).toHaveBeenCalledWith(name, "dev"));
      await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/"));
    },
  );

  it("honours the ?r= return target for one-click sign-in", async () => {
    renderAt(<LoginPage />, `/login?r=${encodeURIComponent("/store?tab=flags")}`);
    await userEvent.click(devButton("demo"));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/store?tab=flags"));
  });

  it("disables every button while a one-click sign-in is pending, then shows the failure inline", async () => {
    const pending = deferred<ReturnType<typeof makeUser>>();
    loginMock.mockReturnValue(pending.promise);
    renderAt(<LoginPage />, "/login");
    await userEvent.click(devButton("griefer"));
    await waitFor(() => expect(devButton("griefer")).toBeDisabled());
    for (const [name] of DEV_ACCOUNTS) expect(devButton(name)).toBeDisabled();
    expect(screen.getByRole("button", { name: t("auth.login.title") })).toBeDisabled();
    pending.reject(new ApiError(403, "Account banned"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Account banned");
    for (const [name] of DEV_ACCOUNTS) expect(devButton(name)).toBeEnabled();
    expect(screen.getByRole("button", { name: t("auth.login.title") })).toBeEnabled();
    expect(screen.getByTestId("location").textContent).toBe("/login");
  });

  it("the typed form still works alongside the switcher", async () => {
    renderAt(<LoginPage />, "/login");
    await userEvent.type(screen.getByLabelText("Username"), "player");
    await userEvent.type(screen.getByLabelText("Password"), "secret12");
    await userEvent.click(screen.getByRole("button", { name: t("auth.login.title") }));
    await waitFor(() => expect(loginMock).toHaveBeenCalledWith("player", "secret12"));
  });
});
