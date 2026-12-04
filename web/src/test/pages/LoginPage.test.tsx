import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api, ApiError } from "@/api";
import { resetAntibotForTests, type TurnstileApi } from "@/lib/antibot";
import type { MockApi } from "./helpers";
import { translate as t } from "@/i18n";
import { useAuthStore } from "@/stores/auth";
import LoginPage from "@/pages/auth/LoginPage";
import { deferred, makeUser, renderAt } from "./helpers";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createMockApi } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createMockApi() };
});

const loginMock = vi.fn();

function fillAndSubmit(name = "raccoon", pass = "hunter22") {
  fireEvent.change(screen.getByLabelText("Username"), { target: { value: name } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: pass } });
  fireEvent.submit(screen.getByLabelText("Username").closest("form")!);
}

describe("LoginPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAntibotForTests();
    (api as unknown as MockApi).getAntibotConfig.mockResolvedValue({ turnstileSiteKey: null, stepUp: false, paintTicket: false });
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    useAuthStore.setState({ login: loginMock });
    loginMock.mockResolvedValue(makeUser());
  });

  it("renders the sign-in card with username and password fields", () => {
    renderAt(<LoginPage />, "/login");
    expect(screen.getByText(t("auth.login.title"), { selector: "div" })).toBeInTheDocument();
    expect(screen.getByText(t("app.tagline"))).toBeInTheDocument();
    expect(screen.getByLabelText("Username")).toHaveAttribute("autocomplete", "username");
    expect(screen.getByLabelText("Password")).toHaveAttribute("type", "password");
    expect(screen.getByRole("button", { name: t("auth.login.title") })).toBeEnabled();
  });

  it("links to the register and reset pages", () => {
    renderAt(<LoginPage />, "/login");
    expect(screen.getByRole("link", { name: t("auth.register.title") })).toHaveAttribute(
      "href",
      "/login/register",
    );
    expect(screen.getByRole("link", { name: t("auth.login.forgot") })).toHaveAttribute(
      "href",
      "/login/reset",
    );
  });

  it("does not show the dev-accounts card in real API mode", () => {
    renderAt(<LoginPage />, "/login");
    expect(screen.queryByText(/Dev accounts/)).not.toBeInTheDocument();
    expect(screen.queryByText("moderator")).not.toBeInTheDocument();
  });


  it("submits the typed credentials to the auth store and navigates home", async () => {
    renderAt(<LoginPage />, "/login");
    fillAndSubmit("raccoon", "hunter22");
    await waitFor(() => expect(loginMock).toHaveBeenCalledWith("raccoon", "hunter22"));
    // Strict equality: toHaveTextContent("/") would also match "/login".
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/"));
  });

  it("navigates to the ?r= return target after a successful sign-in", async () => {
    renderAt(<LoginPage />, `/login?r=${encodeURIComponent("/join?invite=abc")}`);
    fillAndSubmit();
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/join?invite=abc"));
  });

  it("ignores a protocol-relative ?r= target and goes home (Batch 3, BUG-6)", async () => {
    renderAt(<LoginPage />, `/login?r=${encodeURIComponent("//evil.example")}`);
    fillAndSubmit();
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/"));
  });
  
  it("ignores a backslash ?r= target and goes home (Batch 3, BUG-6)", async () => {
    renderAt(<LoginPage />, `/login?r=${encodeURIComponent("/\\evil.example")}`);
    fillAndSubmit();
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/"));
  });

  it("ignores an absolute-URL ?r= target and goes home (Batch 3, BUG-6)", async () => {
    renderAt(<LoginPage />, `/login?r=${encodeURIComponent("https://evil.example/x")}`);
    fillAndSubmit();
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/"));
  });

  it("B-70: a tab after the slash (/%09/evil.example) goes home instead of failing after a good sign-in", async () => {
    renderAt(<LoginPage />, "/login?r=/%09/evil.example");
    fillAndSubmit();
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/"));
    // No "Something went wrong": the sign-in worked and the redirect was safe.
    expect(screen.queryByText(t("common.error.title"))).not.toBeInTheDocument();
  });

  it("B-70: keeps the path, query and hash of a same-origin target", async () => {
    renderAt(<LoginPage />, `/login?r=${encodeURIComponent("/moderation/tickets?status=open#top")}`);
    fillAndSubmit();
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/moderation/tickets?status=open"));
  });

  it("B-70: a relative target without a leading slash goes home", async () => {
    renderAt(<LoginPage />, `/login?r=${encodeURIComponent("admin")}`);
    fillAndSubmit();
    await waitFor(() => expect(loginMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/"));
  });

  it("goes home when ?r= is present but empty (Batch 3, BUG-6)", async () => {
    renderAt(<LoginPage />, "/login?r=");
    fillAndSubmit();
    await waitFor(() => expect(loginMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/"));
  });


  it("shows the ApiError message when the sign-in fails", async () => {
    loginMock.mockRejectedValue(new ApiError(403, "Account banned"));
    renderAt(<LoginPage />, "/login");
    fillAndSubmit();
    expect(await screen.findByRole("alert")).toHaveTextContent("Account banned");
    expect(screen.getByTestId("location").textContent).toBe("/login");
  });

  it("shows the generic error title for a non-ApiError failure", async () => {
    loginMock.mockRejectedValue(new TypeError("network down"));
    renderAt(<LoginPage />, "/login");
    fillAndSubmit();
    expect(await screen.findByRole("alert")).toHaveTextContent(t("common.error.title"));
  });

  it("disables the submit button while the sign-in is pending and re-enables it after failure", async () => {
    const pending = deferred<ReturnType<typeof makeUser>>();
    loginMock.mockReturnValue(pending.promise);
    renderAt(<LoginPage />, "/login");
    fillAndSubmit();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: t("auth.login.title") })).toBeDisabled(),
    );
    pending.reject(new ApiError(401, "Wrong password"));
    await screen.findByRole("alert");
    expect(screen.getByRole("button", { name: t("auth.login.title") })).toBeEnabled();
  });

  it("clears a previous error when a new attempt starts", async () => {
    loginMock.mockRejectedValueOnce(new ApiError(401, "Wrong password"));
    renderAt(<LoginPage />, "/login");
    fillAndSubmit();
    await screen.findByRole("alert");
    const pending = deferred<ReturnType<typeof makeUser>>();
    loginMock.mockReturnValueOnce(pending.promise);
    fireEvent.submit(screen.getByLabelText("Username").closest("form")!);
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    pending.resolve(makeUser());
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/"));
  });

  it("submits through the form's submit button with real typing", async () => {
    const user = userEvent.setup();
    renderAt(<LoginPage />, "/login");
    await user.type(screen.getByLabelText("Username"), "player");
    await user.type(screen.getByLabelText("Password"), "secret12");
    await user.click(screen.getByRole("button", { name: t("auth.login.title") }));
    await waitFor(() => expect(loginMock).toHaveBeenCalledWith("player", "secret12"));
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

describe("LoginPage with the human check on", () => {
  let widget: ReturnType<typeof fakeTurnstile>;
  beforeEach(() => {
    vi.clearAllMocks();
    resetAntibotForTests();
    (api as unknown as MockApi).getAntibotConfig.mockResolvedValue({ turnstileSiteKey: "site-1", stepUp: true, paintTicket: false });
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    useAuthStore.setState({ login: loginMock });
    loginMock.mockResolvedValue(makeUser());
    widget = fakeTurnstile();
  });
  afterEach(() => {
    delete window.turnstile;
  });

  it("asks for the check before sending, then sends its token with the credentials", async () => {
    renderAt(<LoginPage />, "/login");
    await waitFor(() => expect(window.turnstile!.render).toHaveBeenCalledWith(expect.any(HTMLElement), expect.objectContaining({ sitekey: "site-1", action: "login" })));
    fillAndSubmit();
    expect(await screen.findByText(t("antibot.completeCheck"))).toBeInTheDocument();
    expect(loginMock).not.toHaveBeenCalled();
    act(() => widget.solve!("tok-1"));
    fillAndSubmit();
    await waitFor(() => expect(loginMock).toHaveBeenCalledWith("raccoon", "hunter22", "tok-1"));
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent(/^\/$/));
  });

  it("runs the check again after a failed sign-in (a token is single-use)", async () => {
    loginMock.mockRejectedValueOnce(new ApiError(401, "Wrong username or password."));
    renderAt(<LoginPage />, "/login");
    await waitFor(() => expect(widget.solve).not.toBeNull());
    act(() => widget.solve!("tok-1"));
    fillAndSubmit();
    expect(await screen.findByText("Wrong username or password.")).toBeInTheDocument();
    expect(window.turnstile!.reset).toHaveBeenCalledWith("w1");
    fillAndSubmit();
    expect(await screen.findByText(t("antibot.completeCheck"))).toBeInTheDocument();
    expect(loginMock).toHaveBeenCalledTimes(1);
  });
});
