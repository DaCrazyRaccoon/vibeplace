import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ReportDialog } from "@/components/map/ReportDialog";
import { useMapUi, type ReportTarget } from "@/components/map/map-ui-store";
import { apiMock, deferred, resetApiMock } from "./helpers/api-mock";
import { installPointerPolyfills } from "./helpers/dom";
import { makeSelection, makeUser } from "./helpers/fixtures";
import { createFakeMap, resetMapContext } from "./helpers/map-mock";
import { resetToastMock, toastMock } from "./helpers/ui-mocks";
import { resetStores, signIn } from "./helpers/stores";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
vi.mock("@/map", async () => (await import("./helpers/map-mock")).mapModule());
vi.mock("sonner", async () => (await import("./helpers/ui-mocks")).sonnerModule());

const snapshot = vi.hoisted(() => ({
  captureAreaSnapshot: vi.fn<(globalX: number, globalY: number) => Promise<File | null>>(),
}));
vi.mock("@/components/map/report-snapshot", () => snapshot);

installPointerPolyfills();

const SELECTION = makeSelection(1463, 854, 214, 55);
const SNAPSHOT_FILE = new File(["png"], "area-snapshot.png", { type: "image/png" });

function openReport(target: Partial<ReportTarget> = {}) {
  useMapUi.setState({
    reportTarget: { selection: SELECTION, painterId: 9, painterName: "Painter Pat", ...target },
  });
}

const submitButton = () => screen.getByRole("button", { name: "Submit report" });
const notes = () => screen.getByRole("textbox", { name: "Notes" });
const fileInput = () => screen.getByLabelText("Evidence image (optional)") as HTMLInputElement;
/** Controlled textarea — one change event is enough (per-key typing is slow in jsdom). */
const fillNotes = (value: string) => fireEvent.change(notes(), { target: { value } });

async function chooseReason(user: ReturnType<typeof userEvent.setup>, label = "Griefing") {
  await user.click(screen.getByRole("combobox", { name: "Reason" }));
  await user.click(await screen.findByRole("option", { name: label }));
}

function pickFile(file: File) {
  fireEvent.change(fileInput(), { target: { files: [file] } });
}

beforeEach(() => {
  resetStores();
  resetApiMock();
  resetToastMock();
  resetMapContext(createFakeMap({ zoom: 12.5 }));
  snapshot.captureAreaSnapshot.mockReset().mockResolvedValue(SNAPSHOT_FILE);
  signIn(makeUser());
});

describe("ReportDialog shell", () => {
  it("renders nothing without a report target", () => {
    render(<ReportDialog />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the title, the painter name and a disabled submit button", () => {
    openReport();
    render(<ReportDialog />);
    const dialog = screen.getByRole("dialog", { name: "Report pixel" });
    expect(dialog).toHaveTextContent("Report this pixel and its painter to the moderators. · Painter Pat");
    expect(submitButton()).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "Reason" })).toHaveTextContent("Select a reason");
    expect(screen.getByText("Leave empty and a snapshot of the area around the pixel is attached automatically. Any image up to 10 MB.")).toBeInTheDocument();
  });

  it("omits the painter suffix when the name is unknown", () => {
    openReport({ painterName: undefined });
    render(<ReportDialog />);
    // Exact match on the description element: no " — <name>" appended.
    expect(screen.getByText("Report this pixel and its painter to the moderators.")).toBeInTheDocument();
    expect(screen.queryByText(/ · /)).toBeNull();
  });

  it("closes from Cancel and from Escape", async () => {
    const user = userEvent.setup();
    openReport();
    render(<ReportDialog />);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(useMapUi.getState().reportTarget).toBeNull();
    act(() => openReport());
    await user.keyboard("{Escape}");
    expect(useMapUi.getState().reportTarget).toBeNull();
  });

  it("lists every ban reason except the ip-list one", async () => {
    const user = userEvent.setup();
    openReport();
    render(<ReportDialog />);
    await user.click(screen.getByRole("combobox", { name: "Reason" }));
    const options = (await screen.findAllByRole("option")).map((o) => o.textContent);
    expect(options).toEqual([
      "Inappropriate content",
      "Hate speech",
      "Doxxing",
      "Botting",
      "Griefing",
      "Multi-accounting",
      "Copyright",
      "Other",
    ]);
  });
});

describe("ReportDialog validation", () => {
  it("enables submit only with a reason and at least five trimmed characters of notes", async () => {
    const user = userEvent.setup();
    openReport();
    render(<ReportDialog />);
    await user.type(notes(), "  abcd  ");
    expect(submitButton()).toBeDisabled();
    await chooseReason(user);
    expect(submitButton()).toBeDisabled();
    await user.type(notes(), "e");
    expect(submitButton()).toBeEnabled();
    await user.clear(notes());
    expect(submitButton()).toBeDisabled();
  });

  it("rejects non-image files and files over 10 MB, accepts a valid image", () => {
    openReport();
    render(<ReportDialog />);
    pickFile(new File(["x"], "notes.txt", { type: "text/plain" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Image must be an image file of at most 10 MB.");
    const big = new File(["x"], "big.png", { type: "image/png" });
    Object.defineProperty(big, "size", { value: 10 * 1024 * 1024 + 1 });
    pickFile(big);
    expect(screen.getByRole("alert")).toHaveTextContent("Image must be an image file of at most 10 MB.");
    const ok = new File(["x"], "ok.png", { type: "image/png" });
    Object.defineProperty(ok, "size", { value: 10 * 1024 * 1024 });
    pickFile(ok);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("clears the error and the image when the file selection is emptied", () => {
    openReport();
    render(<ReportDialog />);
    pickFile(new File(["x"], "notes.txt", { type: "text/plain" }));
    expect(screen.getByRole("alert")).toBeInTheDocument();
    fireEvent.change(fileInput(), { target: { files: [] } });
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("ReportDialog submit", () => {
  it("captures an area snapshot when no image is attached and sends the report", async () => {
    const user = userEvent.setup();
    apiMock.reportUser.mockResolvedValue({});
    openReport();
    render(<ReportDialog />);
    await chooseReason(user, "Hate speech");
    fillNotes("  This is offensive  ");
    await user.click(submitButton());
    expect(snapshot.captureAreaSnapshot).toHaveBeenCalledWith(SELECTION.globalX, SELECTION.globalY);
    await waitFor(() => expect(apiMock.reportUser).toHaveBeenCalledTimes(1));
    expect(apiMock.reportUser).toHaveBeenCalledWith({
      reportedUserId: 9,
      latitude: SELECTION.lngLat.lat,
      longitude: SELECTION.lngLat.lng,
      zoom: 12.5,
      reason: "hate-speech",
      notes: "This is offensive",
      image: SNAPSHOT_FILE,
    });
    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith("Report submitted. Follow it under My reports."),
    );
    expect(useMapUi.getState().reportTarget).toBeNull();
  });

  it("uses the attached image instead of a snapshot", async () => {
    const user = userEvent.setup();
    apiMock.reportUser.mockResolvedValue({});
    openReport();
    render(<ReportDialog />);
    const evidence = new File(["x"], "proof.jpg", { type: "image/jpeg" });
    pickFile(evidence);
    await chooseReason(user);
    fillNotes("griefing spree");
    await user.click(submitButton());
    await waitFor(() => expect(apiMock.reportUser).toHaveBeenCalledTimes(1));
    expect(snapshot.captureAreaSnapshot).not.toHaveBeenCalled();
    expect(apiMock.reportUser.mock.calls[0][0].image).toBe(evidence);
    expect(apiMock.reportUser.mock.calls[0][0].reason).toBe("griefing");
  });

  it("falls back to zoom 11 when the map is not available", async () => {
    const user = userEvent.setup();
    resetMapContext(null);
    apiMock.reportUser.mockResolvedValue({});
    openReport();
    render(<ReportDialog />);
    await chooseReason(user);
    fillNotes("griefing spree");
    await user.click(submitButton());
    await waitFor(() => expect(apiMock.reportUser).toHaveBeenCalledTimes(1));
    expect(apiMock.reportUser.mock.calls[0][0].zoom).toBe(11);
  });

  it("asks for a manual attachment when the snapshot fails", async () => {
    const user = userEvent.setup();
    snapshot.captureAreaSnapshot.mockResolvedValue(null);
    openReport();
    render(<ReportDialog />);
    await chooseReason(user);
    fillNotes("griefing spree");
    await user.click(submitButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't capture an automatic snapshot. Please attach an image instead.",
    );
    expect(apiMock.reportUser).not.toHaveBeenCalled();
    expect(useMapUi.getState().reportTarget).not.toBeNull();
    expect(submitButton()).toBeEnabled();
  });

  it("shows the busy state while submitting and the error when the api fails", async () => {
    const user = userEvent.setup();
    const pending = deferred<Record<string, never>>();
    apiMock.reportUser.mockReturnValueOnce(pending.promise);
    openReport();
    render(<ReportDialog />);
    await chooseReason(user);
    fillNotes("griefing spree");
    await user.click(submitButton());
    await screen.findByRole("button", { name: "Submitting…" });
    expect(screen.getByRole("button", { name: "Submitting…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    await act(async () => pending.reject(new Error("500")));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't submit the report. Retry.");
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
    expect(submitButton()).toBeEnabled();
    expect(useMapUi.getState().reportTarget).not.toBeNull();
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("does nothing on submit when signed out (button stays enabled)", async () => {
    const user = userEvent.setup();
    signIn(null);
    openReport();
    render(<ReportDialog />);
    await chooseReason(user);
    fillNotes("griefing spree");
    expect(submitButton()).toBeEnabled();
    await user.click(submitButton());
    await act(async () => {});
    expect(snapshot.captureAreaSnapshot).not.toHaveBeenCalled();
    expect(apiMock.reportUser).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("starts blank when the dialog is reopened for the same pixel (B-38)", async () => {
    const user = userEvent.setup();
    openReport();
    render(<ReportDialog />);
    fillNotes("draft text");
    await chooseReason(user);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => openReport());
    // The form state lives inside the Radix content, which unmounts on close.
    expect(notes()).toHaveValue("");
    expect(screen.getByRole("combobox", { name: "Reason" })).toHaveTextContent("Select a reason");
    expect(submitButton()).toBeDisabled();
  });

  it("B-38: an evidence image from the previous report is not sent with the next one", async () => {
    const user = userEvent.setup();
    apiMock.reportUser.mockResolvedValue({});
    openReport();
    render(<ReportDialog />);
    pickFile(new File(["x"], "old-proof.jpg", { type: "image/jpeg" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    act(() => openReport({ painterId: 10, painterName: "Other Olly" }));
    await chooseReason(user);
    fillNotes("griefing spree");
    await user.click(submitButton());
    await waitFor(() => expect(apiMock.reportUser).toHaveBeenCalledTimes(1));
    expect(snapshot.captureAreaSnapshot).toHaveBeenCalledTimes(1);
    expect(apiMock.reportUser.mock.calls[0][0]).toMatchObject({ reportedUserId: 10, image: SNAPSHOT_FILE });
  });

  it("B-38 (fixed in Batch 7): the form starts blank on every open — reason and notes reset for a new report target", async () => {
    const user = userEvent.setup();
    openReport();
    render(<ReportDialog />);
    fillNotes("draft text");
    await chooseReason(user);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    act(() => openReport({ painterId: 10, painterName: "Other Olly" }));
    expect(notes()).toHaveValue("");
    expect(screen.getByRole("combobox", { name: "Reason" })).toHaveTextContent("Select a reason");
    expect(submitButton()).toBeDisabled();
  });
});

describe("ReportDialog for an alliance chat message", () => {
  const onReported = vi.fn();
  const openChatReport = () =>
    useMapUi.setState({ chatReportTarget: { messageId: 41, authorName: "Other", body: "rude words", onReported } });

  beforeEach(() => onReported.mockReset());

  it("shows the message, asks for a reason only, and has no image field", async () => {
    openChatReport();
    render(<ReportDialog />);
    const dialog = screen.getByRole("dialog", { name: "Report message" });
    expect(dialog).toHaveTextContent("Message from Other");
    expect(dialog).toHaveTextContent("rude words");
    expect(screen.queryByLabelText("Evidence image (optional)")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Notes (optional)" })).toHaveAttribute("maxlength", "500");
    expect(submitButton()).toBeDisabled();
    await chooseReason(userEvent.setup(), "Hate speech");
    expect(submitButton()).toBeEnabled();
  });

  it("sends the reason and the trimmed notes, marks the message and closes", async () => {
    apiMock.reportAllianceChatMessage.mockResolvedValue({ success: true });
    const user = userEvent.setup();
    openChatReport();
    render(<ReportDialog />);
    await chooseReason(user, "Hate speech");
    fireEvent.change(screen.getByRole("textbox", { name: "Notes (optional)" }), { target: { value: "  again  " } });
    await user.click(submitButton());
    await waitFor(() => expect(apiMock.reportAllianceChatMessage).toHaveBeenCalledWith(41, { reason: "hate-speech", notes: "again" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onReported).toHaveBeenCalledTimes(1);
    expect(toastMock.success).toHaveBeenCalledWith("Report submitted. Follow it under My reports.");
    expect(apiMock.reportUser).not.toHaveBeenCalled();
    expect(snapshot.captureAreaSnapshot).not.toHaveBeenCalled();
    expect(useMapUi.getState().chatReportTarget).toBeNull();
  });

  it("without notes sends the reason alone", async () => {
    apiMock.reportAllianceChatMessage.mockResolvedValue({ success: true });
    const user = userEvent.setup();
    openChatReport();
    render(<ReportDialog />);
    await chooseReason(user);
    await user.click(submitButton());
    await waitFor(() => expect(apiMock.reportAllianceChatMessage).toHaveBeenCalledWith(41, { reason: "griefing" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("a message reported before is marked and the dialog closes; other refusals say why and stay", async () => {
    const { ApiError } = await import("@/api");
    const user = userEvent.setup();
    openChatReport();
    render(<ReportDialog />);
    await chooseReason(user);
    apiMock.reportAllianceChatMessage.mockRejectedValueOnce(new ApiError(409, "You already have an open report about this player", {}));
    await user.click(submitButton());
    expect(await screen.findByRole("alert")).toHaveTextContent("You already have an open report about this player.");
    apiMock.reportAllianceChatMessage.mockRejectedValueOnce(new ApiError(429, "Too many reports. Please try again later.", {}));
    await user.click(submitButton());
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Too many reports. Try again later."));
    apiMock.reportAllianceChatMessage.mockRejectedValueOnce(new ApiError(404, "Not Found", {}));
    await user.click(submitButton());
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("This message was deleted."));
    expect(onReported).not.toHaveBeenCalled();
    apiMock.reportAllianceChatMessage.mockRejectedValueOnce(new ApiError(409, "You already reported this message", {}));
    await user.click(submitButton());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onReported).toHaveBeenCalledTimes(1);
  });
});
