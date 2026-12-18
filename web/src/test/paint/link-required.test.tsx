/**
 * Group F: only linked accounts paint. The rule (link-required.ts), the
 * notice that stands in for the paint toolbar and the 403 "link_required"
 * of a paint the server refused.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  return { ...types, API_MODE: "real", api: { paint: vi.fn(), getMe: vi.fn(), verifyHuman: vi.fn(), getAntibotConfig: vi.fn() } };
});

vi.mock("@/map", async () => {
  const queue = await vi.importActual<typeof import("@/map/paint-queue")>("@/map/paint-queue");
  const constants = await vi.importActual<typeof import("@/map/constants")>("@/map/constants");
  return { ...queue, ...constants, useMap: vi.fn() };
});

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), dismiss: vi.fn() } }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: vi.fn(() => false) }));

import { toast } from "sonner";
import { ApiError } from "@/api";
import type { MeProfile } from "@/api/types";
import { translate as t } from "@/i18n";
import { usePaintQueue } from "@/map/paint-queue";
import { useAuthStore } from "@/stores/auth";
import { PaintControls } from "@/components/paint/PaintControls";
import { LINK_SECTION_PATH, paintNeedsLink } from "@/components/paint/link-required";
import { makeUser, resetPaintStores } from "./helpers";

const UNLINKED: Partial<MeProfile> = { paintRequiresLink: true, linked: false, linkMethods: { email: false, discord: false, form: false } };

function signIn(overrides: Partial<MeProfile> = {}) {
  const refresh = vi.fn(async () => null);
  useAuthStore.setState({
    user: makeUser({ charges: { count: 10, max: 10, cooldownMs: 30_000, boost: null }, ...overrides }),
    status: "authenticated",
    refresh,
  });
  return refresh;
}

function renderControls() {
  return render(
    <MemoryRouter>
      <PaintControls />
    </MemoryRouter>,
  );
}

async function flushPromises() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-11T12:00:00Z"));
  resetPaintStores();
  vi.mocked(toast.error).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("paintNeedsLink", () => {
  it("holds back an account that is not linked where the server requires a link", () => {
    expect(paintNeedsLink(makeUser(UNLINKED))).toBe(true);
  });

  it("lets linked accounts, staff, and every account on other servers through", () => {
    expect(paintNeedsLink(null)).toBe(false);
    expect(paintNeedsLink(makeUser())).toBe(false);
    expect(paintNeedsLink(makeUser({ ...UNLINKED, paintRequiresLink: false }))).toBe(false);
    expect(paintNeedsLink(makeUser({ ...UNLINKED, linked: true }))).toBe(false);
    for (const role of ["moderator", "admin", "owner"] as const) {
      expect(paintNeedsLink(makeUser({ ...UNLINKED, role })), role).toBe(false);
    }
  });
});

describe("PaintControls on a server that requires a link", () => {
  it("shows the notice with the way to the linking card in place of the toolbar", () => {
    signIn(UNLINKED);
    renderControls();
    expect(screen.getByText(t("linking.paint.notice"))).toBeInTheDocument();
    expect(screen.getByRole("link", { name: t("linking.paint.action") })).toHaveAttribute("href", LINK_SECTION_PATH);
    expect(screen.queryByRole("group", { name: "Paint controls" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Paint/ })).not.toBeInTheDocument();
  });

  it("keeps the toolbar for a linked account and for staff", () => {
    signIn({ ...UNLINKED, linked: true });
    const view = renderControls();
    expect(screen.queryByText(t("linking.paint.notice"))).not.toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Paint controls" })).toBeInTheDocument();
    view.unmount();
    signIn({ ...UNLINKED, role: "moderator" });
    renderControls();
    expect(screen.getByRole("group", { name: "Paint controls" })).toBeInTheDocument();
  });

  it("a paint from a VPN address gets a VPN reminder, not the suspension dialog, and the queue stays", async () => {
    signIn();
    usePaintQueue.getState().enqueueMany([{ globalX: 5000, globalY: 5000, colorIndex: 7 }]);
    usePaintQueue.setState({
      commit: vi.fn(async () => {
        throw new ApiError(403, "VPNs and proxies are not allowed here. Turn yours off to continue.", { error: "VPNs and proxies are not allowed here. Turn yours off to continue.", code: "vpn_blocked", status: 403 });
      }),
    });
    renderControls();
    fireEvent.click(screen.getByRole("button", { name: "Paint 1 px" }));
    await flushPromises();
    expect(toast.error).toHaveBeenCalledWith(t("paint.vpn.title"), { id: "paint-vpn", description: t("paint.vpn.body") });
    expect(screen.queryByText(t("paint.suspended.title"))).toBeNull();
    expect(usePaintQueue.getState().queue).toHaveLength(1);
  });

  it("explains a paint the server refused with link_required and reads the profile again", async () => {
    // The rule came on after the profile was read: the toolbar is still there.
    const refresh = signIn();
    usePaintQueue.getState().enqueueMany([{ globalX: 5000, globalY: 5000, colorIndex: 7 }]);
    usePaintQueue.setState({
      commit: vi.fn(async () => {
        throw new ApiError(403, "Link your account to paint on this server.", { error: "Link your account to paint on this server.", code: "link_required", status: 403 });
      }),
    });
    renderControls();
    fireEvent.click(screen.getByRole("button", { name: "Paint 1 px" }));
    await flushPromises();
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith(t("linking.paint.refused.title"), { description: t("linking.paint.refused.body") });
    expect(refresh).toHaveBeenCalledTimes(1);
    // The queue is kept.
    expect(usePaintQueue.getState().queue).toHaveLength(1);
  });

  it("keeps the usual text for another 403", async () => {
    const refresh = signIn();
    usePaintQueue.getState().enqueueMany([{ globalX: 5000, globalY: 5000, colorIndex: 7 }]);
    usePaintQueue.setState({
      commit: vi.fn(async () => {
        throw new ApiError(403, "Forbidden", { error: "Forbidden", status: 403 });
      }),
    });
    renderControls();
    fireEvent.click(screen.getByRole("button", { name: "Paint 1 px" }));
    await flushPromises();
    expect(toast.error).toHaveBeenCalledWith(t("paint.failed.title"), expect.objectContaining({ description: t("paint.failed.403") }));
    expect(refresh).not.toHaveBeenCalled();
  });
});
