/** Measure tool: "Add to profile" for a measured area that fits a showcase slot. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { ShowcaseFromArea } from "@/components/map/ShowcaseFromArea";
import { fitsShowcase, type MeasuredRect } from "@/lib/showcase";
import { ApiError } from "@/api";
import { apiMock, resetApiMock } from "./helpers/api-mock";
import { installPointerPolyfills } from "./helpers/dom";
import { makeUser } from "./helpers/fixtures";
import { makeProfile } from "./helpers/social";
import { resetStores, signIn } from "./helpers/stores";
import { resetToastMock, toastMock } from "./helpers/ui-mocks";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
vi.mock("sonner", async () => (await import("./helpers/ui-mocks")).sonnerModule());

installPointerPolyfills();

const RECT = { x0: 1000, y0: 2000, width: 64, height: 32 };

beforeEach(() => {
  resetStores();
  resetApiMock();
  resetToastMock();
  signIn(makeUser({ id: 2 }));
});

/** The dialog with a button that opens it, as the measure panel's menu does. */
function Offer({ rect }: { rect: MeasuredRect }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Add to profile
      </button>
      <ShowcaseFromArea rect={rect} open={open} onOpenChange={setOpen} />
    </>
  );
}

describe("fitsShowcase", () => {
  it.each([
    [RECT, true],
    [{ ...RECT, width: 16, height: 512 }, true],
    [{ ...RECT, width: 15 }, false],
    [{ ...RECT, height: 513 }, false],
    // Across the antimeridian: past the east edge of the world.
    [{ ...RECT, x0: 2_047_990 }, true],
    [{ ...RECT, x0: 2_048_000 }, false],
  ])("%o → %s", (rect, fits) => {
    expect(fitsShowcase(rect)).toBe(fits);
  });
});

describe("ShowcaseFromArea", () => {
  it("shows no dialog when signed out or when the area does not fit", () => {
    signIn(null);
    const signedOut = render(<ShowcaseFromArea rect={RECT} open onOpenChange={() => {}} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    signedOut.unmount();
    signIn(makeUser({ id: 2 }));
    render(<ShowcaseFromArea rect={{ ...RECT, width: 8 }} open onOpenChange={() => {}} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("asks for a title, picks the first free slot and saves the area", async () => {
    apiMock.getUserProfile.mockResolvedValue(makeProfile({ id: 2, own: true }));
    apiMock.setShowcase.mockResolvedValue({ success: true, entry: makeProfile().showcase[0]! });
    render(<Offer rect={RECT} />);
    await userEvent.click(screen.getByRole("button", { name: "Add to profile" }));
    const dialog = await screen.findByRole("dialog", { name: "Add to your showcase" });
    expect(dialog).toHaveTextContent("64 × 32 px");
    expect(apiMock.getUserProfile).toHaveBeenCalledWith(2);
    // Slot 1 is taken by "Red fox": the first free one is slot 2.
    expect(await screen.findByRole("radio", { name: "Slot 1: Red fox" })).not.toBeChecked();
    expect(screen.getByRole("radio", { name: "Slot 2: empty" })).toBeChecked();
    const submit = screen.getByRole("button", { name: "Add to profile" });
    expect(submit).toBeDisabled();
    await userEvent.type(screen.getByLabelText("Title"), "  Blue owl ");
    await userEvent.click(submit);
    await waitFor(() => expect(apiMock.setShowcase).toHaveBeenCalledWith(1, { title: "Blue owl", x: 1000, y: 2000, w: 64, h: 32 }));
    expect(toastMock.success).toHaveBeenCalledWith("Added to your profile.");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("a taken slot is replaced, and a refusal keeps the dialog open", async () => {
    apiMock.getUserProfile.mockResolvedValue(makeProfile({ id: 2, own: true }));
    apiMock.setShowcase.mockRejectedValue(new ApiError(400, "The title contains offensive words", {}));
    render(<Offer rect={RECT} />);
    await userEvent.click(screen.getByRole("button", { name: "Add to profile" }));
    await userEvent.click(await screen.findByRole("radio", { name: "Slot 1: Red fox" }));
    await userEvent.type(screen.getByLabelText("Title"), "Fox");
    await userEvent.click(screen.getByRole("button", { name: "Replace" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("The title contains offensive words"));
    expect(apiMock.setShowcase).toHaveBeenCalledWith(0, expect.objectContaining({ title: "Fox" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("still offers the slots when the profile cannot be read", async () => {
    apiMock.getUserProfile.mockRejectedValue(new ApiError(500, "boom", {}));
    render(<Offer rect={RECT} />);
    await userEvent.click(screen.getByRole("button", { name: "Add to profile" }));
    expect(await screen.findByRole("radio", { name: "Slot 1: empty" })).toBeChecked();
  });
});
