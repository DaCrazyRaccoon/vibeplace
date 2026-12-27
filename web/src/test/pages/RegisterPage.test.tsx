import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { api, ApiError } from "@/api";
import { resetAntibotForTests, type TurnstileApi } from "@/lib/antibot";
import type { MockApi } from "./helpers";
import { translate as t } from "@/i18n";
import { useSiteConfig } from "@/lib/site-config";
import { useAuthStore } from "@/stores/auth";
import RegisterPage from "@/pages/auth/RegisterPage";
import { deferred, makeUser, renderAt, stubClipboard } from "./helpers";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createMockApi } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createMockApi() };
});

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), loading: vi.fn(() => 1), info: vi.fn(), dismiss: vi.fn() },
}));

const registerMock = vi.fn();

type Fields = { username?: string; email?: string; password?: string; confirm?: string };

function fill({ username = "raccoon", email = "rac@example.com", password = "hunter22x", confirm = password }: Fields = {}) {
  fireEvent.change(screen.getByLabelText(t("common.username")), { target: { value: username } });
  fireEvent.change(screen.getByLabelText(t("common.email")), { target: { value: email } });
  fireEvent.change(screen.getByLabelText(t("common.password")), { target: { value: password } });
  fireEvent.change(screen.getByLabelText(t("auth.register.confirm")), { target: { value: confirm } });
}

function submitForm() {
  fireEvent.submit(screen.getByLabelText(t("common.username")).closest("form")!);
}

const rulesBox = () => screen.getByRole("checkbox", { name: /agree/i });
const ageBox = () => screen.getByRole("checkbox", { name: t("auth.register.age") });

/** Ticks both boxes: the rules agreement and the minimum age. */
async function agree() {
  await userEvent.click(rulesBox());
  await userEvent.click(ageBox());
}

describe("RegisterPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAntibotForTests();
    (api as unknown as MockApi).getAntibotConfig.mockResolvedValue({ turnstileSiteKey: null, stepUp: false, paintTicket: false });
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    useAuthStore.setState({ register: registerMock });
    registerMock.mockResolvedValue({ user: makeUser(), recoveryCode: undefined });
  });

  describe("form", () => {
    it("asks for no email on a server without email", () => {
      useSiteConfig.setState({ config: { signupEmail: false, email: false, paintArea: null } });
      renderAt(<RegisterPage />, "/login/register");
      expect(screen.queryByLabelText(t("common.email"))).toBeNull();
      expect(screen.getByLabelText(t("common.username"))).toBeInTheDocument();
      act(() => useSiteConfig.setState({ config: { signupEmail: true, email: true, paintArea: null } }));
      expect(screen.getByLabelText(t("common.email"))).toBeInTheDocument();
    });

    it("waits for the server's settings, so the email field never appears and leaves", () => {
      useSiteConfig.setState({ pending: true });
      renderAt(<RegisterPage />, "/login/register");
      expect(screen.queryByLabelText(t("common.username"))).toBeNull();
      act(() => useSiteConfig.setState({ pending: false }));
      expect(screen.getByLabelText(t("common.username"))).toBeInTheDocument();
    });

    it("renders every field with its hint and the sign-in link", () => {
      renderAt(<RegisterPage />, "/login/register");
      expect(screen.getByText(t("auth.register.title"), { selector: "div" })).toBeInTheDocument();
      expect(screen.getByLabelText(t("common.username"))).toHaveAttribute("autocomplete", "username");
      expect(screen.getByText(t("auth.register.usernameHint"))).toBeInTheDocument();
      expect(screen.getByLabelText(t("common.email"))).toHaveAttribute("type", "email");
      expect(screen.getByText(t("auth.register.emailHint"))).toBeInTheDocument();
      expect(screen.getByLabelText(t("common.password"))).toHaveAttribute("autocomplete", "new-password");
      expect(screen.getByText(t("auth.register.passwordHint"))).toBeInTheDocument();
      expect(screen.getByLabelText(t("auth.register.confirm"))).toHaveAttribute("type", "password");
      expect(screen.getByRole("link", { name: t("auth.register.haveAccount") })).toHaveAttribute("href", "/login");
    });

    it("renders the rules agreement with a new-tab link to /login/rules", () => {
      renderAt(<RegisterPage />, "/login/register");
      const link = screen.getByRole("link", { name: t("auth.register.agree.link") });
      expect(link).toHaveAttribute("href", "/login/rules");
      expect(link).toHaveAttribute("target", "_blank");
      expect(link).toHaveAttribute("rel", "noreferrer");
      expect(screen.getByText(new RegExp(t("auth.register.agree.pre").trim()))).toBeInTheDocument();
      expect(rulesBox()).not.toBeChecked();
      expect(ageBox()).not.toBeChecked();
    });

    it("keeps the submit button disabled until the rules and the age boxes are both ticked", async () => {
      renderAt(<RegisterPage />, "/login/register");
      const submit = screen.getByRole("button", { name: t("auth.register.submit") });
      expect(submit).toBeDisabled();
      await userEvent.click(rulesBox());
      expect(rulesBox()).toBeChecked();
      // The rules alone are not enough: the age is confirmed too.
      expect(submit).toBeDisabled();
      await userEvent.click(ageBox());
      expect(submit).toBeEnabled();
      await userEvent.click(ageBox());
      expect(submit).toBeDisabled();
    });
  });

  describe("client-side validation (runs before any request)", () => {
    it("rejects a username shorter than 3 characters", async () => {
      renderAt(<RegisterPage />, "/login/register");
      await agree();
      fill({ username: "ab" });
      submitForm();
      expect(await screen.findByRole("alert")).toHaveTextContent(t("auth.register.invalidUsername"));
      expect(registerMock).not.toHaveBeenCalled();
    });

    it("rejects a username longer than 16 characters or with other symbols", async () => {
      renderAt(<RegisterPage />, "/login/register");
      await agree();
      fill({ username: "a".repeat(17) });
      submitForm();
      expect(await screen.findByRole("alert")).toHaveTextContent(t("auth.register.invalidUsername"));
      fill({ username: "bad name!" });
      submitForm();
      expect(await screen.findByRole("alert")).toHaveTextContent(t("auth.register.invalidUsername"));
      expect(registerMock).not.toHaveBeenCalled();
    });

    it("accepts letters, digits, dash and underscore in the username", async () => {
      renderAt(<RegisterPage />, "/login/register");
      await agree();
      fill({ username: "ok-Name_9" });
      submitForm();
      await waitFor(() => expect(registerMock).toHaveBeenCalledTimes(1));
      expect(registerMock.mock.calls[0][0]).toBe("ok-Name_9");
    });

    it("rejects an email without a dot after the @ (the page's own regex)", async () => {
      renderAt(<RegisterPage />, "/login/register");
      await agree();
      fill({ email: "foo@bar" });
      submitForm();
      expect(await screen.findByRole("alert")).toHaveTextContent(t("auth.register.invalidEmail"));
      expect(registerMock).not.toHaveBeenCalled();
    });

    it("rejects an email with whitespace or a missing local part", async () => {
      renderAt(<RegisterPage />, "/login/register");
      await agree();
      fill({ email: "@example.com" });
      submitForm();
      expect(await screen.findByRole("alert")).toHaveTextContent(t("auth.register.invalidEmail"));
      expect(registerMock).not.toHaveBeenCalled();
    });

    it("rejects a password shorter than 8 characters", async () => {
      renderAt(<RegisterPage />, "/login/register");
      await agree();
      fill({ password: "short7!", confirm: "short7!" });
      submitForm();
      expect(await screen.findByRole("alert")).toHaveTextContent(t("auth.register.shortPassword"));
      expect(registerMock).not.toHaveBeenCalled();
    });

    it("rejects mismatched password confirmation", async () => {
      renderAt(<RegisterPage />, "/login/register");
      await agree();
      fill({ password: "hunter22x", confirm: "hunter22y" });
      submitForm();
      expect(await screen.findByRole("alert")).toHaveTextContent(t("auth.register.mismatch"));
      expect(registerMock).not.toHaveBeenCalled();
    });

    it("rejects a submit without the rules agreement (form submit bypassing the disabled button)", async () => {
      renderAt(<RegisterPage />, "/login/register");
      fill();
      submitForm();
      expect(await screen.findByRole("alert")).toHaveTextContent(t("auth.register.agree.required"));
      expect(registerMock).not.toHaveBeenCalled();
    });

    it("checks the username before the email, password, confirmation and agreement", async () => {
      renderAt(<RegisterPage />, "/login/register");
      fill({ username: "x", email: "nope", password: "a", confirm: "b" });
      submitForm();
      expect(await screen.findByRole("alert")).toHaveTextContent(t("auth.register.invalidUsername"));
    });

    it("checks the email before the password", async () => {
      renderAt(<RegisterPage />, "/login/register");
      fill({ email: "nope", password: "a", confirm: "b" });
      submitForm();
      expect(await screen.findByRole("alert")).toHaveTextContent(t("auth.register.invalidEmail"));
    });
  });

  describe("submission", () => {
    it("registers with the trimmed email and rulesAccepted=true, then goes to the rules page", async () => {
      const user = userEvent.setup();
      renderAt(<RegisterPage />, "/login/register");
      await user.type(screen.getByLabelText(t("common.username")), "raccoon");
      await user.type(screen.getByLabelText(t("common.email")), "rac@example.com");
      await user.type(screen.getByLabelText(t("common.password")), "hunter22x");
      await user.type(screen.getByLabelText(t("auth.register.confirm")), "hunter22x");
      await user.click(rulesBox());
      await user.click(ageBox());
      await user.click(screen.getByRole("button", { name: t("auth.register.submit") }));
      await waitFor(() =>
        expect(registerMock).toHaveBeenCalledWith("raccoon", "hunter22x", "rac@example.com", { rulesAccepted: true, ageConfirmed: true }),
      );
      await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/login/rules"));
    });

    it("shows the ApiError message from the server", async () => {
      registerMock.mockRejectedValue(new ApiError(409, "Username taken"));
      renderAt(<RegisterPage />, "/login/register");
      await agree();
      fill();
      submitForm();
      expect(await screen.findByRole("alert")).toHaveTextContent("Username taken");
      expect(screen.getByTestId("location").textContent).toBe("/login/register");
    });

    it("shows the generic error title for a non-ApiError failure", async () => {
      registerMock.mockRejectedValue(new Error("boom"));
      renderAt(<RegisterPage />, "/login/register");
      await agree();
      fill();
      submitForm();
      expect(await screen.findByRole("alert")).toHaveTextContent(t("common.error.title"));
    });

    it("disables the submit button while the request is pending", async () => {
      const pending = deferred<{ user: ReturnType<typeof makeUser>; recoveryCode?: string }>();
      registerMock.mockReturnValue(pending.promise);
      renderAt(<RegisterPage />, "/login/register");
      await agree();
      fill();
      submitForm();
      await waitFor(() =>
        expect(screen.getByRole("button", { name: t("auth.register.submit") })).toBeDisabled(),
      );
      pending.reject(new ApiError(500, "later"));
      await screen.findByRole("alert");
      expect(screen.getByRole("button", { name: t("auth.register.submit") })).toBeEnabled();
    });
  });

  describe("recovery-code screen", () => {
    let restoreClipboard: () => void;
    const writeText = vi.fn();

    beforeEach(() => {
      writeText.mockReset();
      writeText.mockResolvedValue(undefined);
      restoreClipboard = stubClipboard(writeText);
      registerMock.mockResolvedValue({ user: makeUser(), recoveryCode: "ABCD-EFGH-IJKL" });
    });

    afterEach(() => restoreClipboard());

    async function reachCodeScreen() {
      renderAt(<RegisterPage />, "/login/register");
      await agree();
      fill();
      submitForm();
      await screen.findByText("ABCD-EFGH-IJKL");
    }

    it("replaces the form with the one-time code instead of navigating", async () => {
      await reachCodeScreen();
      expect(screen.getByText(t("auth.register.recovery.title"))).toBeInTheDocument();
      expect(screen.getByText(t("auth.register.recovery.subtitle"))).toBeInTheDocument();
      expect(screen.getByText(t("auth.register.recovery.warning"))).toBeInTheDocument();
      expect(screen.queryByLabelText(t("common.username"))).not.toBeInTheDocument();
      expect(screen.getByTestId("location").textContent).toBe("/login/register");
    });

    it("copies the code to the clipboard, shows the copied toast and swaps the icon", async () => {
      const setTimeoutSpy = vi.spyOn(window, "setTimeout");
      await reachCodeScreen();
      await userEvent.click(screen.getByRole("button", { name: new RegExp(`^${t("auth.register.recovery.copy")}`) }));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith("ABCD-EFGH-IJKL"));
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith(t("auth.register.recovery.copied")));
      expect(document.querySelector("svg.lucide-check")).not.toBeNull();
      expect(setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), 1600);
    });

    it("reverts the copied icon 1.6 s later (timer-driven)", async () => {
      await reachCodeScreen();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        await act(async () => {
          fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${t("auth.register.recovery.copy")}`) }));
          for (let tick = 0; tick < 8; tick++) await Promise.resolve();
        });
        expect(writeText).toHaveBeenCalledWith("ABCD-EFGH-IJKL");
        expect(document.querySelector("svg.lucide-check")).not.toBeNull();
        act(() => {
          vi.advanceTimersByTime(1599);
        });
        expect(document.querySelector("svg.lucide-check")).not.toBeNull();
        act(() => {
          vi.advanceTimersByTime(1);
        });
        expect(document.querySelector("svg.lucide-check")).toBeNull();
        expect(document.querySelector("svg.lucide-copy")).not.toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it("reports a clipboard failure with an error toast", async () => {
      writeText.mockRejectedValue(new Error("denied"));
      await reachCodeScreen();
      await userEvent.click(screen.getByRole("button", { name: new RegExp(`^${t("auth.register.recovery.copy")}`) }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t("common.copyFailed")));
      expect(toast.success).not.toHaveBeenCalled();
    });

    it("continues to the rules page with replace navigation", async () => {
      await reachCodeScreen();
      await userEvent.click(screen.getByRole("button", { name: t("auth.register.recovery.continue") }));
      await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/login/rules"));
    });
  });
});

/** A stand-in for Cloudflare's script: hands the test the widget's token callback. */
function fakeTurnstile() {
  const state: { solve: ((token: string) => void) | null } = { solve: null };
  window.turnstile = {
    render: vi.fn((_el: HTMLElement, options: { callback: (token: string) => void }) => {
      state.solve = options.callback;
      return "w1";
    }),
    reset: vi.fn(),
    remove: vi.fn(),
  } as unknown as TurnstileApi;
  return state;
}

describe("RegisterPage with the human check on", () => {
  let widget: ReturnType<typeof fakeTurnstile>;
  beforeEach(() => {
    vi.clearAllMocks();
    resetAntibotForTests();
    (api as unknown as MockApi).getAntibotConfig.mockResolvedValue({ turnstileSiteKey: "site-1", stepUp: true, paintTicket: false });
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    useAuthStore.setState({ register: registerMock });
    registerMock.mockResolvedValue({ user: makeUser(), recoveryCode: undefined });
    widget = fakeTurnstile();
  });
  afterEach(() => {
    delete window.turnstile;
  });

  it("needs the check before sending, then sends its token with the form", async () => {
    renderAt(<RegisterPage />, "/login/register");
    await waitFor(() => expect(window.turnstile!.render).toHaveBeenCalledWith(expect.any(HTMLElement), expect.objectContaining({ sitekey: "site-1", action: "signup" })));
    fill();
    await agree();
    submitForm();
    expect(await screen.findByText(t("antibot.completeCheck"))).toBeInTheDocument();
    expect(registerMock).not.toHaveBeenCalled();
    act(() => widget.solve!("tok-1"));
    submitForm();
    await waitFor(() => expect(registerMock).toHaveBeenCalledWith("raccoon", "hunter22x", "rac@example.com", { rulesAccepted: true, ageConfirmed: true }, "tok-1"));
  });

  it("runs the check again when the server refuses the sign-up", async () => {
    registerMock.mockRejectedValueOnce(new ApiError(400, "The human check failed. Please try again."));
    renderAt(<RegisterPage />, "/login/register");
    await waitFor(() => expect(widget.solve).not.toBeNull());
    fill();
    await agree();
    act(() => widget.solve!("tok-1"));
    submitForm();
    expect(await screen.findByText("The human check failed. Please try again.")).toBeInTheDocument();
    expect(window.turnstile!.reset).toHaveBeenCalledWith("w1");
  });
});
