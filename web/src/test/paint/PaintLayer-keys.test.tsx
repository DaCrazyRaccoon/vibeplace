/**
 * src/map/PaintLayer.tsx keyboard contract: Space = brush, E = eraser,
 * Escape = unequip; tools are for signed-in players only. The map is absent
 * (null), so only the key handler runs.
 */
import { act, fireEvent, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createApiMock } = await import("../helpers/api-fake");
  return { ...types, API_MODE: "real", api: createApiMock({ onUnexpected: "throw" }) };
});
vi.mock("@/map/MapProvider", async () => (await import("../components/helpers/map-mock")).mapModule());

import { PaintLayer } from "@/map/PaintLayer";
import { usePaintQueue } from "@/map/paint-queue";
import { useMapUi } from "@/components/map/map-ui-store";
import { useAuthStore } from "@/stores/auth";
import type { MeProfile } from "@/api/types";
import { resetMapContext } from "../components/helpers/map-mock";
import { makeUser, resetPaintStores } from "./helpers";

function signIn(user: MeProfile) {
  act(() => useAuthStore.setState({ user, status: "authenticated" }));
}

function key(name: string, target: Element = document.body, init: KeyboardEventInit = {}) {
  act(() => {
    fireEvent.keyDown(target, { key: name, ...init });
  });
}

const paintMode = () => useMapUi.getState().paintMode;
const eraser = () => usePaintQueue.getState().eraser;

beforeEach(() => {
  resetPaintStores();
  resetMapContext(null);
});

describe("PaintLayer tool hotkeys", () => {
  it("Space toggles the brush for a signed-in player", () => {
    signIn(makeUser());
    render(<PaintLayer />);
    key(" ");
    expect(paintMode()).toBe(true);
    expect(eraser()).toBe(false);
    key(" ");
    expect(paintMode()).toBe(false);
  });

  it("E toggles the eraser for a signed-in player", () => {
    signIn(makeUser());
    render(<PaintLayer />);
    key("e");
    expect(paintMode()).toBe(true);
    expect(eraser()).toBe(true);
    key("E");
    expect(paintMode()).toBe(false);
  });

  it("Escape unequips the tool and the line tool but keeps the queue", () => {
    signIn(makeUser());
    usePaintQueue.getState().enqueue({ globalX: 1, globalY: 1, colorIndex: 7 });
    usePaintQueue.getState().setLineTool(true);
    render(<PaintLayer />);
    act(() => useMapUi.getState().setPaintMode(true));
    key("Escape");
    expect(paintMode()).toBe(false);
    expect(usePaintQueue.getState().lineTool).toBe(false);
    expect(usePaintQueue.getState().queue).toHaveLength(1);
  });

  it("a visitor cannot pick up a tool", () => {
    render(<PaintLayer />);
    key(" ");
    key("e");
    expect(paintMode()).toBe(false);
    expect(eraser()).toBe(false);
  });

  it("ignores keys typed into a text field", () => {
    signIn(makeUser());
    render(
      <>
        <PaintLayer />
        <input aria-label="search" />
      </>,
    );
    const input = document.querySelector("input")!;
    key(" ", input);
    key("e", input);
    expect(paintMode()).toBe(false);
  });

  it("leaves Space to a focused button", () => {
    signIn(makeUser());
    render(
      <>
        <PaintLayer />
        <button type="button">Zoom in</button>
      </>,
    );
    key(" ", document.querySelector("button")!);
    expect(paintMode()).toBe(false);
  });

  it("B-58 (fixed in Batch 7): Space does not enter paint mode for a banned player", () => {
    signIn(makeUser({ banned: true, suspensionReason: "griefing" }));
    render(<PaintLayer />);
    key(" ");
    expect(paintMode()).toBe(false);
  });

  it("B-58 (fixed in Batch 7): E does not enter paint mode for a timed-out player", () => {
    signIn(makeUser({ timeoutUntil: new Date(Date.now() + 3_600_000).toISOString() }));
    render(<PaintLayer />);
    key("e");
    expect(paintMode()).toBe(false);
  });

  it("B-58: Space and E open the appeal prompt for a suspended player, like the click gate", () => {
    signIn(makeUser({ banned: true, suspensionReason: "griefing" }));
    render(<PaintLayer />);
    key("e");
    expect(useMapUi.getState().suspendedPrompt).toBe(true);
    act(() => useMapUi.getState().setSuspendedPrompt(false));
    key(" ");
    expect(useMapUi.getState().suspendedPrompt).toBe(true);
    expect(eraser()).toBe(false);
  });

  it("B-58: an expired timeout no longer blocks the tools", () => {
    signIn(makeUser({ timeoutUntil: new Date(Date.now() - 1000).toISOString() }));
    render(<PaintLayer />);
    key(" ");
    expect(paintMode()).toBe(true);
    expect(useMapUi.getState().suspendedPrompt).toBe(false);
  });
});

describe("PaintLayer hotkey gate (B-60)", () => {
  it("ignores auto-repeat: holding Space toggles the brush once", () => {
    signIn(makeUser());
    render(<PaintLayer />);
    key(" ");
    key(" ", document.body, { repeat: true });
    key(" ", document.body, { repeat: true });
    expect(paintMode()).toBe(true);
  });

  it("ignores Ctrl, Cmd and Alt combinations (Ctrl+E is the browser's)", () => {
    signIn(makeUser());
    render(<PaintLayer />);
    key("e", document.body, { ctrlKey: true });
    key("e", document.body, { metaKey: true });
    key("e", document.body, { altKey: true });
    key(" ", document.body, { ctrlKey: true });
    expect(paintMode()).toBe(false);
    expect(eraser()).toBe(false);
  });

  it.each([
    ["a dialog", "dialog"],
    ["an alert dialog", "alertdialog"],
    ["a menu", "menu"],
    ["a listbox", "listbox"],
  ])("ignores E and Escape while focus is inside %s", (_label, role) => {
    signIn(makeUser());
    render(
      <>
        <PaintLayer />
        <div role={role}>
          <span tabIndex={0}>inside</span>
        </div>
      </>,
    );
    const inside = document.querySelector("span")!;
    key("e", inside);
    expect(paintMode()).toBe(false);
    act(() => useMapUi.getState().setPaintMode(true));
    key("Escape", inside);
    expect(paintMode()).toBe(true);
  });

  it("keeps working inside a non-modal map panel (the desktop pixel panel)", () => {
    signIn(makeUser());
    render(
      <>
        <PaintLayer />
        <div role="dialog" data-map-panel="">
          <span tabIndex={0}>inside</span>
        </div>
      </>,
    );
    key("e", document.querySelector("span")!);
    expect(paintMode()).toBe(true);
    expect(eraser()).toBe(true);
  });
});

describe("PaintLayer undo hotkey", () => {
  const queue = () => usePaintQueue.getState().queue.length;
  function paintTwoSteps() {
    usePaintQueue.getState().enqueue({ globalX: 1, globalY: 1, colorIndex: 7 });
    usePaintQueue.getState().enqueue({ globalX: 2, globalY: 1, colorIndex: 7 });
  }

  it("Ctrl+Z and Cmd+Z take back one step each", () => {
    signIn(makeUser());
    paintTwoSteps();
    render(<PaintLayer />);
    key("z", document.body, { ctrlKey: true });
    expect(queue()).toBe(1);
    key("Z", document.body, { metaKey: true });
    expect(queue()).toBe(0);
  });

  it("claims the key only when there was something to take back", () => {
    signIn(makeUser());
    render(<PaintLayer />);
    const idle = new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true });
    act(() => void document.body.dispatchEvent(idle));
    expect(idle.defaultPrevented).toBe(false);
    paintTwoSteps();
    const used = new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true });
    act(() => void document.body.dispatchEvent(used));
    expect(used.defaultPrevented).toBe(true);
  });

  it("leaves Ctrl+Z to a text field and to a dialog", () => {
    signIn(makeUser());
    paintTwoSteps();
    render(
      <>
        <PaintLayer />
        <input aria-label="field" />
        <div role="dialog">
          <button type="button">inside</button>
        </div>
      </>,
    );
    key("z", document.querySelector("input")!, { ctrlKey: true });
    key("z", document.querySelector("[role='dialog'] button")!, { ctrlKey: true });
    expect(queue()).toBe(2);
  });

  it("plain Z, Ctrl+Shift+Z and Ctrl+Alt+Z do nothing", () => {
    signIn(makeUser());
    paintTwoSteps();
    render(<PaintLayer />);
    key("z");
    key("z", document.body, { ctrlKey: true, shiftKey: true });
    key("z", document.body, { ctrlKey: true, altKey: true });
    expect(queue()).toBe(2);
  });
});
