import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { translate as t } from "@/i18n";
import { StubPage } from "@/pages/StubPage";
import PaymentSuccessPage from "@/pages/PaymentSuccessPage";
import TwitchMigrationPage from "@/pages/TwitchMigrationPage";
import CodeOfConductPage from "@/pages/terms/CodeOfConductPage";
import PrivacyPage from "@/pages/terms/PrivacyPage";
import ReturnPage from "@/pages/terms/ReturnPage";
import TermsOfServicePage from "@/pages/terms/TermsOfServicePage";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createMockApi } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createMockApi() };
});

describe("StubPage", () => {
  it("renders the translated title, the stub body and the api hint", () => {
    render(<StubPage titleKey="terms.privacy" />);
    expect(screen.getByText(t("terms.privacy"))).toBeInTheDocument();
    expect(screen.getByText(t("stub.body"))).toBeInTheDocument();
    expect(screen.getByText(t("stub.apiHint", { mode: "real" }))).toBeInTheDocument();
  });

  it("renders children inside the card content", () => {
    render(
      <StubPage titleKey="terms.privacy">
        <p>extra copy</p>
      </StubPage>,
    );
    expect(screen.getByText("extra copy")).toBeInTheDocument();
  });

  it("passes {mode} to a hint string that has no {mode} placeholder (the mode is never shown)", () => {
    render(<StubPage titleKey="terms.privacy" />);
    const hint = screen.getByText(t("stub.apiHint"));
    expect(hint.textContent).not.toContain("real");
    expect(hint.textContent).not.toContain("{mode}");
  });

  it.todo("AUDIT F4-9: StubPage stops passing the unused {mode} param (or the string shows it)");
});

describe("terms and orphan stub pages", () => {
  const cases: Array<[string, () => React.ReactElement, string]> = [
    ["CodeOfConductPage", () => <CodeOfConductPage />, t("terms.codeOfConduct")],
    ["PrivacyPage", () => <PrivacyPage />, t("terms.privacy")],
    ["ReturnPage", () => <ReturnPage />, t("terms.return")],
    ["TermsOfServicePage", () => <TermsOfServicePage />, t("terms.termsOfService")],
    ["PaymentSuccessPage", () => <PaymentSuccessPage />, t("pages.paymentSuccess.title")],
    ["TwitchMigrationPage", () => <TwitchMigrationPage />, t("pages.twitchMigration.title")],
  ];

  it.each(cases)("%s renders its stub title", (_name, make, title) => {
    render(make());
    expect(screen.getByText(title)).toBeInTheDocument();
    expect(screen.getByText(t("stub.body"))).toBeInTheDocument();
  });

  it.todo("AUDIT F4-8: orphan stub routes (/payment/success, /twitch-migration, /terms/return) are removed or get real content");
});
