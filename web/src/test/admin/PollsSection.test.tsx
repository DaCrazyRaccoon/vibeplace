/** Admin, Events page: the template polls section. */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { api, ApiError } from "@/api";
import type { EventPoll } from "@/api/types";
import { PollsSection } from "@/pages/admin/events/PollsSection";
import { type ApiMock, confirmDialog, pending, resetApiMock } from "./helpers";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createApiMock } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createApiMock() };
});

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), loading: vi.fn(), dismiss: vi.fn() },
}));

const mockApi = api as unknown as ApiMock;

const OPEN: EventPoll = {
  id: 4,
  title: "Next mosaic",
  createdAt: "2026-12-08T00:00:00.000Z",
  closesAt: "2099-01-01T00:00:00.000Z",
  closedAt: null,
  open: true,
  winnerOptionId: null,
  totalVotes: 3,
  options: [
    { id: 11, title: "Fox", imageUrl: "/event/polls/4/options/11/image.png?v=a", width: 64, height: 64, votes: 2, percent: 66.7 },
    { id: 12, title: "Tree", imageUrl: "/event/polls/4/options/12/image.png?v=b", width: 64, height: 64, votes: 1, percent: 33.3 },
  ],
};
const CLOSED: EventPoll = { ...OPEN, id: 3, title: "Autumn", open: false, closedAt: "2026-12-01T00:00:00.000Z", winnerOptionId: 11 };

const png = (name: string, size = 10) => new File([new Uint8Array(size)], name, { type: "image/png" });
const future = () => {
  const at = new Date(Date.now() + 3 * 86_400_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
};

function fill(options: Array<{ title: string; file?: File }>, title = "Spring", closes = future()) {
  fireEvent.change(screen.getByLabelText("Question"), { target: { value: title } });
  fireEvent.change(screen.getByLabelText("Closes"), { target: { value: closes } });
  options.forEach((option, index) => {
    fireEvent.change(screen.getByLabelText(`Option ${index + 1} title`), { target: { value: option.title } });
    if (option.file) fireEvent.change(screen.getByLabelText(`Option ${index + 1} picture`), { target: { files: [option.file] } });
  });
}

beforeEach(() => {
  resetApiMock(mockApi);
  vi.clearAllMocks();
  mockApi.getAdminEventPolls.mockResolvedValue({ polls: [] });
});

/** Renders the section, waits for the empty list and opens the form behind "New poll". */
async function renderWithForm() {
  render(<PollsSection />);
  await screen.findByText("No polls yet.");
  fireEvent.click(screen.getByRole("button", { name: "New poll" }));
}

describe("PollsSection", () => {
  it("keeps the form behind New poll, and what was typed when it is closed", async () => {
    render(<PollsSection />);
    await screen.findByText("No polls yet.");
    const button = screen.getByRole("button", { name: "New poll" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByLabelText("Question")).toBeNull();
    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById(button.getAttribute("aria-controls") ?? "")).toHaveFocus();
    fireEvent.change(screen.getByLabelText("Question"), { target: { value: "Half done" } });
    fireEvent.click(button);
    expect(screen.getByLabelText("Question")).not.toBeVisible();
    expect(screen.getByText("Draft kept")).toBeInTheDocument();
    fireEvent.click(button);
    expect(screen.getByLabelText("Question")).toHaveValue("Half done");
    expect(screen.queryByText("Draft kept")).toBeNull();
  });

  it("holds its place while the polls load, then says when there are none", async () => {
    mockApi.getAdminEventPolls.mockReturnValue(pending());
    const first = render(<PollsSection />);
    expect(first.container.querySelector("[data-slot=skeleton]")).not.toBeNull();
    first.unmount();
    mockApi.getAdminEventPolls.mockResolvedValue({ polls: [] });
    render(<PollsSection />);
    expect(await screen.findByText("No polls yet.")).toBeInTheDocument();
  });

  it("keeps between two and six options", async () => {
    await renderWithForm();
    expect(screen.getByRole("button", { name: "Remove option 1" })).toBeDisabled();
    const add = screen.getByRole("button", { name: "Add option" });
    for (let count = 2; count < 6; count++) fireEvent.click(add);
    expect(screen.getAllByLabelText(/^Option \d title$/)).toHaveLength(6);
    expect(add).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Remove option 6" }));
    expect(screen.getAllByLabelText(/^Option \d title$/)).toHaveLength(5);
  });

  it("checks the form before anything is sent", async () => {
    await renderWithForm();
    const start = screen.getByRole("button", { name: "Start poll" });
    fireEvent.click(start);
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a question.");
    fill([], "Spring", "2020-01-01T00:00");
    fireEvent.click(start);
    expect(screen.getByRole("alert")).toHaveTextContent("Pick a closing time in the future.");
    fill([{ title: "" }]);
    fireEvent.click(start);
    expect(screen.getByRole("alert")).toHaveTextContent("Option 1 needs a title.");
    fill([{ title: "Fox" }]);
    fireEvent.click(start);
    expect(screen.getByRole("alert")).toHaveTextContent("Option 1 needs a picture.");
    fill([{ title: "Fox", file: new File(["x"], "fox.jpg", { type: "image/jpeg" }) }]);
    fireEvent.click(start);
    expect(screen.getByRole("alert")).toHaveTextContent("The picture of option 1 must be a PNG.");
    fill([{ title: "Fox", file: png("fox.png", 512 * 1024 + 1) }]);
    fireEvent.click(start);
    expect(screen.getByRole("alert")).toHaveTextContent("The picture of option 1 is over 512 KiB.");
    expect(mockApi.uploadEventPollImage).not.toHaveBeenCalled();
    expect(mockApi.createEventPoll).not.toHaveBeenCalled();
  });

  it("uploads each picture, starts the poll and reloads the list", async () => {
    mockApi.uploadEventPollImage.mockResolvedValueOnce({ success: true, imageId: 21, width: 8, height: 8 }).mockResolvedValueOnce({ success: true, imageId: 22, width: 8, height: 8 });
    mockApi.createEventPoll.mockResolvedValue({ success: true, id: 9 });
    await renderWithForm();
    const fox = png("fox.png");
    const tree = png("tree.png");
    const closes = future();
    fill([{ title: " Fox ", file: fox }, { title: "Tree", file: tree }], " Spring ", closes);
    mockApi.getAdminEventPolls.mockResolvedValue({ polls: [OPEN] });
    fireEvent.click(screen.getByRole("button", { name: "Start poll" }));
    await waitFor(() => expect(mockApi.createEventPoll).toHaveBeenCalled());
    expect(mockApi.uploadEventPollImage.mock.calls.map(([file]) => file)).toEqual([fox, tree]);
    expect(mockApi.createEventPoll).toHaveBeenCalledWith({
      title: "Spring",
      closesAt: new Date(closes).toISOString(),
      options: [{ title: "Fox", imageId: 21 }, { title: "Tree", imageId: 22 }],
    });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Poll started."));
    expect(await screen.findByText("Next mosaic")).toBeInTheDocument();
    expect(screen.getByLabelText("Question")).toHaveValue("");
    // The emptied form closes behind its button.
    expect(screen.getByRole("button", { name: "New poll" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Draft kept")).toBeNull();
  });

  it("shows the server's refusal and keeps the form", async () => {
    mockApi.uploadEventPollImage.mockRejectedValue(new ApiError(400, "The picture must be a PNG", { error: "The picture must be a PNG" }));
    await renderWithForm();
    fill([{ title: "Fox", file: png("fox.png") }, { title: "Tree", file: png("tree.png") }]);
    fireEvent.click(screen.getByRole("button", { name: "Start poll" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The picture must be a PNG");
    expect(screen.getByLabelText("Question")).toHaveValue("Spring");
    expect(mockApi.createEventPoll).not.toHaveBeenCalled();
  });

  it("lists a poll with its live counts and closes it after a confirmation", async () => {
    mockApi.getAdminEventPolls.mockResolvedValue({ polls: [OPEN] });
    mockApi.closeEventPoll.mockResolvedValue({ success: true });
    render(<PollsSection />);
    const item = (await screen.findByText("Next mosaic")).closest("li")!;
    expect(within(item).getByText("Open")).toBeInTheDocument();
    expect(item).toHaveTextContent("3 votes");
    expect(item).toHaveTextContent("2 votes, 66.7%");
    expect(item).toHaveTextContent("1 vote, 33.3%");
    expect(within(item).queryByRole("link", { name: "Download winning picture" })).toBeNull();
    fireEvent.click(within(item).getByRole("button", { name: "Close now" }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent('Close "Next mosaic" now?');
    expect(mockApi.closeEventPoll).not.toHaveBeenCalled();
    await act(async () => void (await confirmDialog("Close now")));
    await waitFor(() => expect(mockApi.closeEventPoll).toHaveBeenCalledWith(4));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Poll closed."));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    // The list was asked again: let that answer land.
    await act(async () => {});
    expect(mockApi.getAdminEventPolls).toHaveBeenCalledTimes(2);
  });

  it("offers the winning picture of a closed poll as a download and deletes a poll", async () => {
    mockApi.getAdminEventPolls.mockResolvedValue({ polls: [CLOSED] });
    mockApi.deleteEventPoll.mockResolvedValue({ success: true });
    render(<PollsSection />);
    const item = (await screen.findByText("Autumn")).closest("li")!;
    expect(within(item).getByText("Closed")).toBeInTheDocument();
    expect(item).toHaveTextContent('"Fox" won. Start the next mosaic with its picture.');
    const link = within(item).getByRole("link", { name: "Download winning picture" });
    expect(link).toHaveAttribute("href", "/event/polls/4/options/11/image.png?v=a&download=1");
    expect(link).toHaveAttribute("download", "Fox.png");
    expect(within(item).queryByRole("button", { name: "Close now" })).toBeNull();
    fireEvent.click(within(item).getByRole("button", { name: "Delete" }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent('Delete "Autumn"?');
    await act(async () => void (await confirmDialog("Delete")));
    await waitFor(() => expect(mockApi.deleteEventPoll).toHaveBeenCalledWith(3));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Poll deleted."));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    // The list was asked again: let that answer land.
    await act(async () => {});
  });

  it("offers a retry when the list fails", async () => {
    mockApi.getAdminEventPolls.mockRejectedValueOnce(new Error("down")).mockResolvedValue({ polls: [] });
    render(<PollsSection />);
    expect(await screen.findByText("Couldn't load the polls.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No polls yet.")).toBeInTheDocument();
  });
});
