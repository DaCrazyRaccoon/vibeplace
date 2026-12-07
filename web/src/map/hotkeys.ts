/**
 * The one "should this key event be handled" gate for map shortcuts (audit
 * B-60, S-21): Space / E / I / Escape and WASD-arrow panning.
 *
 * A shortcut fires only when the keyboard is not busy elsewhere:
 * - no Ctrl / Cmd / Alt (Ctrl+E, Cmd+I belong to the browser);
 * - no auto-repeat for toggles (holding Space must not flip the brush);
 * - not while typing in a text field;
 * - not inside a widget that owns its keys (menus, lists, tab lists, radio
 *   and toggle groups, sliders) or a dialog.
 *
 * Map-side panels that are not modal (the desktop pixel panel, the palette
 * popover) carry `data-map-panel`: shortcuts keep working inside them.
 */

/** Attribute that marks a non-modal panel on the map (see above). */
export const MAP_PANEL_ATTRIBUTE = "data-map-panel";

/** Composite widgets that handle arrows, typeahead or Space themselves. */
const KEY_WIDGET_SELECTOR = [
  "[role='menu']",
  "[role='menubar']",
  "[role='listbox']",
  "[role='tablist']",
  "[role='radiogroup']",
  "[role='radio']",
  "[role='toolbar']",
  "[role='grid']",
  "[role='tree']",
  "[role='treegrid']",
  "[role='slider']",
  "[role='spinbutton']",
  "[role='combobox']",
].join(", ");

const DIALOG_SELECTOR = `[role='dialog']:not([${MAP_PANEL_ATTRIBUTE}]), [role='alertdialog']`;

/** A text field: typing there must never trigger a map shortcut. */
export function isTextField(element: Element | null): boolean {
  if (!(element instanceof HTMLElement)) return false;
  return (
    element.tagName === "INPUT" ||
    element.tagName === "TEXTAREA" ||
    element.tagName === "SELECT" ||
    element.isContentEditable === true
  );
}

/** Focus (or a key event's target) belongs to a text field, a key-owning widget or a dialog. */
export function isKeyboardBusy(element: Element | null): boolean {
  if (!element) return false;
  return isTextField(element) || element.closest(`${KEY_WIDGET_SELECTOR}, ${DIALOG_SELECTOR}`) != null;
}

export interface ShortcutOptions {
  /** Let auto-repeat through (held pan keys). Toggles leave this off. */
  allowRepeat?: boolean;
}

/** True when a map shortcut may act on this keydown (see the module comment). */
export function shouldHandleShortcut(event: KeyboardEvent, options: ShortcutOptions = {}): boolean {
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  if (event.repeat && !options.allowRepeat) return false;
  return !isKeyboardBusy(event.target instanceof Element ? event.target : null);
}

/**
 * How the player last moved the focus: with the pointer (a click, a tap) or
 * with the keyboard (Tab). The arrow keys do not count: on the map they move
 * the map and the focus stays where the click put it. Kept here and not read from
 * `:focus-visible`, which a browser may switch on at the key press itself.
 */
let focusByPointer = false;
export const FOCUS_KEYS = new Set(["Tab"]);

export function setFocusByPointer(byPointer: boolean): void {
  focusByPointer = byPointer;
}

export function isFocusByPointer(): boolean {
  return focusByPointer;
}
