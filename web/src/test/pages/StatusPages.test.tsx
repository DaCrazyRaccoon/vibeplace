import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { translate as t } from "@/i18n";
import NotFoundPage from "@/pages/NotFoundPage";
import OfflinePage from "@/pages/OfflinePage";
import { renderAt, stubLocation } from "./helpers";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createMockApi } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createMockApi() };
});

describe("NotFoundPage", () => {
  it("renders the not-found copy with a link back to the map", () => {
    renderAt(<NotFoundPage />, "/nowhere");
    expect(screen.getByRole("heading", { name: t("notFound.title") })).toBeInTheDocument();
    expect(screen.getByText(t("notFound.body"))).toBeInTheDocument();
    expect(screen.getByRole("link", { name: t("common.backToMap") })).toHaveAttribute("href", "/");
  });
});

describe("OfflinePage", () => {
  let restore: (() => void) | null = null;
  afterEach(() => {
    restore?.();
    restore = null;
  });

  it("renders the offline copy with a retry button", () => {
    render(<OfflinePage />);
    expect(screen.getByRole("heading", { name: t("offline.title") })).toBeInTheDocument();
    expect(screen.getByText(t("offline.body"))).toBeInTheDocument();
    expect(screen.getByRole("button", { name: t("offline.retry") })).toBeEnabled();
  });

  it("reloads the window when retry is clicked", async () => {
    const stub = stubLocation();
    restore = stub.restore;
    render(<OfflinePage />);
    await userEvent.click(screen.getByRole("button", { name: t("offline.retry") }));
    expect(stub.fake.reload).toHaveBeenCalledTimes(1);
  });
});
