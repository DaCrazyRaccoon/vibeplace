import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import { api } from "@/api";
import type { CheckRobotsRules } from "@/api/types";
import { translate as t } from "@/i18n";
import RulesPage from "@/pages/auth/RulesPage";
import { deferred, pending, renderAt, resetMockApi, type MockApi } from "./helpers";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createMockApi } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createMockApi() };
});

const mockApi = api as unknown as MockApi;

function rules(overrides: Partial<CheckRobotsRules> = {}): CheckRobotsRules {
  return {
    isMultiAccountAllowed: false,
    isOffensiveContentAllowed: false,
    isExplicitContentAllowed: false,
    isGriefingAllowed: false,
    isKindGriefingAllowed: false,
    isPoliticalGriefingAllowed: false,
    isVPNAllowed: false,
    isBottingAllowed: false,
    ...overrides,
  };
}

describe("RulesPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetMockApi(mockApi);
    // The page checks the network on mount; unprimed, the check stays in flight (strict api fake).
    mockApi.checkRobots.mockReturnValue(pending());
  });

  it("fetches /checkrobots once and shows the loading state meanwhile", () => {
    renderAt(<RulesPage />, "/login/rules");
    expect(mockApi.checkRobots).toHaveBeenCalledTimes(1);
    expect(screen.getByText(t("common.loading"))).toBeInTheDocument();
    expect(screen.getByText(t("auth.rules.title"), { selector: "div" })).toBeInTheDocument();
    expect(screen.getByText(t("auth.rules.intro"))).toBeInTheDocument();
    expect(screen.getByRole("link", { name: t("auth.rules.continue") })).toHaveAttribute("href", "/");
  });

  it("falls back to the static note when the fetch fails", async () => {
    mockApi.checkRobots.mockRejectedValue(new Error("down"));
    renderAt(<RulesPage />, "/login/rules");
    expect(await screen.findByText(t("auth.rules.fallback"))).toBeInTheDocument();
    expect(screen.queryByText(t("common.loading"))).not.toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });

  it("renders the 'denied' wording for a fully restrictive instance (VPN rule shown, political rule hidden)", async () => {
    mockApi.checkRobots.mockResolvedValue(rules());
    renderAt(<RulesPage />, "/login/rules");
    const list = await screen.findByRole("list");
    const items = [...list.querySelectorAll("li")].map((li) => li.textContent);
    expect(items).toEqual([
      t("auth.rules.multiAccount.denied"),
      t("auth.rules.offensiveContent.denied"),
      t("auth.rules.explicitContent.denied"),
      t("auth.rules.griefing.denied"),
      t("auth.rules.kindGriefing.denied"),
      t("auth.rules.vpn.denied"),
      t("auth.rules.botting.denied"),
      t("auth.rules.traffic"),
    ]);
  });

  it("renders the 'allowed' wording for a permissive instance (political rule shown, VPN rule hidden)", async () => {
    mockApi.checkRobots.mockResolvedValue(
      rules({
        isMultiAccountAllowed: true,
        isOffensiveContentAllowed: true,
        isExplicitContentAllowed: true,
        isGriefingAllowed: true,
        isKindGriefingAllowed: true,
        isPoliticalGriefingAllowed: true,
        isVPNAllowed: true,
        isBottingAllowed: true,
      }),
    );
    renderAt(<RulesPage />, "/login/rules");
    const list = await screen.findByRole("list");
    const items = [...list.querySelectorAll("li")].map((li) => li.textContent);
    expect(items).toEqual([
      t("auth.rules.multiAccount.allowed"),
      t("auth.rules.offensiveContent.allowed"),
      t("auth.rules.explicitContent.allowed"),
      t("auth.rules.griefing.allowed"),
      t("auth.rules.kindGriefing.allowed"),
      t("auth.rules.politicalGriefing.allowed"),
      t("auth.rules.botting.allowed"),
      t("auth.rules.traffic"),
    ]);
  });

  it("never shows a 'political griefing denied' line and never shows a 'VPN allowed' line", async () => {
    mockApi.checkRobots.mockResolvedValue(rules({ isPoliticalGriefingAllowed: false, isVPNAllowed: true }));
    renderAt(<RulesPage />, "/login/rules");
    const list = await screen.findByRole("list");
    expect(list.querySelectorAll("li")).toHaveLength(7);
    expect(screen.queryByText(/political/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/VPN/i)).not.toBeInTheDocument();
  });

  it("shows the extra rules block only when extraRules is a non-empty string", async () => {
    mockApi.checkRobots.mockResolvedValue(rules({ extraRules: "No cats.\nNo dogs." }));
    renderAt(<RulesPage />, "/login/rules");
    expect(await screen.findByRole("heading", { name: t("auth.rules.extra") })).toBeInTheDocument();
    expect(screen.getByText(/No cats\./)).toHaveClass("whitespace-pre-wrap");
  });

  it("hides the extra rules block for an empty string", async () => {
    mockApi.checkRobots.mockResolvedValue(rules({ extraRules: "" }));
    renderAt(<RulesPage />, "/login/rules");
    await screen.findByRole("list");
    expect(screen.queryByText(t("auth.rules.extra"))).not.toBeInTheDocument();
  });

  it("ignores a response that arrives after the page unmounted", async () => {
    const pending = deferred<CheckRobotsRules>();
    mockApi.checkRobots.mockReturnValue(pending.promise);
    const view = renderAt(<RulesPage />, "/login/rules");
    view.unmount();
    pending.resolve(rules());
    await waitFor(() => expect(mockApi.checkRobots).toHaveBeenCalledTimes(1));
    expect(document.body.textContent).not.toContain(t("auth.rules.traffic"));
  });
});
