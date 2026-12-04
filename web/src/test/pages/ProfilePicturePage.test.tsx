import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { api, ApiError } from "@/api";
import type { MeProfile } from "@/api/types";
import { translate as t } from "@/i18n";
import { useAuthStore } from "@/stores/auth";
import ProfilePicturePage from "@/pages/ProfilePicturePage";
import { makeUser, pending, renderAt, resetMockApi, type MockApi } from "./helpers";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createMockApi } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createMockApi() };
});

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), loading: vi.fn(() => 1), info: vi.fn(), dismiss: vi.fn() },
}));

// The editor is its own unit; expose its props through a stub.
vi.mock("@/components/profile/PfpEditor", () => ({
  PfpEditor: ({
    open,
    file,
    price,
    busy,
    onCancel,
    onConfirm,
  }: {
    open: boolean;
    file: File | null;
    price: string;
    busy: boolean;
    onCancel: () => void;
    onConfirm: (image: Blob) => void;
  }) =>
    open ? (
      <div data-testid="pfp-editor" data-file={file ? file.name : "blank"} data-price={price} data-busy={String(busy)}>
        <button type="button" onClick={() => onConfirm(new Blob(["png"], { type: "image/png" }))}>
          editor-confirm
        </button>
        <button type="button" onClick={onCancel}>
          editor-cancel
        </button>
      </div>
    ) : null,
}));

const mockApi = api as unknown as MockApi;
const refreshMock = vi.fn();
const PRICE = (20_000).toLocaleString();

function withUser(overrides: Partial<MeProfile> = {}) {
  const user = makeUser({ droplets: 50_000, ...overrides });
  useAuthStore.setState({ user, status: "authenticated", refresh: refreshMock });
  return user;
}

function fileInput(): HTMLInputElement {
  return document.querySelector('input[type="file"]') as HTMLInputElement;
}

function chooseFile(file: File) {
  fireEvent.change(fileInput(), { target: { files: [file] } });
}

describe("ProfilePicturePage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetMockApi(mockApi);
    // The page loads the gallery on mount; unprimed, it stays in flight (strict api fake).
    mockApi.getProfilePictures.mockReturnValue(pending());
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    refreshMock.mockResolvedValue(makeUser());
  });

  describe("header", () => {
    it("loads the gallery on mount and shows the price, balance and 'no picture' state", () => {
      withUser({ droplets: 25_000, picture: "" });
      renderAt(<ProfilePicturePage />, "/profile-picture");
      expect(mockApi.getProfilePictures).toHaveBeenCalledTimes(1);
      expect(screen.getByText(t("profilePicture.title"))).toBeInTheDocument();
      expect(screen.getByText(t("profilePicture.body", { price: PRICE }))).toBeInTheDocument();
      expect(screen.getByText(t("profilePicture.none"))).toBeInTheDocument();
      expect(screen.getByText(t("store.balance", { droplets: (25_000).toLocaleString() }))).toBeInTheDocument();
      expect(screen.getByText("RA")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: t("profilePicture.remove") })).not.toBeInTheDocument();
      expect(screen.getByText(t("common.loading"))).toBeInTheDocument();
      expect(fileInput()).toHaveAttribute("accept", "image/*");
    });

    it("shows the current-picture label and a remove button when a picture is set", () => {
      withUser({ picture: "data:image/png;base64,AAA" });
      renderAt(<ProfilePicturePage />, "/profile-picture");
      expect(screen.getByText(t("profilePicture.current"))).toBeInTheDocument();
      expect(screen.getByRole("button", { name: t("profilePicture.remove") })).toBeEnabled();
    });

    it("removes the picture with changeProfilePicture(null), toasts and refreshes", async () => {
      withUser({ picture: "data:image/png;base64,AAA" });
      mockApi.changeProfilePicture.mockResolvedValue({ success: true });
      renderAt(<ProfilePicturePage />, "/profile-picture");
      await userEvent.click(screen.getByRole("button", { name: t("profilePicture.remove") }));
      await waitFor(() => expect(mockApi.changeProfilePicture).toHaveBeenCalledWith(null));
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith(t("profilePicture.change.success")));
      await waitFor(() => expect(refreshMock).toHaveBeenCalledTimes(1));
    });

    it("gates upload and draw on the 20,000-droplet price and shows the hint when short", () => {
      withUser({ droplets: 19_999 });
      renderAt(<ProfilePicturePage />, "/profile-picture");
      expect(screen.getByRole("button", { name: t("profilePicture.upload", { price: PRICE }) })).toBeDisabled();
      expect(screen.getByRole("button", { name: t("pfp.drawNew") })).toBeDisabled();
      expect(screen.getByText(t("profilePicture.notEnough", { price: PRICE }))).toBeInTheDocument();
    });

    it("enables upload and draw at exactly the price", () => {
      withUser({ droplets: 20_000 });
      renderAt(<ProfilePicturePage />, "/profile-picture");
      expect(screen.getByRole("button", { name: t("profilePicture.upload", { price: PRICE }) })).toBeEnabled();
      expect(screen.getByRole("button", { name: t("pfp.drawNew") })).toBeEnabled();
      expect(screen.queryByText(t("profilePicture.notEnough", { price: PRICE }))).not.toBeInTheDocument();
    });

    it("renders with a missing user (balance 0, everything gated)", () => {
      useAuthStore.setState({ user: null, status: "unauthenticated" });
      renderAt(<ProfilePicturePage />, "/profile-picture");
      expect(screen.getByText(t("store.balance", { droplets: "0" }))).toBeInTheDocument();
      expect(screen.getByText("?")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: t("pfp.drawNew") })).toBeDisabled();
    });
  });

  describe("gallery", () => {
    it("shows the error state with a retry", async () => {
      withUser();
      mockApi.getProfilePictures.mockRejectedValueOnce(new Error("down"));
      renderAt(<ProfilePicturePage />, "/profile-picture");
      const alert = await screen.findByRole("alert");
      mockApi.getProfilePictures.mockResolvedValueOnce([]);
      await userEvent.click(within(alert).getByRole("button", { name: t("common.retry") }));
      expect(mockApi.getProfilePictures).toHaveBeenCalledTimes(2);
      expect(await screen.findByText(t("profilePicture.empty"))).toBeInTheDocument();
    });

    it("lists pictures, marking the one in use and letting the others be selected", async () => {
      withUser({ picture: "data:b" });
      mockApi.getProfilePictures.mockResolvedValue([
        { id: 1, url: "data:a" },
        { id: 2, url: "data:b" },
      ]);
      mockApi.changeProfilePicture.mockResolvedValue({ success: true });
      renderAt(<ProfilePicturePage />, "/profile-picture");
      const inUse = await screen.findByRole("button", { name: t("profilePicture.inUse") });
      expect(inUse).toBeDisabled();
      expect(inUse).toHaveAttribute("data-variant", "secondary");
      const use = screen.getByRole("button", { name: t("profilePicture.use") });
      expect(use).toHaveAttribute("data-variant", "outline");
      expect(screen.getAllByRole("listitem")).toHaveLength(2);
      await userEvent.click(use);
      await waitFor(() => expect(mockApi.changeProfilePicture).toHaveBeenCalledWith(1));
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith(t("profilePicture.change.success")));
      await waitFor(() => expect(refreshMock).toHaveBeenCalledTimes(1));
      // Selecting does not refetch the gallery.
      expect(mockApi.getProfilePictures).toHaveBeenCalledTimes(1);
    });

    it("toasts the ApiError message or the change error when selecting fails", async () => {
      withUser();
      mockApi.getProfilePictures.mockResolvedValue([{ id: 1, url: "data:a" }]);
      renderAt(<ProfilePicturePage />, "/profile-picture");
      const use = await screen.findByRole("button", { name: t("profilePicture.use") });
      mockApi.changeProfilePicture.mockRejectedValueOnce(new ApiError(404, "No such picture"));
      await userEvent.click(use);
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith("No such picture"));
      mockApi.changeProfilePicture.mockRejectedValueOnce(new Error("boom"));
      await userEvent.click(use);
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t("profilePicture.change.error")));
      expect(refreshMock).not.toHaveBeenCalled();
    });
  });

  describe("editor flow", () => {
    it("the upload button opens the hidden file input", async () => {
      withUser();
      renderAt(<ProfilePicturePage />, "/profile-picture");
      const clickSpy = vi.spyOn(fileInput(), "click");
      await userEvent.click(screen.getByRole("button", { name: t("profilePicture.upload", { price: PRICE }) }));
      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId("pfp-editor")).not.toBeInTheDocument();
    });

    it("rejects non-image files with a toast and does not open the editor", () => {
      withUser();
      renderAt(<ProfilePicturePage />, "/profile-picture");
      chooseFile(new File(["x"], "notes.txt", { type: "text/plain" }));
      expect(toast.error).toHaveBeenCalledWith(t("profilePicture.notImage"));
      expect(screen.queryByTestId("pfp-editor")).not.toBeInTheDocument();
      expect(fileInput().value).toBe("");
    });

    it("rejects images over 2 MB with a toast", () => {
      withUser();
      renderAt(<ProfilePicturePage />, "/profile-picture");
      chooseFile(new File([new Uint8Array(2 * 1024 * 1024 + 1)], "big.png", { type: "image/png" }));
      expect(toast.error).toHaveBeenCalledWith(t("profilePicture.tooLarge"));
      expect(screen.queryByTestId("pfp-editor")).not.toBeInTheDocument();
    });

    it("accepts an image of exactly 2 MB and opens the editor with the file", () => {
      withUser();
      renderAt(<ProfilePicturePage />, "/profile-picture");
      chooseFile(new File([new Uint8Array(2 * 1024 * 1024)], "ok.png", { type: "image/png" }));
      expect(toast.error).not.toHaveBeenCalled();
      const editor = screen.getByTestId("pfp-editor");
      expect(editor).toHaveAttribute("data-file", "ok.png");
      expect(editor).toHaveAttribute("data-price", PRICE);
      expect(editor).toHaveAttribute("data-busy", "false");
    });

    it("'draw from scratch' opens the editor with a blank canvas and cancel closes it", async () => {
      withUser();
      renderAt(<ProfilePicturePage />, "/profile-picture");
      await userEvent.click(screen.getByRole("button", { name: t("pfp.drawNew") }));
      expect(screen.getByTestId("pfp-editor")).toHaveAttribute("data-file", "blank");
      await userEvent.click(screen.getByRole("button", { name: "editor-cancel" }));
      expect(screen.queryByTestId("pfp-editor")).not.toBeInTheDocument();
    });

    it("confirming uploads the blob, toasts, closes the editor, reloads the gallery and refreshes /me", async () => {
      withUser();
      mockApi.getProfilePictures.mockResolvedValue([]);
      mockApi.uploadProfilePicture.mockResolvedValue({ success: true, pictureId: 9, pictureUrl: "data:new" });
      renderAt(<ProfilePicturePage />, "/profile-picture");
      await screen.findByText(t("profilePicture.empty"));
      await userEvent.click(screen.getByRole("button", { name: t("pfp.drawNew") }));
      await userEvent.click(screen.getByRole("button", { name: "editor-confirm" }));
      await waitFor(() => expect(mockApi.uploadProfilePicture).toHaveBeenCalledTimes(1));
      expect(mockApi.uploadProfilePicture.mock.calls[0][0]).toBeInstanceOf(Blob);
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith(t("profilePicture.upload.success")));
      await waitFor(() => expect(screen.queryByTestId("pfp-editor")).not.toBeInTheDocument());
      await waitFor(() => expect(mockApi.getProfilePictures).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(refreshMock).toHaveBeenCalledTimes(1));
    });

    it("keeps the editor open and toasts the ApiError message / the upload error on failure", async () => {
      withUser();
      renderAt(<ProfilePicturePage />, "/profile-picture");
      await userEvent.click(screen.getByRole("button", { name: t("pfp.drawNew") }));
      mockApi.uploadProfilePicture.mockRejectedValueOnce(new ApiError(402, "Not enough droplets"));
      await userEvent.click(screen.getByRole("button", { name: "editor-confirm" }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Not enough droplets"));
      expect(screen.getByTestId("pfp-editor")).toBeInTheDocument();
      mockApi.uploadProfilePicture.mockRejectedValueOnce(new Error("boom"));
      await userEvent.click(screen.getByRole("button", { name: "editor-confirm" }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t("profilePicture.upload.error")));
      expect(mockApi.getProfilePictures).toHaveBeenCalledTimes(1);
      expect(refreshMock).not.toHaveBeenCalled();
    });

    it("B-72: a double confirm starts one paid upload, not two", async () => {
      withUser();
      mockApi.uploadProfilePicture.mockReturnValue(pending());
      renderAt(<ProfilePicturePage />, "/profile-picture");
      await userEvent.click(screen.getByRole("button", { name: t("pfp.drawNew") }));
      const confirm = screen.getByRole("button", { name: "editor-confirm" });
      fireEvent.click(confirm);
      fireEvent.click(confirm);
      expect(mockApi.uploadProfilePicture).toHaveBeenCalledTimes(1);
    });

    it("passes busy=true to the editor while the upload is pending", async () => {
      withUser();
      mockApi.uploadProfilePicture.mockReturnValue(pending());
      renderAt(<ProfilePicturePage />, "/profile-picture");
      await userEvent.click(screen.getByRole("button", { name: t("pfp.drawNew") }));
      await userEvent.click(screen.getByRole("button", { name: "editor-confirm" }));
      await waitFor(() => expect(screen.getByTestId("pfp-editor")).toHaveAttribute("data-busy", "true"));
      expect(screen.getByRole("button", { name: t("pfp.drawNew") })).toBeDisabled();
    });
  });
});
