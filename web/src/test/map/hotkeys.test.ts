/**
 * src/map/hotkeys.ts — the one "should this key event be handled" gate for
 * map shortcuts (audit B-60, S-21) and the busy-keyboard check that keyboard
 * panning uses (audit B-41).
 */
import { afterEach, describe, expect, it } from "vitest";
import { isKeyboardBusy, isTextField, shouldHandleShortcut } from "@/map/hotkeys";

function keydown(target: Element, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key: "e", bubbles: true, ...init });
  target.dispatchEvent(event);
  return event;
}

/** An element inside a container with the given attributes. */
function inside(attributes: Record<string, string>): HTMLElement {
  const container = document.createElement("div");
  for (const [name, value] of Object.entries(attributes)) container.setAttribute(name, value);
  const child = document.createElement("button");
  container.appendChild(child);
  document.body.appendChild(container);
  return child;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("isTextField", () => {
  it("is true for inputs, textareas, selects and contenteditable elements", () => {
    const editable = document.createElement("div");
    Object.defineProperty(editable, "isContentEditable", { value: true });
    for (const element of [
      document.createElement("input"),
      document.createElement("textarea"),
      document.createElement("select"),
      editable,
    ]) {
      expect(isTextField(element)).toBe(true);
    }
  });

  it("is false for buttons, the body and null", () => {
    expect(isTextField(document.createElement("button"))).toBe(false);
    expect(isTextField(document.body)).toBe(false);
    expect(isTextField(null)).toBe(false);
  });
});

describe("isKeyboardBusy", () => {
  it.each(["menu", "menubar", "listbox", "tablist", "radiogroup", "toolbar", "grid", "tree", "slider", "dialog", "alertdialog"])(
    "is true inside role=%s",
    (role) => {
      expect(isKeyboardBusy(inside({ role }))).toBe(true);
    },
  );

  it("is true for a text field and for a radio item (toggle group) itself", () => {
    expect(isKeyboardBusy(document.createElement("input"))).toBe(true);
    const radio = document.createElement("button");
    radio.setAttribute("role", "radio");
    expect(isKeyboardBusy(radio)).toBe(true);
  });

  it("is false for the body, a plain button, a plain group and null", () => {
    expect(isKeyboardBusy(document.body)).toBe(false);
    expect(isKeyboardBusy(document.createElement("button"))).toBe(false);
    expect(isKeyboardBusy(inside({ role: "group" }))).toBe(false);
    expect(isKeyboardBusy(null)).toBe(false);
  });

  it("is false inside a non-modal map panel marked data-map-panel", () => {
    expect(isKeyboardBusy(inside({ role: "dialog", "data-map-panel": "" }))).toBe(false);
  });
});

describe("shouldHandleShortcut", () => {
  it("accepts a plain key on the body", () => {
    expect(shouldHandleShortcut(keydown(document.body))).toBe(true);
  });

  it("accepts Shift (E and Shift+E are the same shortcut)", () => {
    expect(shouldHandleShortcut(keydown(document.body, { key: "E", shiftKey: true }))).toBe(true);
  });

  it.each([{ ctrlKey: true }, { metaKey: true }, { altKey: true }])("rejects %o", (init) => {
    expect(shouldHandleShortcut(keydown(document.body, init))).toBe(false);
  });

  it("rejects auto-repeat unless allowRepeat", () => {
    const event = keydown(document.body, { repeat: true });
    expect(shouldHandleShortcut(event)).toBe(false);
    expect(shouldHandleShortcut(event, { allowRepeat: true })).toBe(true);
  });

  it("rejects keys typed into a text field or pressed inside a dialog or menu", () => {
    const input = document.createElement("input");
    document.body.appendChild(input);
    expect(shouldHandleShortcut(keydown(input))).toBe(false);
    expect(shouldHandleShortcut(keydown(inside({ role: "dialog" })))).toBe(false);
    expect(shouldHandleShortcut(keydown(inside({ role: "menu" })))).toBe(false);
  });

  it("accepts keys inside a non-modal map panel", () => {
    expect(shouldHandleShortcut(keydown(inside({ role: "dialog", "data-map-panel": "" })))).toBe(true);
  });

  it("accepts an event whose target is the window (not an element)", () => {
    const event = new KeyboardEvent("keydown", { key: "e" });
    window.dispatchEvent(event);
    expect(shouldHandleShortcut(event)).toBe(true);
  });
});
