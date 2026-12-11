/** Group F: the "Link your account" card of the account page, and "Remove form link" of the admin Users page. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { LinkAccountCard } from "@/components/account/LinkAccountCard";
import { FormLinkAction } from "@/components/staff/FormLinkAction";
import { ApiError } from "@/api";
import type { MeProfile } from "@/api/types";
import type { LinkFormView } from "@/api/types-link";
import { translate as t } from "@/i18n";
import { apiMock, deferred, resetApiMock } from "./helpers/api-mock";
import { makeUser } from "./helpers/fixtures";
import { resetStores, signIn } from "./helpers/stores";
import { resetToastMock, toastMock } from "./helpers/ui-mocks";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
vi.mock("sonner", async () => (await import("./helpers/ui-mocks")).sonnerModule());

const QUESTIONS = ["Who are you?", "Who invited you?"];

function linkUser(overrides: Partial<MeProfile> = {}): MeProfile {
  return makeUser({
    linked: false,
    linkMethods: { email: false, discord: false, form: false },
    linkForm: { enabled: true, status: "none" },
    paintRequiresLink: false,
    ...overrides,
  });
}

function formView(overrides: Partial<LinkFormView> = {}): LinkFormView {
  return {
    enabled: true,
    questions: QUESTIONS,
    maxAnswerLength: 500,
    linked: false,
    linkMethods: { email: false, discord: false, form: false },
    offered: { email: true, discord: true, form: true },
    paintRequiresLink: false,
    status: "none",
    request: null,
    retryAt: null,
    ...overrides,
  };
}

function show(user: MeProfile, path = "/account") {
  const refresh = signIn(user);
  const view = render(
    <MemoryRouter initialEntries={[path]}>
      <LinkAccountCard user={user} />
    </MemoryRouter>,
  );
  return { ...view, refresh };
}

beforeEach(() => {
  resetStores();
  resetApiMock();
  resetToastMock();
});

describe("LinkAccountCard", () => {
  it("renders nothing for a server that does not tell about linking", () => {
    const { container } = show(makeUser());
    expect(container).toBeEmptyDOMElement();
  });

  it("without the form: shows email and Discord, no staff review, and asks the server nothing", () => {
    show(linkUser({ linkForm: { enabled: false, status: "none" } }));
    expect(screen.getByText(t("linking.title"))).toBeInTheDocument();
    expect(screen.getByText(t("linking.badge.unlinked"))).toBeInTheDocument();
    expect(screen.getByText(t("linking.method.email"))).toBeInTheDocument();
    expect(screen.getByText(t("linking.method.discord"))).toBeInTheDocument();
    expect(screen.queryByText(t("linking.method.form"))).not.toBeInTheDocument();
    expect(screen.getByText(t("linking.body"))).toBeInTheDocument();
    expect(apiMock.getLinkForm).not.toHaveBeenCalled();
  });

  it("says that painting needs a link where the server requires it", () => {
    show(linkUser({ linkForm: { enabled: false, status: "none" }, paintRequiresLink: true }));
    expect(screen.getByText(t("linking.body.required"))).toBeInTheDocument();
  });

  it("shows a linked account and which way is done", () => {
    show(linkUser({ linked: true, linkMethods: { email: true, discord: false, form: false }, linkForm: { enabled: false, status: "none" } }));
    expect(screen.getByText(t("linking.badge.linked"))).toBeInTheDocument();
    const email = screen.getByText(t("linking.method.email")).closest("li")!;
    expect(within(email).getByText(t("linking.state.done"))).toBeInTheDocument();
    const discord = screen.getByText(t("linking.method.discord")).closest("li")!;
    expect(within(discord).getByText(t("linking.state.open"))).toBeInTheDocument();
  });

  it("with the form: shows the questions as labelled fields and sends the trimmed answers", async () => {
    apiMock.getLinkForm.mockResolvedValue(formView());
    apiMock.submitLinkForm.mockResolvedValue({
      success: true,
      ...formView({
        status: "pending",
        request: { id: 1, status: "pending", answers: [{ question: QUESTIONS[0], answer: "Sam" }, { question: QUESTIONS[1], answer: "Alex" }], staffNote: null, createdAt: "2026-12-01T10:00:00.000Z", decidedAt: null },
      }),
    });
    const { refresh } = show(linkUser());
    const first = await screen.findByLabelText(QUESTIONS[0]);
    const second = screen.getByLabelText(QUESTIONS[1]);
    expect(first.tagName).toBe("TEXTAREA");
    expect(first).toHaveAttribute("maxlength", "500");
    // 16 px on a phone, so the page does not zoom.
    expect(first.className).toContain("text-base");
    const send = screen.getByRole("button", { name: t("linking.form.submit") });
    expect(send).toBeDisabled();

    const user = userEvent.setup();
    await user.type(first, "  Sam ");
    expect(screen.getByText("6/500")).toBeInTheDocument();
    expect(send).toBeDisabled();
    await user.type(second, "Alex");
    expect(send).toBeEnabled();
    await user.click(send);

    await waitFor(() => expect(apiMock.submitLinkForm).toHaveBeenCalledWith(["Sam", "Alex"]));
    expect(await screen.findByText(t("linking.pending.body"))).toBeInTheDocument();
    expect(screen.getByText("Sam")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: t("linking.form.submit") })).not.toBeInTheDocument();
    expect(toastMock.success).toHaveBeenCalledWith(t("linking.form.sent"));
    expect(refresh).toHaveBeenCalled();
  });

  it("shows the server's refusal and keeps the answers", async () => {
    apiMock.getLinkForm.mockResolvedValue(formView({ questions: [QUESTIONS[0]] }));
    apiMock.submitLinkForm.mockRejectedValue(new ApiError(409, "Your request is waiting for review", { error: "Your request is waiting for review", status: 409 }));
    show(linkUser());
    const field = await screen.findByLabelText(QUESTIONS[0]);
    fireEvent.change(field, { target: { value: "Sam" } });
    fireEvent.click(screen.getByRole("button", { name: t("linking.form.submit") }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Your request is waiting for review"));
    expect(screen.getByLabelText(QUESTIONS[0])).toHaveValue("Sam");
  });

  it("pending: shows the state and the answers, no form", async () => {
    apiMock.getLinkForm.mockResolvedValue(
      formView({
        status: "pending",
        request: { id: 4, status: "pending", answers: [{ question: QUESTIONS[0], answer: "Line one\nLine two" }], staffNote: null, createdAt: "2026-12-01T10:00:00.000Z", decidedAt: null },
      }),
    );
    show(linkUser({ linkForm: { enabled: true, status: "pending" } }));
    expect(screen.getByText(t("linking.state.pending"))).toBeInTheDocument();
    expect(await screen.findByText(t("linking.pending.body"))).toBeInTheDocument();
    expect(screen.getByText(/Line one/)).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("declined: shows the staff note and when a new request is possible, no form until then", async () => {
    apiMock.getLinkForm.mockResolvedValue(
      formView({
        status: "declined",
        request: { id: 4, status: "declined", answers: [], staffNote: "Tell us who invited you.", createdAt: "2026-12-01T10:00:00.000Z", decidedAt: "2026-12-02T10:00:00.000Z" },
        retryAt: "2099-01-01T00:00:00.000Z",
      }),
    );
    show(linkUser({ linkForm: { enabled: true, status: "declined" } }));
    expect(await screen.findByText(t("linking.declined.note", { note: "Tell us who invited you." }))).toBeInTheDocument();
    expect(screen.getByText(/You can send a new request after/)).toBeInTheDocument();
    expect(screen.getByText(t("linking.state.declined"))).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("declined a day ago: the form is back under the note", async () => {
    apiMock.getLinkForm.mockResolvedValue(
      formView({
        status: "declined",
        request: { id: 4, status: "declined", answers: [], staffNote: null, createdAt: "2026-12-01T10:00:00.000Z", decidedAt: "2026-12-02T10:00:00.000Z" },
      }),
    );
    show(linkUser({ linkForm: { enabled: true, status: "declined" } }));
    expect(await screen.findByLabelText(QUESTIONS[0])).toBeInTheDocument();
    expect(screen.queryByText(/You can send a new request after/)).not.toBeInTheDocument();
  });

  it("approved: says so and shows no form", async () => {
    apiMock.getLinkForm.mockResolvedValue(formView({ status: "approved", linked: true, linkMethods: { email: false, discord: false, form: true } }));
    show(linkUser({ linked: true, linkMethods: { email: false, discord: false, form: true }, linkForm: { enabled: true, status: "approved" } }));
    expect(await screen.findByText(t("linking.approved.body"))).toBeInTheDocument();
    expect(screen.getByText(t("linking.state.approved"))).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("hides a way the server does not offer", async () => {
    apiMock.getLinkForm.mockResolvedValue(formView({ offered: { email: false, discord: false, form: true } }));
    show(linkUser());
    await screen.findByLabelText(QUESTIONS[0]);
    expect(screen.queryByText(t("linking.method.email"))).not.toBeInTheDocument();
    expect(screen.queryByText(t("linking.method.discord"))).not.toBeInTheDocument();
    expect(screen.getByText(t("linking.method.form"))).toBeInTheDocument();
  });

  it("shows a placeholder while loading and an error with a retry", async () => {
    const first = deferred<LinkFormView>();
    apiMock.getLinkForm.mockReturnValueOnce(first.promise);
    show(linkUser());
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    first.reject(new Error("offline"));
    expect(await screen.findByText(t("linking.loadFailed"))).toBeInTheDocument();
    apiMock.getLinkForm.mockResolvedValue(formView());
    fireEvent.click(screen.getByRole("button", { name: t("common.retry") }));
    expect(await screen.findByLabelText(QUESTIONS[0])).toBeInTheDocument();
  });

  it("is the target of /account#link", () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const { container } = show(linkUser({ linkForm: { enabled: false, status: "none" } }), "/account#link");
    expect(container.querySelector("#link")).not.toBeNull();
    expect(scroll).toHaveBeenCalled();
  });
});

describe("FormLinkAction", () => {
  const target = { id: 6, name: "Pixel Pro" };

  it("renders nothing for an account without a form link", () => {
    const { container } = render(<FormLinkAction user={target} onRemoved={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("asks first, then removes the link and tells the page", async () => {
    apiMock.removeFormLink.mockResolvedValue({ success: true });
    const onRemoved = vi.fn();
    render(<FormLinkAction user={{ ...target, form_linked: true }} onRemoved={onRemoved} />);
    fireEvent.click(screen.getByRole("button", { name: t("admin.users.formLink.remove") }));
    const dialog = await screen.findByRole("alertdialog", { name: t("admin.users.formLink.confirm.title", { name: "Pixel Pro" }) });
    expect(apiMock.removeFormLink).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: t("admin.users.formLink.remove") }));
    await waitFor(() => expect(onRemoved).toHaveBeenCalledTimes(1));
    expect(apiMock.removeFormLink).toHaveBeenCalledWith(6);
    expect(toastMock.success).toHaveBeenCalledWith(t("admin.users.formLink.removed"));
  });

  it("shows the server's refusal", async () => {
    apiMock.removeFormLink.mockRejectedValue(new ApiError(404, "This account has no form link", { error: "This account has no form link", status: 404 }));
    const onRemoved = vi.fn();
    render(<FormLinkAction user={{ ...target, form_linked: true }} onRemoved={onRemoved} />);
    fireEvent.click(screen.getByRole("button", { name: t("admin.users.formLink.remove") }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: t("admin.users.formLink.remove") }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("This account has no form link"));
    expect(onRemoved).not.toHaveBeenCalled();
  });
});
