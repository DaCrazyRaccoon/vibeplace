/**
 * src/map/paint-queue.ts — locks in CURRENT behaviour (zero-change contract).
 * Audit quirks are asserted as they behave today and paired with it.todo.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  return { ...types, API_MODE: "real", api: { paint: vi.fn(), getMe: vi.fn(), getAntibotConfig: vi.fn(), getPaintTicket: vi.fn() } };
});

import { api, ApiError, SEASON } from "@/api";
import { resetAntibotForTests } from "@/lib/antibot";
import { getAvailableCharges } from "@/components/paint/use-charges";
import {
  DEFAULT_PAINT_COLOR,
  MAX_PIXELS_PER_REQUEST,
  PAINT_COLOR_STORAGE_KEY,
  UNDO_LIMIT,
  currentPixelCost,
  onPaintEvent,
  readStoredPaintColor,
  toggleBrushTool,
  toggleEraserTool,
  toggleLineTool,
  usePaintQueue,
  type QueuedPixel,
  type QueuedPixelInput,
} from "@/map/paint-queue";
import { useMapUi } from "@/components/map/map-ui-store";
import { useSiteConfig } from "@/lib/site-config";
import { useAuthStore } from "@/stores/auth";
import { encodeFlagsBitmap } from "@/game/flags";
import { TILE_SIZE, WORLD_PIXELS } from "@/game/coords";
import type { MeProfile } from "@/api/types";
import { applyPalette } from "@/game/palette";
import { deferred, makeUser, region, resetPaintStores } from "./helpers";
import { builtInColors, paletteWith } from "../helpers/palette";
import { installLocalStorage } from "../components/helpers/dom";

installLocalStorage();

const paint = vi.mocked(api.paint);
const getAntibotConfig = vi.mocked(api.getAntibotConfig);
const getPaintTicket = vi.mocked(api.getPaintTicket);
const ANTIBOT_OFF = { turnstileSiteKey: null, stepUp: false, paintTicket: false };

const px = (globalX: number, globalY: number, colorIndex = 7): QueuedPixelInput => ({
  globalX,
  globalY,
  colorIndex,
});

function signIn(overrides: Partial<MeProfile> = {}) {
  useAuthStore.setState({ user: makeUser(overrides), status: "authenticated" });
}

/** Sign in with a given whole-charge balance and a huge max (no cap from max). */
function withCharges(count: number, overrides: Partial<MeProfile> = {}, cooldownMs = 30_000) {
  signIn({ charges: { count, max: 1000, cooldownMs, boost: null }, ...overrides });
}

const coords = () => usePaintQueue.getState().queue.map((p) => [p.globalX, p.globalY]);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-04T12:00:00Z"));
  window.localStorage.clear();
  resetPaintStores();
  paint.mockReset();
  resetAntibotForTests();
  getAntibotConfig.mockReset().mockResolvedValue(ANTIBOT_OFF);
  getPaintTicket.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("usePaintQueue — initial state", () => {
  it("starts empty with Red (7) selected and every tool off", () => {
    const s = usePaintQueue.getState();
    expect(s.queue).toEqual([]);
    expect(s.queueCost).toBe(0);
    expect(s.selectedColor).toBe(7);
    expect(s.eraser).toBe(false);
    expect(s.lineTool).toBe(false);
    expect(s.lineDragging).toBe(false);
    expect(s.committing).toBe(false);
  });
});

describe("setSelectedColor", () => {
  it("selects a colour and turns the eraser off", () => {
    usePaintQueue.setState({ eraser: true, selectedColor: 0 });
    usePaintQueue.getState().setSelectedColor(12);
    expect(usePaintQueue.getState().selectedColor).toBe(12);
    expect(usePaintQueue.getState().eraser).toBe(false);
  });

  it("selecting the transparent index (0) turns the eraser on", () => {
    usePaintQueue.getState().setSelectedColor(0);
    expect(usePaintQueue.getState().selectedColor).toBe(0);
    expect(usePaintQueue.getState().eraser).toBe(true);
  });
});

describe("toggleEraser", () => {
  it("off → on: eraser true and selectedColor 0", () => {
    usePaintQueue.getState().toggleEraser();
    expect(usePaintQueue.getState()).toMatchObject({ eraser: true, selectedColor: 0 });
  });

  it("on → off restores Red (7) when the selected colour is the transparent index", () => {
    usePaintQueue.getState().toggleEraser();
    usePaintQueue.getState().toggleEraser();
    expect(usePaintQueue.getState()).toMatchObject({ eraser: false, selectedColor: 7 });
  });

  it("on → off keeps a non-transparent selected colour", () => {
    usePaintQueue.setState({ eraser: true, selectedColor: 12 });
    usePaintQueue.getState().toggleEraser();
    expect(usePaintQueue.getState()).toMatchObject({ eraser: false, selectedColor: 12 });
  });
});

/**
 * Replace window.localStorage with a storage that throws on every call, and
 * give back a function that restores it. A spy on the storage object or on
 * Storage.prototype is not reliable: which object answers depends on the
 * Node version (jsdom's Storage, or Node's own localStorage).
 */
function brokenStorage(): () => void {
  const original = Object.getOwnPropertyDescriptor(window, "localStorage");
  const fail = () => {
    throw new Error("storage denied");
  };
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: { getItem: fail, setItem: fail, removeItem: fail, clear: fail, key: fail, length: 0 },
  });
  return () => {
    if (original) Object.defineProperty(window, "localStorage", original);
    else delete (window as unknown as { localStorage?: Storage }).localStorage;
  };
}

describe("the chosen colour is kept between visits", () => {
  it("saves a picked colour and restores it in a fresh page", async () => {
    usePaintQueue.getState().setSelectedColor(19);
    expect(window.localStorage.getItem(PAINT_COLOR_STORAGE_KEY)).toBe("19");
    expect(readStoredPaintColor()).toBe(19);
    vi.resetModules();
    const fresh = await import("@/map/paint-queue");
    expect(fresh.usePaintQueue.getState()).toMatchObject({ selectedColor: 19, eraser: false });
  });

  it("does not save the eraser: the last real colour comes back", () => {
    usePaintQueue.getState().setSelectedColor(12);
    usePaintQueue.getState().setSelectedColor(0);
    expect(window.localStorage.getItem(PAINT_COLOR_STORAGE_KEY)).toBe("12");
    usePaintQueue.getState().toggleEraser();
    expect(usePaintQueue.getState()).toMatchObject({ eraser: false, selectedColor: 12 });
  });

  it.each(["0", "64", "-3", "7.5", "abc", "", "1e1", " 7"])("falls back to the default for the saved value %j", (raw) => {
    window.localStorage.setItem(PAINT_COLOR_STORAGE_KEY, raw);
    expect(readStoredPaintColor()).toBe(DEFAULT_PAINT_COLOR);
  });

  it("falls back to the default when storage cannot be read", () => {
    window.localStorage.setItem(PAINT_COLOR_STORAGE_KEY, "19");
    const restore = brokenStorage();
    try {
      expect(readStoredPaintColor()).toBe(DEFAULT_PAINT_COLOR);
    } finally {
      restore();
    }
  });

  it("still selects the colour when storage cannot be written", () => {
    const restore = brokenStorage();
    try {
      usePaintQueue.getState().setSelectedColor(13);
      expect(usePaintQueue.getState().selectedColor).toBe(13);
    } finally {
      restore();
    }
    // Nothing was saved: the old value is still there.
    expect(window.localStorage.getItem(PAINT_COLOR_STORAGE_KEY)).not.toBe("13");
  });

  it("swaps a restored paid colour the player has not unlocked for the default", () => {
    usePaintQueue.setState({ selectedColor: 33, brushColor: 33 });
    signIn({ extraColorsBitmap: 0 });
    expect(usePaintQueue.getState()).toMatchObject({ selectedColor: DEFAULT_PAINT_COLOR, brushColor: DEFAULT_PAINT_COLOR });
  });

  it("keeps a restored paid colour the player owns", () => {
    usePaintQueue.setState({ selectedColor: 33, brushColor: 33 });
    signIn({ extraColorsBitmap: 1 << (33 - 32) });
    expect(usePaintQueue.getState().selectedColor).toBe(33);
  });

  it("leaves the eraser on when only the remembered brush colour is locked", () => {
    usePaintQueue.setState({ selectedColor: 0, eraser: true, brushColor: 40 });
    signIn({ extraColorsBitmap: 0 });
    expect(usePaintQueue.getState()).toMatchObject({ selectedColor: 0, eraser: true, brushColor: DEFAULT_PAINT_COLOR });
  });

  it("does not persist the queued pixels", () => {
    withCharges(10);
    usePaintQueue.getState().enqueueMany([px(1, 1), px(2, 2)]);
    expect(window.localStorage.length).toBe(0);
  });
});

describe("the selected colour follows the owner's palette", () => {
  it("a selected custom colour falls back to the default colour when the palette retires it", () => {
    applyPalette(paletteWith([{ name: "Mint" }]));
    signIn();
    usePaintQueue.getState().setSelectedColor(64);
    expect(usePaintQueue.getState()).toMatchObject({ selectedColor: 64, brushColor: 64 });
    applyPalette(paletteWith([{ name: "Mint", enabled: false }]));
    expect(usePaintQueue.getState()).toMatchObject({ selectedColor: DEFAULT_PAINT_COLOR, brushColor: DEFAULT_PAINT_COLOR, eraser: false });
  });

  it("a selected free colour falls back when the owner makes it premium and the account does not own it", () => {
    signIn({ extraColorsBitmap: -1 });
    usePaintQueue.getState().setSelectedColor(5);
    applyPalette(builtInColors({ 5: { paid: true, price: 300 } }));
    expect(usePaintQueue.getState().selectedColor).toBe(DEFAULT_PAINT_COLOR);
  });

  it("a colour made premium stays selected when the account owns it", () => {
    applyPalette(paletteWith([{ name: "Mint" }]));
    signIn({ ownedColors: [64] });
    usePaintQueue.getState().setSelectedColor(64);
    applyPalette(paletteWith([{ name: "Mint", paid: true, price: 50 }]));
    expect(usePaintQueue.getState().selectedColor).toBe(64);
  });

  it("a palette change that leaves the selected colour paintable keeps it", () => {
    applyPalette(paletteWith([{ name: "Mint" }]));
    signIn();
    usePaintQueue.getState().setSelectedColor(64);
    applyPalette(paletteWith([{ name: "Sea" }, { name: "Rose" }], { 5: { paid: true, price: 300 } }));
    expect(usePaintQueue.getState().selectedColor).toBe(64);
  });

  it("with the eraser on, only the remembered brush colour gives way when it is retired", () => {
    applyPalette(paletteWith([{ name: "Mint" }]));
    signIn();
    usePaintQueue.getState().setSelectedColor(64);
    usePaintQueue.getState().setSelectedColor(0);
    applyPalette(paletteWith([{ name: "Mint", enabled: false }]));
    expect(usePaintQueue.getState()).toMatchObject({ selectedColor: 0, eraser: true, brushColor: DEFAULT_PAINT_COLOR });
  });

  it("a selected colour that leaves the palette (the built-in colours come back) falls back", () => {
    applyPalette(paletteWith([{ name: "Mint" }]));
    signIn();
    usePaintQueue.getState().setSelectedColor(64);
    applyPalette(builtInColors());
    expect(usePaintQueue.getState().selectedColor).toBe(DEFAULT_PAINT_COLOR);
  });

  it("a locked custom premium colour gives way at sign-in, and one in ownedColors stays", () => {
    applyPalette(paletteWith([{ name: "Rose", paid: true, price: 750 }]));
    usePaintQueue.setState({ selectedColor: 64, brushColor: 64 });
    signIn({ extraColorsBitmap: -1 });
    expect(usePaintQueue.getState().selectedColor).toBe(DEFAULT_PAINT_COLOR);
    usePaintQueue.setState({ selectedColor: 64, brushColor: 64 });
    signIn({ extraColorsBitmap: 0, ownedColors: [64] });
    expect(usePaintQueue.getState().selectedColor).toBe(64);
  });

  it("picking a custom colour saves it, and it is read back while the palette has it", () => {
    applyPalette(paletteWith([{ name: "Mint" }]));
    usePaintQueue.getState().setSelectedColor(64);
    expect(window.localStorage.getItem(PAINT_COLOR_STORAGE_KEY)).toBe("64");
    expect(readStoredPaintColor()).toBe(64);
    applyPalette(builtInColors());
    expect(readStoredPaintColor()).toBe(DEFAULT_PAINT_COLOR);
  });

  // Source bug (src/map/paint-queue.ts:158): the saved value must match
  // /^\d{1,2}$/, so a custom colour with a three-digit id (100..255) is
  // saved but never restored: the next visit starts on Red.
  it("reads back a saved custom colour with a three-digit id", () => {
    applyPalette(paletteWith(Array.from({ length: 40 }, () => ({}))));
    usePaintQueue.getState().setSelectedColor(100);
    expect(window.localStorage.getItem(PAINT_COLOR_STORAGE_KEY)).toBe("100");
    expect(readStoredPaintColor()).toBe(100);
  });
});

describe("eraseMany (the eraser on queued pixels)", () => {
  const erase = (list: Array<[number, number]>, erased?: Set<number>) =>
    usePaintQueue.getState().eraseMany(list.map(([globalX, globalY]) => ({ globalX, globalY })), erased);

  it("takes a queued coloured pixel out of the queue and gives its charge back", () => {
    withCharges(10);
    usePaintQueue.getState().enqueueMany([px(1, 1), px(2, 1), px(3, 1)]);
    expect(erase([[2, 1]])).toEqual({ added: 0, rejected: 0 });
    expect(coords()).toEqual([[1, 1], [3, 1]]);
    expect(usePaintQueue.getState().queueCost).toBe(2);
  });

  it("queues a transparent pixel where nothing is queued, as before", () => {
    withCharges(10);
    expect(erase([[5, 5]])).toEqual({ added: 1, rejected: 0 });
    expect(usePaintQueue.getState().queue).toEqual([{ globalX: 5, globalY: 5, colorIndex: 0, cost: 1 }]);
  });

  it("handles both kinds in one segment", () => {
    withCharges(10);
    usePaintQueue.getState().enqueueMany([px(1, 1)]);
    erase([[1, 1], [2, 1]]);
    expect(usePaintQueue.getState().queue).toEqual([{ globalX: 2, globalY: 1, colorIndex: 0, cost: 1 }]);
  });

  it("a new stroke takes a queued transparent pixel out of the queue and gives its charge back", () => {
    withCharges(10);
    erase([[5, 5], [6, 5]]);
    expect(erase([[5, 5]])).toEqual({ added: 0, rejected: 0 });
    expect(usePaintQueue.getState().queue).toEqual([{ globalX: 6, globalY: 5, colorIndex: 0, cost: 1 }]);
    expect(usePaintQueue.getState().queueCost).toBe(1);
  });

  it("a stroke leaves the transparent pixels it queued itself (the same array: nobody is notified)", () => {
    withCharges(10);
    const erased = new Set<number>();
    erase([[5, 5]], erased);
    const before = usePaintQueue.getState().queue;
    erase([[5, 5]], erased);
    expect(usePaintQueue.getState().queue).toBe(before);
  });

  it("a stroke does not queue a transparent pixel again where it just took one out", () => {
    withCharges(10);
    erase([[5, 5]]);
    const erased = new Set<number>();
    erase([[5, 5]], erased);
    erase([[5, 5]], erased);
    expect(usePaintQueue.getState().queue).toEqual([]);
  });

  it("a transparent pixel the charge cap refused is tried again later in the stroke", () => {
    withCharges(1);
    usePaintQueue.getState().enqueueMany([px(1, 1)]);
    const erased = new Set<number>();
    expect(erase([[9, 9]], erased)).toEqual({ added: 0, rejected: 1 });
    erase([[1, 1]], erased);
    expect(erase([[9, 9]], erased)).toEqual({ added: 1, rejected: 0 });
  });

  it("one undo brings back the transparent pixels an eraser stroke took out", () => {
    withCharges(10);
    erase([[5, 5], [6, 5]]);
    const q = usePaintQueue.getState();
    q.beginStroke();
    erase([[5, 5], [6, 5]], new Set<number>());
    usePaintQueue.getState().endStroke();
    expect(usePaintQueue.getState().queue).toEqual([]);
    expect(usePaintQueue.getState().undo()).toBe(true);
    expect(coords()).toEqual([[5, 5], [6, 5]]);
  });

  it("a stroke does not queue a transparent pixel where it just took one out", () => {
    withCharges(10);
    usePaintQueue.getState().enqueueMany([px(1, 1)]);
    const erased = new Set<number>();
    erase([[1, 1]], erased);
    erase([[1, 1], [2, 1]], erased);
    expect(usePaintQueue.getState().queue).toEqual([{ globalX: 2, globalY: 1, colorIndex: 0, cost: 1 }]);
    // The next stroke (a new memory) does erase the painted pixel there.
    erase([[1, 1]]);
    expect(coords()).toEqual([[2, 1], [1, 1]]);
  });

  it("the freed charge can be used again at the cap", () => {
    withCharges(2);
    usePaintQueue.getState().enqueueMany([px(1, 1), px(2, 1)]);
    expect(usePaintQueue.getState().enqueue(px(3, 1))).toEqual({ added: 0, rejected: 1 });
    erase([[1, 1]]);
    expect(usePaintQueue.getState().enqueue(px(3, 1))).toEqual({ added: 1, rejected: 0 });
  });

  it("respects the charge cap for new transparent pixels", () => {
    withCharges(1);
    expect(erase([[1, 1], [2, 1]])).toEqual({ added: 1, rejected: 1 });
  });
});

describe("undo", () => {
  const stroke = (pixels: QueuedPixelInput[][]) => {
    const q = usePaintQueue.getState();
    q.beginStroke();
    for (const segment of pixels) usePaintQueue.getState().enqueueMany(segment);
    usePaintQueue.getState().endStroke();
  };
  const depth = () => usePaintQueue.getState().undoStack.length;

  it("has nothing to take back at the start", () => {
    expect(usePaintQueue.getState().undo()).toBe(false);
    expect(depth()).toBe(0);
  });

  it("takes back a whole stroke (many segments) in one step, cost included", () => {
    withCharges(10);
    stroke([[px(1, 1)]]);
    stroke([[px(2, 1), px(3, 1)], [px(4, 1)]]);
    expect(depth()).toBe(2);
    expect(usePaintQueue.getState().undo()).toBe(true);
    expect(coords()).toEqual([[1, 1]]);
    expect(usePaintQueue.getState().queueCost).toBe(1);
    expect(usePaintQueue.getState().undo()).toBe(true);
    expect(coords()).toEqual([]);
    expect(usePaintQueue.getState().queueCost).toBe(0);
    expect(usePaintQueue.getState().undo()).toBe(false);
  });

  it("gives a recoloured pixel its earlier colour back", () => {
    withCharges(10);
    stroke([[px(1, 1, 7)]]);
    stroke([[px(1, 1, 19)]]);
    usePaintQueue.getState().undo();
    expect(usePaintQueue.getState().queue).toEqual([{ globalX: 1, globalY: 1, colorIndex: 7, cost: 1 }]);
  });

  it("a stroke that changed nothing is no step", () => {
    withCharges(10);
    stroke([[px(1, 1)]]);
    stroke([[px(1, 1)]]);
    stroke([]);
    expect(depth()).toBe(1);
  });

  it("puts back pixels a removal stroke or the eraser took out", () => {
    withCharges(10);
    stroke([[px(1, 1), px(2, 1)]]);
    usePaintQueue.getState().beginStroke();
    usePaintQueue.getState().eraseMany([{ globalX: 1, globalY: 1 }]);
    usePaintQueue.getState().endStroke();
    usePaintQueue.getState().beginStroke();
    usePaintQueue.getState().removeMany([{ globalX: 2, globalY: 1 }]);
    usePaintQueue.getState().endStroke();
    expect(coords()).toEqual([]);
    usePaintQueue.getState().undo();
    expect(coords()).toEqual([[2, 1]]);
    usePaintQueue.getState().undo();
    expect(coords()).toEqual([[1, 1], [2, 1]]);
  });

  it("a change outside a stroke is its own step, and Cancel can be taken back", () => {
    withCharges(10);
    usePaintQueue.getState().enqueueMany([px(1, 1), px(2, 1)]);
    usePaintQueue.getState().clear();
    expect(depth()).toBe(2);
    usePaintQueue.getState().undo();
    expect(coords()).toEqual([[1, 1], [2, 1]]);
  });

  it("clearing an empty queue is no step", () => {
    usePaintQueue.getState().clear();
    expect(depth()).toBe(0);
  });

  it("does nothing while a stroke is in flight", () => {
    withCharges(10);
    stroke([[px(1, 1)]]);
    usePaintQueue.getState().beginStroke();
    usePaintQueue.getState().enqueueMany([px(2, 1)]);
    expect(usePaintQueue.getState().undo()).toBe(false);
    usePaintQueue.getState().endStroke();
    expect(usePaintQueue.getState().undo()).toBe(true);
    expect(coords()).toEqual([[1, 1]]);
  });

  it("keeps at most UNDO_LIMIT steps", () => {
    withCharges(1000);
    for (let i = 0; i < UNDO_LIMIT + 5; i++) stroke([[px(i, 0)]]);
    expect(depth()).toBe(UNDO_LIMIT);
    for (let i = 0; i < UNDO_LIMIT; i++) usePaintQueue.getState().undo();
    expect(coords()).toHaveLength(5);
    expect(usePaintQueue.getState().undo()).toBe(false);
  });

  it("a commit that sent pixels empties the history: painted pixels never come back", async () => {
    withCharges(10);
    paint.mockResolvedValue({ painted: 1 });
    stroke([[px(1, 1)]]);
    stroke([[px(2, 1)]]);
    await usePaintQueue.getState().commit();
    expect(depth()).toBe(0);
    expect(usePaintQueue.getState().undo()).toBe(false);
    expect(coords()).toEqual([]);
  });

  it("a commit that sent nothing keeps the history", async () => {
    withCharges(10);
    paint.mockRejectedValue(new ApiError(500, "boom"));
    stroke([[px(1, 1)]]);
    stroke([[px(2, 1)]]);
    await expect(usePaintQueue.getState().commit()).rejects.toBeInstanceOf(ApiError);
    expect(depth()).toBe(2);
    usePaintQueue.getState().undo();
    expect(coords()).toEqual([[1, 1]]);
  });

  it("does nothing while a commit is in flight", async () => {
    withCharges(10);
    const pending = deferred<{ painted: number }>();
    paint.mockReturnValue(pending.promise);
    stroke([[px(1, 1)]]);
    const commit = usePaintQueue.getState().commit();
    expect(usePaintQueue.getState().undo()).toBe(false);
    pending.resolve({ painted: 1 });
    await commit;
  });

  it("a stroke in flight during a commit starts over from what is left", async () => {
    withCharges(10);
    const pending = deferred<{ painted: number }>();
    paint.mockReturnValue(pending.promise);
    stroke([[px(1, 1)]]);
    const commit = usePaintQueue.getState().commit();
    usePaintQueue.getState().beginStroke();
    usePaintQueue.getState().enqueueMany([px(2, 1)]);
    pending.resolve({ painted: 1 });
    await commit;
    usePaintQueue.getState().enqueueMany([px(3, 1)]);
    usePaintQueue.getState().endStroke();
    expect(coords()).toEqual([[2, 1], [3, 1]]);
    expect(depth()).toBe(1);
    usePaintQueue.getState().undo();
    expect(coords()).toEqual([[2, 1]]);
  });
});

describe("setLineTool / setLineDragging", () => {
  it("setLineDragging sets the flag", () => {
    usePaintQueue.getState().setLineDragging(true);
    expect(usePaintQueue.getState().lineDragging).toBe(true);
    usePaintQueue.getState().setLineDragging(false);
    expect(usePaintQueue.getState().lineDragging).toBe(false);
  });

  it("setLineTool(true) turns the tool on and leaves lineDragging untouched", () => {
    usePaintQueue.getState().setLineDragging(true);
    usePaintQueue.getState().setLineTool(true);
    expect(usePaintQueue.getState()).toMatchObject({ lineTool: true, lineDragging: true });
  });

  it("setLineTool(false) turns the tool off AND clears lineDragging", () => {
    usePaintQueue.setState({ lineTool: true, lineDragging: true });
    usePaintQueue.getState().setLineTool(false);
    expect(usePaintQueue.getState()).toMatchObject({ lineTool: false, lineDragging: false });
  });
});

describe("enqueue / enqueueMany — bookkeeping", () => {
  it("adds one pixel at cost 1 when signed out (no flag bonus)", () => {
    const result = usePaintQueue.getState().enqueue(px(10, 20, 3));
    expect(result).toEqual({ added: 1, rejected: 0 });
    expect(usePaintQueue.getState().queue).toEqual([{ globalX: 10, globalY: 20, colorIndex: 3, cost: 1 }]);
    expect(usePaintQueue.getState().queueCost).toBe(1);
  });

  it("enqueueMany([]) returns zeros and does not touch the store", () => {
    const before = usePaintQueue.getState();
    expect(usePaintQueue.getState().enqueueMany([])).toEqual({ added: 0, rejected: 0 });
    expect(usePaintQueue.getState()).toBe(before);
  });

  it("batches several pixels in one update, preserving order", () => {
    const listener = vi.fn();
    const unsubscribe = usePaintQueue.subscribe(listener);
    const result = usePaintQueue.getState().enqueueMany([px(1, 1), px(2, 2), px(3, 3)]);
    unsubscribe();
    expect(result).toEqual({ added: 3, rejected: 0 });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(coords()).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
    ]);
    expect(usePaintQueue.getState().queueCost).toBe(3);
  });

  it("recolours an already-queued coordinate in place (last write wins, not counted as added)", () => {
    usePaintQueue.getState().enqueueMany([px(1, 1, 7), px(2, 2, 7)]);
    const result = usePaintQueue.getState().enqueue(px(1, 1, 19));
    expect(result).toEqual({ added: 0, rejected: 0 });
    expect(usePaintQueue.getState().queue).toEqual([
      { globalX: 1, globalY: 1, colorIndex: 19, cost: 1 },
      { globalX: 2, globalY: 2, colorIndex: 7, cost: 1 },
    ]);
    expect(usePaintQueue.getState().queueCost).toBe(2);
  });

  it("dedupes duplicates inside one batch (the later colour wins, one add)", () => {
    const result = usePaintQueue.getState().enqueueMany([px(5, 5, 1), px(5, 5, 2)]);
    expect(result).toEqual({ added: 1, rejected: 0 });
    expect(usePaintQueue.getState().queue).toEqual([{ globalX: 5, globalY: 5, colorIndex: 2, cost: 1 }]);
  });
});

/* ------------------------------------------------------------------ */
/* Audit P-52d/f: the indexed enqueue and the one-update line step give  */
/* exactly the queue of the pre-Batch-8 whole-queue rebuild.             */
/* ------------------------------------------------------------------ */

type Coord = { globalX: number; globalY: number };
const keyOf = (p: Coord) => p.globalX * WORLD_PIXELS + p.globalY;

/** The pre-P-52 enqueueMany body (whole-queue Map rebuild), as the reference. */
function referenceEnqueue(queue: QueuedPixel[], pixels: QueuedPixelInput[], cap: number, unitCost: number) {
  const byCoord = new Map<number, QueuedPixel>();
  let cost = 0;
  for (const p of queue) {
    byCoord.set(keyOf(p), p);
    cost += p.cost;
  }
  let added = 0;
  let rejected = 0;
  for (const p of pixels) {
    const existing = byCoord.get(keyOf(p));
    if (existing) {
      if (existing.colorIndex !== p.colorIndex) byCoord.set(keyOf(p), { ...p, cost: existing.cost });
    } else if (cost + unitCost <= cap + 1e-9) {
      byCoord.set(keyOf(p), { ...p, cost: unitCost });
      cost += unitCost;
      added++;
    } else {
      rejected++;
    }
  }
  return { queue: [...byCoord.values()], queueCost: cost, added, rejected };
}

/** The pre-P-52 removeMany body, as the reference. */
function referenceRemove(queue: QueuedPixel[], coords: Coord[]) {
  const gone = new Set(coords.map(keyOf));
  let cost = 0;
  const kept = queue.filter((p) => {
    const keep = !gone.has(keyOf(p));
    if (keep) cost += p.cost;
    return keep;
  });
  return { queue: kept, queueCost: cost };
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("P-52d/f: indexed enqueue, remove and line step match the whole-queue rebuild", () => {
  it("600 random operations on a small grid give the same queue, cost and counts", () => {
    withCharges(40);
    const random = mulberry32(8);
    const pick = (n: number) => Math.floor(random() * n);
    const pixel = () => px(pick(12), pick(12), pick(5));
    let model = { queue: [] as QueuedPixel[], queueCost: 0 };
    for (let step = 0; step < 600; step++) {
      const cap = getAvailableCharges() ?? Infinity;
      const unitCost = currentPixelCost();
      const store = usePaintQueue.getState();
      const op = pick(3);
      if (op === 0) {
        const batch = Array.from({ length: 1 + pick(6) }, pixel);
        const expected = referenceEnqueue(model.queue, batch, cap, unitCost);
        expect(store.enqueueMany(batch)).toEqual({ added: expected.added, rejected: expected.rejected });
        model = expected;
      } else if (op === 1) {
        const coords = Array.from({ length: 1 + pick(4) }, pixel);
        store.removeMany(coords);
        model = referenceRemove(model.queue, coords);
      } else {
        // Line step: remove, restore the still-queued "before the drag" pixels, add.
        const remove = Array.from({ length: pick(4) }, pixel);
        const restore = Array.from({ length: pick(3) }, pixel);
        const add = Array.from({ length: 1 + pick(5) }, pixel);
        const trimmed = referenceRemove(model.queue, remove);
        const queued = new Set(trimmed.queue.map(keyOf));
        const expected = referenceEnqueue(trimmed.queue, [...restore.filter((p) => queued.has(keyOf(p))), ...add], cap, unitCost);
        expect(store.replaceLinePreview({ remove, restore, add })).toEqual({
          added: expected.added,
          rejected: expected.rejected,
        });
        model = expected;
      }
      const state = usePaintQueue.getState();
      expect(state.queue, `step ${step}`).toEqual(model.queue);
      expect(state.queueCost, `step ${step}`).toBe(model.queueCost);
    }
  });

  it("an enqueue that changes nothing keeps the state object and notifies nobody", () => {
    withCharges(2);
    usePaintQueue.getState().enqueueMany([px(1, 1, 7), px(2, 2, 7)]);
    const before = usePaintQueue.getState();
    const listener = vi.fn();
    const unsubscribe = usePaintQueue.subscribe(listener);
    // Same colours, then a new pixel over the cap: no change at all.
    expect(usePaintQueue.getState().enqueueMany([px(1, 1, 7), px(2, 2, 7)])).toEqual({ added: 0, rejected: 0 });
    expect(usePaintQueue.getState().enqueue(px(3, 3))).toEqual({ added: 0, rejected: 1 });
    unsubscribe();
    expect(usePaintQueue.getState()).toBe(before);
    expect(listener).not.toHaveBeenCalled();
  });

  it("a line step is ONE store update (it used to be removeMany + enqueueMany)", () => {
    usePaintQueue.getState().enqueueMany([px(1, 1, 3), px(5, 5, 7), px(6, 6, 7)]);
    const listener = vi.fn();
    const unsubscribe = usePaintQueue.subscribe(listener);
    const result = usePaintQueue.getState().replaceLinePreview({
      remove: [{ globalX: 6, globalY: 6 }],
      restore: [px(5, 5, 2)],
      add: [px(7, 7, 7), px(8, 8, 7)],
    });
    unsubscribe();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ added: 2, rejected: 0 });
    expect(usePaintQueue.getState().queue.map((p) => [p.globalX, p.colorIndex])).toEqual([
      [1, 3],
      [5, 2],
      [7, 7],
      [8, 7],
    ]);
  });

  it("a line step does not restore a pixel that left the queue meanwhile", () => {
    usePaintQueue.getState().enqueueMany([px(1, 1, 3)]);
    usePaintQueue.getState().replaceLinePreview({ remove: [], restore: [px(9, 9, 2)], add: [px(2, 2)] });
    expect(coords()).toEqual([
      [1, 1],
      [2, 2],
    ]);
  });
});

describe("enqueueMany — charge cap", () => {
  it("has no cap while signed out (available charges unknown)", () => {
    const pixels = Array.from({ length: 50 }, (_, i) => px(i, 0));
    expect(usePaintQueue.getState().enqueueMany(pixels)).toEqual({ added: 50, rejected: 0 });
  });

  it("refuses net-new pixels once the queue cost reaches the available charges", () => {
    withCharges(3);
    const result = usePaintQueue.getState().enqueueMany([px(1, 0), px(2, 0), px(3, 0), px(4, 0), px(5, 0)]);
    expect(result).toEqual({ added: 3, rejected: 2 });
    expect(coords()).toEqual([
      [1, 0],
      [2, 0],
      [3, 0],
    ]);
    expect(usePaintQueue.getState().queueCost).toBe(3);
  });

  it("uses the WHOLE charge count (fractional charges do not count)", () => {
    withCharges(2.7);
    expect(usePaintQueue.getState().enqueueMany([px(1, 0), px(2, 0), px(3, 0)])).toEqual({ added: 2, rejected: 1 });
  });

  it("rejects everything at zero charges", () => {
    withCharges(0);
    expect(usePaintQueue.getState().enqueueMany([px(1, 0), px(2, 0)])).toEqual({ added: 0, rejected: 2 });
    expect(usePaintQueue.getState().queue).toEqual([]);
  });

  it("always allows recolouring an already-queued pixel when the cap is reached", () => {
    withCharges(1);
    usePaintQueue.getState().enqueue(px(1, 0, 7));
    expect(usePaintQueue.getState().enqueue(px(1, 0, 19))).toEqual({ added: 0, rejected: 0 });
    expect(usePaintQueue.getState().queue[0].colorIndex).toBe(19);
  });

  it("frees room again after a removal", () => {
    withCharges(1);
    usePaintQueue.getState().enqueue(px(1, 0));
    expect(usePaintQueue.getState().enqueue(px(2, 0)).rejected).toBe(1);
    usePaintQueue.getState().removeAt(1, 0);
    expect(usePaintQueue.getState().enqueue(px(2, 0))).toEqual({ added: 1, rejected: 0 });
  });

  it("follows the shared recharge clock (charges recharge while the page is open)", () => {
    withCharges(0, {}, 10_000);
    expect(usePaintQueue.getState().enqueue(px(1, 0)).rejected).toBe(1);
    vi.advanceTimersByTime(25_000); // 2.5 charges recharged
    expect(usePaintQueue.getState().enqueueMany([px(1, 0), px(2, 0), px(3, 0)])).toEqual({ added: 2, rejected: 1 });
  });

  it("charges 0.9 per pixel when the player owns the centre region's flag", () => {
    withCharges(1, { flagsBitmap: encodeFlagsBitmap([5]) });
    useMapUi.setState({ centerRegion: region(5) });
    expect(usePaintQueue.getState().enqueueMany([px(1, 0), px(2, 0)])).toEqual({ added: 1, rejected: 1 });
    expect(usePaintQueue.getState().queue[0].cost).toBe(0.9);
    expect(usePaintQueue.getState().queueCost).toBe(0.9);
  });

  it("fits two 0.9 pixels into 2 charges", () => {
    withCharges(2, { flagsBitmap: encodeFlagsBitmap([5]) });
    useMapUi.setState({ centerRegion: region(5) });
    expect(usePaintQueue.getState().enqueueMany([px(1, 0), px(2, 0), px(3, 0)])).toEqual({ added: 2, rejected: 1 });
  });

  it("tolerates floating-point drift at the cap (ten 0.9 pixels fit into 9 charges)", () => {
    withCharges(9, { flagsBitmap: encodeFlagsBitmap([5]) });
    useMapUi.setState({ centerRegion: region(5) });
    const pixels = Array.from({ length: 11 }, (_, i) => px(i, 0));
    expect(usePaintQueue.getState().enqueueMany(pixels)).toEqual({ added: 10, rejected: 1 });
    expect(usePaintQueue.getState().queueCost).toBeCloseTo(9, 9);
  });

  it("locks each pixel's cost at first enqueue; later recolours keep it, new pixels get the current cost", () => {
    withCharges(10, { flagsBitmap: encodeFlagsBitmap([5]) });
    useMapUi.setState({ centerRegion: region(5) });
    usePaintQueue.getState().enqueue(px(1, 0));
    useMapUi.setState({ centerRegion: region(6) }); // flag not owned → 1 per pixel now
    usePaintQueue.getState().enqueue(px(1, 0, 19));
    usePaintQueue.getState().enqueue(px(2, 0));
    expect(usePaintQueue.getState().queue.map((p) => p.cost)).toEqual([0.9, 1]);
    expect(usePaintQueue.getState().queueCost).toBeCloseTo(1.9, 9);
  });

  it("exempts admins running a pure-eraser queue from the cap", () => {
    withCharges(0, { role: "admin" });
    const pixels = Array.from({ length: 5 }, (_, i) => px(i, 0, 0));
    expect(usePaintQueue.getState().enqueueMany(pixels)).toEqual({ added: 5, rejected: 0 });
  });

  it("does not exempt a non-admin eraser queue", () => {
    withCharges(0, { role: "moderator" });
    expect(usePaintQueue.getState().enqueue(px(1, 0, 0))).toEqual({ added: 0, rejected: 1 });
  });

  it("drops the admin exemption once a coloured pixel is already queued", () => {
    withCharges(1, { role: "admin" });
    usePaintQueue.getState().enqueue(px(1, 0, 7));
    expect(usePaintQueue.getState().enqueueMany([px(2, 0, 0), px(3, 0, 0)])).toEqual({ added: 0, rejected: 2 });
  });

  it("drops the admin exemption when the batch mixes eraser and colour", () => {
    withCharges(0, { role: "admin" });
    expect(usePaintQueue.getState().enqueueMany([px(1, 0, 0), px(2, 0, 7)])).toEqual({ added: 0, rejected: 2 });
  });
});

describe("removeAt / removeMany", () => {
  it("removeAt drops the pixel and recomputes the cost", () => {
    usePaintQueue.getState().enqueueMany([px(1, 1), px(2, 2)]);
    usePaintQueue.getState().removeAt(1, 1);
    expect(coords()).toEqual([[2, 2]]);
    expect(usePaintQueue.getState().queueCost).toBe(1);
  });

  it("removeMany removes a whole batch in one update", () => {
    usePaintQueue.getState().enqueueMany([px(1, 1), px(2, 2), px(3, 3)]);
    const listener = vi.fn();
    const unsubscribe = usePaintQueue.subscribe(listener);
    usePaintQueue.getState().removeMany([
      { globalX: 1, globalY: 1 },
      { globalX: 3, globalY: 3 },
    ]);
    unsubscribe();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(coords()).toEqual([[2, 2]]);
  });

  it("recomputes the cost from the locked per-pixel costs", () => {
    withCharges(10, { flagsBitmap: encodeFlagsBitmap([5]) });
    useMapUi.setState({ centerRegion: region(5) });
    usePaintQueue.getState().enqueue(px(1, 1));
    useMapUi.setState({ centerRegion: null });
    usePaintQueue.getState().enqueue(px(2, 2));
    usePaintQueue.getState().removeAt(2, 2);
    expect(usePaintQueue.getState().queueCost).toBe(0.9);
  });

  it("is a no-op (same state object, no notification) for unknown coordinates", () => {
    usePaintQueue.getState().enqueue(px(1, 1));
    const before = usePaintQueue.getState();
    const listener = vi.fn();
    const unsubscribe = usePaintQueue.subscribe(listener);
    usePaintQueue.getState().removeAt(9, 9);
    unsubscribe();
    expect(usePaintQueue.getState()).toBe(before);
    expect(listener).not.toHaveBeenCalled();
  });

  it("removeMany([]) is a no-op", () => {
    usePaintQueue.getState().enqueue(px(1, 1));
    const before = usePaintQueue.getState();
    usePaintQueue.getState().removeMany([]);
    expect(usePaintQueue.getState()).toBe(before);
  });
});

describe("clear", () => {
  it("empties the queue and cost but keeps tool state", () => {
    usePaintQueue.getState().enqueueMany([px(1, 1), px(2, 2)]);
    usePaintQueue.setState({ selectedColor: 19, lineTool: true });
    usePaintQueue.getState().clear();
    expect(usePaintQueue.getState()).toMatchObject({ queue: [], queueCost: 0, selectedColor: 19, lineTool: true });
  });
});

describe("commit", () => {
  it("resolves {painted: 0} without a request when the queue is empty", async () => {
    await expect(usePaintQueue.getState().commit()).resolves.toEqual({ painted: 0 });
    expect(paint).not.toHaveBeenCalled();
    expect(usePaintQueue.getState().committing).toBe(false);
  });

  it("resolves {painted: 0} without a request while another commit is in flight", async () => {
    usePaintQueue.getState().enqueue(px(1, 1));
    usePaintQueue.setState({ committing: true });
    await expect(usePaintQueue.getState().commit()).resolves.toEqual({ painted: 0 });
    expect(paint).not.toHaveBeenCalled();
  });

  it("groups pixels per tile and posts tile-local coords for the current season", async () => {
    paint.mockResolvedValue({ painted: 1 });
    usePaintQueue.getState().enqueueMany([
      px(0, 0, 1),
      px(999, 999, 2),
      px(TILE_SIZE, 0, 3),
      px(0, TILE_SIZE, 0),
      px(TILE_SIZE + 500, 2 * TILE_SIZE + 500, 5),
    ]);
    await usePaintQueue.getState().commit();
    const press = { commitId: expect.any(String) };
    expect(paint.mock.calls).toEqual([
      [SEASON, 0, 0, { colors: [1, 2], coords: [0, 0, 999, 999] }, press],
      [SEASON, 1, 0, { colors: [3], coords: [0, 0] }, press],
      [SEASON, 0, 1, { colors: [0], coords: [0, 0] }, press],
      [SEASON, 1, 2, { colors: [5], coords: [500, 500] }, press],
    ]);
    // Anti-bot: every tile of one press carries the same commit id.
    expect(new Set(paint.mock.calls.map((call) => call[4]?.commitId)).size).toBe(1);
  });

  it("sends tiles sequentially (the next request waits for the previous one)", async () => {
    usePaintQueue.getState().enqueueMany([px(0, 0), px(TILE_SIZE, 0)]);
    const first = deferred<{ painted: number }>();
    paint.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ painted: 1 });
    const pending = usePaintQueue.getState().commit();
    await vi.waitFor(() => expect(paint).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(paint).toHaveBeenCalledTimes(1);
    first.resolve({ painted: 1 });
    await pending;
    expect(paint).toHaveBeenCalledTimes(2);
  });

  it("on success: sums painted, clears the queue, emits 'committed' and re-syncs /me", async () => {
    const refresh = vi.fn().mockResolvedValue(null);
    useAuthStore.setState({ refresh });
    const events: string[] = [];
    const off = onPaintEvent((event) => events.push(event));
    paint.mockResolvedValueOnce({ painted: 2 }).mockResolvedValueOnce({ painted: 3 });
    usePaintQueue.getState().enqueueMany([px(0, 0), px(1, 0), px(TILE_SIZE, 0), px(TILE_SIZE + 1, 0), px(TILE_SIZE + 2, 0)]);

    const pending = usePaintQueue.getState().commit();
    expect(usePaintQueue.getState().committing).toBe(true);
    await expect(pending).resolves.toEqual({ painted: 5 });
    off();

    expect(usePaintQueue.getState()).toMatchObject({ queue: [], queueCost: 0, committing: false });
    expect(events).toEqual(["committed"]);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("on failure of the only tile: keeps the whole queue, emits 'rolledback', rethrows the same ApiError", async () => {
    const refresh = vi.fn().mockResolvedValue(null);
    useAuthStore.setState({ refresh });
    const events: string[] = [];
    const off = onPaintEvent((event) => events.push(event));
    const error = new ApiError(403, "no charges");
    paint.mockRejectedValueOnce(error);
    usePaintQueue.getState().enqueueMany([px(1, 1), px(2, 2)]);

    await expect(usePaintQueue.getState().commit()).rejects.toBe(error);
    off();

    expect(coords()).toEqual([
      [1, 1],
      [2, 2],
    ]);
    expect(usePaintQueue.getState()).toMatchObject({ queueCost: 2, committing: false });
    expect(events).toEqual(["rolledback"]);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("partial failure: drops committed tiles, keeps the rest, stops at the first error", async () => {
    paint
      .mockResolvedValueOnce({ painted: 1 })
      .mockRejectedValueOnce(new ApiError(429, "slow down"))
      .mockResolvedValueOnce({ painted: 1 });
    usePaintQueue.getState().enqueueMany([px(0, 0), px(TILE_SIZE, 0), px(2 * TILE_SIZE, 0)]);

    await expect(usePaintQueue.getState().commit()).rejects.toBeInstanceOf(ApiError);

    expect(paint).toHaveBeenCalledTimes(2);
    expect(coords()).toEqual([
      [TILE_SIZE, 0],
      [2 * TILE_SIZE, 0],
    ]);
    expect(usePaintQueue.getState().queueCost).toBe(2);
    expect(usePaintQueue.getState().committing).toBe(false);
  });

  it("re-syncs /me after a partial rollback so charges and the HUD follow the committed tiles (Batch 4, BUG-39)", async () => {
    const refresh = vi.fn().mockResolvedValue(null);
    useAuthStore.setState({ refresh });
    paint.mockResolvedValueOnce({ painted: 1 }).mockRejectedValueOnce(new ApiError(500, "boom"));
    usePaintQueue.getState().enqueueMany([px(0, 0), px(TILE_SIZE, 0)]);
    await expect(usePaintQueue.getState().commit()).rejects.toBeInstanceOf(ApiError);
    expect(refresh).toHaveBeenCalledTimes(1);
  });


  it("wraps a non-ApiError failure into ApiError(0, 'Paint failed')", async () => {
    paint.mockRejectedValueOnce(new TypeError("network down"));
    usePaintQueue.getState().enqueue(px(1, 1));
    const error = await usePaintQueue.getState().commit().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 0, message: "Paint failed" });
    expect(coords()).toEqual([[1, 1]]);
  });

  it("keeps pixels enqueued while a commit is in flight for the next commit (Batch 4, BUG-36)", async () => {
    withCharges(10);
    usePaintQueue.getState().enqueue(px(1, 1));
    const request = deferred<{ painted: number }>();
    paint.mockReturnValueOnce(request.promise);
  
    const pending = usePaintQueue.getState().commit();
    expect(usePaintQueue.getState().enqueue(px(2, 2)).added).toBe(1);
    expect(usePaintQueue.getState().queue).toHaveLength(2);
  
    request.resolve({ painted: 1 });
    await pending;
    // Only (1,1) was sent; (2,2) waits for the next commit.
    expect(coords()).toEqual([[2, 2]]);
    expect(usePaintQueue.getState().queueCost).toBe(1);
    expect(paint).toHaveBeenCalledTimes(1);
  });


  it("rollback keeps every in-flight enqueue, even in an already-committed tile (Batch 4, BUG-36)", async () => {
    withCharges(10);
    usePaintQueue.getState().enqueueMany([px(1, 1), px(TILE_SIZE + 1, 1)]);
    const first = deferred<{ painted: number }>();
    paint.mockReturnValueOnce(first.promise).mockRejectedValueOnce(new ApiError(500, "boom"));
  
    const pending = usePaintQueue.getState().commit();
    // Lands while tile (0,0) is in flight: one pixel in that tile, one in an unsent tile.
    usePaintQueue.getState().enqueueMany([px(2, 2), px(2 * TILE_SIZE + 2, 2)]);
    first.resolve({ painted: 1 });
    await expect(pending).rejects.toBeInstanceOf(ApiError);
  
    expect(coords()).toEqual([
      [TILE_SIZE + 1, 1],
      [2, 2],
      [2 * TILE_SIZE + 2, 2],
    ]);
    expect(usePaintQueue.getState().queueCost).toBe(3);
  });

});

describe("onPaintEvent", () => {
  it("returns an unsubscribe function that stops further events", async () => {
    paint.mockResolvedValue({ painted: 1 });
    const listener = vi.fn();
    const off = onPaintEvent(listener);
    usePaintQueue.getState().enqueue(px(1, 1));
    await usePaintQueue.getState().commit();
    expect(listener).toHaveBeenCalledWith("committed", { committedTiles: 1, tiles: [{ tileX: 0, tileY: 0 }] });
    expect(off()).toBe(true);
    usePaintQueue.getState().enqueue(px(1, 1));
    await usePaintQueue.getState().commit();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("delivers to every listener", async () => {
    paint.mockRejectedValue(new ApiError(500, "x"));
    const a = vi.fn();
    const b = vi.fn();
    const offA = onPaintEvent(a);
    const offB = onPaintEvent(b);
    usePaintQueue.getState().enqueue(px(1, 1));
    await usePaintQueue.getState().commit().catch(() => undefined);
    offA();
    offB();
    expect(a).toHaveBeenCalledWith("rolledback", { committedTiles: 0, tiles: [] });
    expect(b).toHaveBeenCalledWith("rolledback", { committedTiles: 0, tiles: [] });
  });

  it("B-55: a partial rollback reports the tiles that landed", async () => {
    paint.mockResolvedValueOnce({ painted: 1 }).mockRejectedValueOnce(new ApiError(500, "x"));
    useAuthStore.setState({ refresh: vi.fn().mockResolvedValue(null) });
    const listener = vi.fn();
    const off = onPaintEvent(listener);
    usePaintQueue.getState().enqueueMany([px(1, 1), px(TILE_SIZE + 1, 1)]);
    await usePaintQueue.getState().commit().catch(() => undefined);
    off();
    // Only the tile that landed: the map refreshes it alone (audit P-6).
    expect(listener).toHaveBeenCalledWith("rolledback", { committedTiles: 1, tiles: [{ tileX: 0, tileY: 0 }] });
  });

  it("P-6: a commit reports every tile it painted, in commit order", async () => {
    paint.mockResolvedValue({ painted: 1 });
    useAuthStore.setState({ refresh: vi.fn().mockResolvedValue(null) });
    const listener = vi.fn();
    const off = onPaintEvent(listener);
    usePaintQueue.getState().enqueueMany([px(1, 1), px(3 * TILE_SIZE + 1, 2 * TILE_SIZE + 5), px(2, 2)]);
    await usePaintQueue.getState().commit();
    off();
    expect(listener).toHaveBeenCalledWith("committed", {
      committedTiles: 2,
      tiles: [
        { tileX: 0, tileY: 0 },
        { tileX: 3, tileY: 2 },
      ],
    });
  });
});

describe("same-colour strokes during a commit (B-54)", () => {
  it("keeps the queued object when a pixel is enqueued again in the same colour", () => {
    usePaintQueue.getState().enqueue(px(1, 1, 7));
    const before = usePaintQueue.getState().queue[0];
    usePaintQueue.getState().enqueue(px(1, 1, 7));
    expect(usePaintQueue.getState().queue[0]).toBe(before);
    usePaintQueue.getState().enqueue(px(1, 1, 9));
    expect(usePaintQueue.getState().queue[0]).not.toBe(before);
    expect(usePaintQueue.getState().queue[0]).toMatchObject({ colorIndex: 9, cost: 1 });
  });

  it("a same-colour stroke over pixels in flight does not paint (or charge) them twice", async () => {
    withCharges(10);
    usePaintQueue.getState().enqueueMany([px(1, 1), px(2, 1)]);
    const request = deferred<{ painted: number }>();
    paint.mockReturnValueOnce(request.promise);
    const pending = usePaintQueue.getState().commit();
    usePaintQueue.getState().enqueueMany([px(1, 1), px(2, 1)]);
    request.resolve({ painted: 2 });
    await pending;
    expect(coords()).toEqual([]);
    expect(usePaintQueue.getState().queueCost).toBe(0);
    expect(paint).toHaveBeenCalledTimes(1);
  });

  it("a new colour over a pixel in flight stays queued for the next commit", async () => {
    withCharges(10);
    usePaintQueue.getState().enqueue(px(1, 1, 7));
    const request = deferred<{ painted: number }>();
    paint.mockReturnValueOnce(request.promise);
    const pending = usePaintQueue.getState().commit();
    usePaintQueue.getState().enqueue(px(1, 1, 9));
    request.resolve({ painted: 1 });
    await pending;
    expect(usePaintQueue.getState().queue).toEqual([{ globalX: 1, globalY: 1, colorIndex: 9, cost: 1 }]);
  });
});

describe("local charge spend after a commit (B-62)", () => {
  it("lowers the available charges at once, before /me returns", async () => {
    withCharges(10);
    const refresh = vi.fn(() => new Promise<null>(() => {}));
    useAuthStore.setState({ refresh });
    paint.mockResolvedValue({ painted: 3 });
    usePaintQueue.getState().enqueueMany([px(1, 1), px(2, 1), px(3, 1)]);
    await usePaintQueue.getState().commit();
    expect(refresh).toHaveBeenCalled();
    expect(getAvailableCharges()).toBe(7);
    // The cap follows: only 7 more fit.
    const many = Array.from({ length: 10 }, (_, i) => px(100 + i, 1));
    expect(usePaintQueue.getState().enqueueMany(many)).toEqual({ added: 7, rejected: 3 });
  });

  it("spends only the tiles that landed in a partial commit", async () => {
    withCharges(10);
    useAuthStore.setState({ refresh: vi.fn().mockResolvedValue(null) });
    paint.mockResolvedValueOnce({ painted: 2 }).mockRejectedValueOnce(new ApiError(500, "boom"));
    usePaintQueue.getState().enqueueMany([px(1, 1), px(2, 1), px(TILE_SIZE + 1, 1)]);
    await usePaintQueue.getState().commit().catch(() => undefined);
    expect(getAvailableCharges()).toBe(8);
  });

  it("spends the discounted cost of owned-flag pixels", async () => {
    withCharges(10, { flagsBitmap: encodeFlagsBitmap([3]) });
    useAuthStore.setState({ refresh: vi.fn().mockResolvedValue(null) });
    useMapUi.setState({ centerRegion: region(3) });
    paint.mockResolvedValue({ painted: 5 });
    usePaintQueue.getState().enqueueMany([px(1, 1), px(2, 1), px(3, 1), px(4, 1), px(5, 1)]);
    await usePaintQueue.getState().commit();
    // 10 − 5 × 0.9 = 5.5 → 5 whole charges.
    expect(getAvailableCharges()).toBe(5);
  });

  it("an admin's pure-eraser commit spends nothing (the server does not charge it)", async () => {
    withCharges(4, { role: "admin" });
    useAuthStore.setState({ refresh: vi.fn().mockResolvedValue(null) });
    paint.mockResolvedValue({ painted: 6 });
    usePaintQueue.getState().enqueueMany(Array.from({ length: 6 }, (_, i) => px(i, 1, 0)));
    await usePaintQueue.getState().commit();
    expect(getAvailableCharges()).toBe(4);
  });

  it("never goes below zero", async () => {
    withCharges(2);
    useAuthStore.setState({ refresh: vi.fn().mockResolvedValue(null) });
    paint.mockResolvedValue({ painted: 2 });
    usePaintQueue.getState().enqueueMany([px(1, 1), px(2, 1)]);
    // A stale cost bigger than the balance (e.g. /me changed meanwhile).
    usePaintQueue.setState((state) => ({ queue: state.queue.map((p) => ({ ...p, cost: 5 })) }));
    await usePaintQueue.getState().commit();
    expect(getAvailableCharges()).toBe(0);
  });
});

describe("toggleBrushTool", () => {
  it("enters paint mode from inspect mode without touching the eraser", () => {
    toggleBrushTool();
    expect(useMapUi.getState().paintMode).toBe(true);
    expect(usePaintQueue.getState()).toMatchObject({ eraser: false, lineTool: false });
  });

  it("exits paint mode when the brush is already the active tool", () => {
    toggleBrushTool();
    toggleBrushTool();
    expect(useMapUi.getState().paintMode).toBe(false);
  });

  it("switches from the eraser to the brush (paint mode stays on, Red restored)", () => {
    toggleEraserTool();
    toggleBrushTool();
    expect(useMapUi.getState().paintMode).toBe(true);
    expect(usePaintQueue.getState()).toMatchObject({ eraser: false, selectedColor: 7 });
  });

  it("switches from the line tool to the brush", () => {
    toggleLineTool();
    toggleBrushTool();
    expect(useMapUi.getState().paintMode).toBe(true);
    expect(usePaintQueue.getState().lineTool).toBe(false);
  });

  it("with the eraser on but paint mode off, turns the eraser off and paint mode on", () => {
    usePaintQueue.getState().toggleEraser();
    toggleBrushTool();
    expect(useMapUi.getState().paintMode).toBe(true);
    expect(usePaintQueue.getState().eraser).toBe(false);
  });

  it("entering paint mode disarms the colour picker (store rule)", () => {
    useMapUi.setState({ colorPickerActive: true });
    toggleBrushTool();
    expect(useMapUi.getState().colorPickerActive).toBe(false);
  });
});

describe("toggleEraserTool", () => {
  it("from inspect mode: eraser on, transparent selected, paint mode on", () => {
    toggleEraserTool();
    expect(useMapUi.getState().paintMode).toBe(true);
    expect(usePaintQueue.getState()).toMatchObject({ eraser: true, selectedColor: 0, lineTool: false });
  });

  it("when the eraser is the active tool: exits paint mode but LEAVES the eraser on", () => {
    toggleEraserTool();
    toggleEraserTool();
    expect(useMapUi.getState().paintMode).toBe(false);
    expect(usePaintQueue.getState()).toMatchObject({ eraser: true, selectedColor: 0 });
  });

  it("from the brush: switches to the eraser, paint mode stays on", () => {
    toggleBrushTool();
    toggleEraserTool();
    expect(useMapUi.getState().paintMode).toBe(true);
    expect(usePaintQueue.getState().eraser).toBe(true);
  });

  it("from the brush and back: the second toggle is the brush again with its colour", () => {
    usePaintQueue.getState().setSelectedColor(12);
    toggleBrushTool();
    toggleEraserTool();
    toggleEraserTool();
    expect(useMapUi.getState().paintMode).toBe(true);
    expect(usePaintQueue.getState()).toMatchObject({ eraser: false, lineTool: false, selectedColor: 12 });
  });

  it("from the line tool and back: the second toggle is the line tool again", () => {
    toggleLineTool();
    toggleEraserTool();
    toggleEraserTool();
    expect(useMapUi.getState().paintMode).toBe(true);
    expect(usePaintQueue.getState()).toMatchObject({ eraser: false, lineTool: true });
  });

  it("the memory is of the last entry only: brush, eraser, Escape, eraser, eraser ends in inspect mode", () => {
    toggleBrushTool();
    toggleEraserTool();
    useMapUi.getState().setPaintMode(false);
    toggleEraserTool();
    expect(useMapUi.getState().paintMode).toBe(true);
    toggleEraserTool();
    expect(useMapUi.getState().paintMode).toBe(false);
  });

  it("brush, eraser, brush, eraser, eraser: back to the brush", () => {
    toggleBrushTool();
    toggleEraserTool();
    toggleBrushTool();
    expect(usePaintQueue.getState().eraser).toBe(false);
    toggleEraserTool();
    toggleEraserTool();
    expect(useMapUi.getState().paintMode).toBe(true);
    expect(usePaintQueue.getState().eraser).toBe(false);
  });

  it("eraser picked as the transparent swatch while painting: the toggle goes back to the brush", () => {
    toggleBrushTool();
    usePaintQueue.getState().setSelectedColor(0);
    expect(usePaintQueue.getState().eraser).toBe(true);
    toggleEraserTool();
    expect(useMapUi.getState().paintMode).toBe(true);
    expect(usePaintQueue.getState()).toMatchObject({ eraser: false, selectedColor: 7 });
  });

  it("from the line tool: line off, eraser on", () => {
    toggleLineTool();
    toggleEraserTool();
    expect(usePaintQueue.getState()).toMatchObject({ eraser: true, lineTool: false });
    expect(useMapUi.getState().paintMode).toBe(true);
  });

  it("with the eraser already on but paint mode off: keeps the eraser and enters paint mode", () => {
    usePaintQueue.getState().toggleEraser();
    toggleEraserTool();
    expect(useMapUi.getState().paintMode).toBe(true);
    expect(usePaintQueue.getState()).toMatchObject({ eraser: true, selectedColor: 0 });
  });
});

describe("toggleLineTool", () => {
  it("from inspect mode: line tool on, paint mode on", () => {
    toggleLineTool();
    expect(useMapUi.getState().paintMode).toBe(true);
    expect(usePaintQueue.getState()).toMatchObject({ lineTool: true, eraser: false });
  });

  it("when active: exits paint mode and turns the line tool off", () => {
    toggleLineTool();
    usePaintQueue.getState().setLineDragging(true);
    toggleLineTool();
    expect(useMapUi.getState().paintMode).toBe(false);
    expect(usePaintQueue.getState()).toMatchObject({ lineTool: false, lineDragging: false });
  });

  it("from the eraser: eraser off (Red restored), line tool on", () => {
    toggleEraserTool();
    toggleLineTool();
    expect(usePaintQueue.getState()).toMatchObject({ lineTool: true, eraser: false, selectedColor: 7 });
    expect(useMapUi.getState().paintMode).toBe(true);
  });

  it("with the line tool on but paint mode off: keeps the line tool and enters paint mode", () => {
    usePaintQueue.getState().setLineTool(true);
    toggleLineTool();
    expect(useMapUi.getState().paintMode).toBe(true);
    expect(usePaintQueue.getState().lineTool).toBe(true);
  });
});

describe("currentPixelCost", () => {
  it("is 1 with no centre region", () => {
    signIn({ flagsBitmap: encodeFlagsBitmap([5]) });
    expect(currentPixelCost()).toBe(1);
  });

  it("is 1 with a region but no signed-in user", () => {
    useMapUi.setState({ centerRegion: region(5) });
    expect(currentPixelCost()).toBe(1);
  });

  it("is 1 when the player does not own the region's flag", () => {
    signIn({ flagsBitmap: encodeFlagsBitmap([6]) });
    useMapUi.setState({ centerRegion: region(5) });
    expect(currentPixelCost()).toBe(1);
  });

  it("is 0.9 when the player owns the region's flag", () => {
    signIn({ flagsBitmap: encodeFlagsBitmap([5, 9]) });
    useMapUi.setState({ centerRegion: region(5) });
    expect(currentPixelCost()).toBe(0.9);
  });

  it("is 1 for a region with flag id 0 (no flag)", () => {
    signIn({ flagsBitmap: encodeFlagsBitmap([5]) });
    useMapUi.setState({ centerRegion: region(0) });
    expect(currentPixelCost()).toBe(1);
  });
});

describe("commit — anti-bot paint ticket", () => {
  it("sends the server's ticket with every tile and a new commit id per press", async () => {
    withCharges(10);
    getAntibotConfig.mockResolvedValue({ ...ANTIBOT_OFF, paintTicket: true });
    getPaintTicket.mockResolvedValue({ ticket: "t1", expiresAt: Date.now() + 600_000 });
    paint.mockResolvedValue({ painted: 1 });
    usePaintQueue.getState().enqueueMany([px(0, 0), px(TILE_SIZE, 0)]);
    await usePaintQueue.getState().commit();
    expect(paint.mock.calls.map((call) => call[4]?.ticket)).toEqual(["t1", "t1"]);
    expect(getPaintTicket).toHaveBeenCalledTimes(1);
    const firstPress = paint.mock.calls[0][4]?.commitId;
    usePaintQueue.getState().enqueueMany([px(5, 5)]);
    await usePaintQueue.getState().commit();
    expect(paint.mock.calls[2][4]?.commitId).not.toBe(firstPress);
  });

  it("fetches a fresh ticket once and resends the tile when the server refuses the old one", async () => {
    withCharges(10);
    getAntibotConfig.mockResolvedValue({ ...ANTIBOT_OFF, paintTicket: true });
    getPaintTicket
      .mockResolvedValueOnce({ ticket: "old", expiresAt: Date.now() + 600_000 })
      .mockResolvedValueOnce({ ticket: "new", expiresAt: Date.now() + 600_000 });
    paint
      .mockRejectedValueOnce(new ApiError(428, "ticket", { error: "ticket", code: "ticket" }))
      .mockResolvedValueOnce({ painted: 1 });
    usePaintQueue.getState().enqueueMany([px(0, 0)]);
    await usePaintQueue.getState().commit();
    expect(paint.mock.calls.map((call) => call[4]?.ticket)).toEqual(["old", "new"]);
    expect(usePaintQueue.getState().queue).toEqual([]);
  });
});

describe("commit: a tile with more pixels than the server takes in one request", () => {
  it("sends the tile in several requests, none above the cap, and paints every pixel once", async () => {
    const total = MAX_PIXELS_PER_REQUEST * 2 + 336;
    signIn({ charges: { count: total, max: total, cooldownMs: 30_000, boost: null } });
    paint.mockImplementation((_season, _x, _y, body) => Promise.resolve({ painted: body.colors.length }));
    const pixels: QueuedPixelInput[] = [];
    for (let i = 0; i < total; i++) pixels.push(px(i % TILE_SIZE, Math.floor(i / TILE_SIZE)));
    usePaintQueue.getState().enqueueMany(pixels);
    expect(usePaintQueue.getState().queue).toHaveLength(total);

    const events: number[] = [];
    const off = onPaintEvent((type, detail) => { if (type === "committed") events.push(detail.tiles.length); });
    const result = await usePaintQueue.getState().commit();
    off();

    expect(result.painted).toBe(total);
    expect(paint.mock.calls.map((c) => c[3].colors.length)).toEqual([MAX_PIXELS_PER_REQUEST, MAX_PIXELS_PER_REQUEST, 336]);
    expect(paint.mock.calls.every((c) => c[1] === 0 && c[2] === 0)).toBe(true);
    const sent = new Set(paint.mock.calls.flatMap((c) => { const k: string[] = []; for (let i = 0; i < c[3].coords.length; i += 2) k.push(`${c[3].coords[i]},${c[3].coords[i + 1]}`); return k; }));
    expect(sent.size).toBe(total);
    expect(new Set(paint.mock.calls.map((c) => c[4]?.commitId)).size).toBe(1);
    expect(usePaintQueue.getState().queue).toEqual([]);
    expect(events).toEqual([1]);
  });

  it("a failure on a later request keeps only the pixels that were not sent", async () => {
    const total = MAX_PIXELS_PER_REQUEST + 5;
    signIn({ charges: { count: total, max: total, cooldownMs: 30_000, boost: null } });
    paint.mockResolvedValueOnce({ painted: MAX_PIXELS_PER_REQUEST }).mockRejectedValueOnce(new ApiError(400, "Bad Request"));
    const pixels: QueuedPixelInput[] = [];
    for (let i = 0; i < total; i++) pixels.push(px(i % TILE_SIZE, Math.floor(i / TILE_SIZE)));
    usePaintQueue.getState().enqueueMany(pixels);
    await expect(usePaintQueue.getState().commit()).rejects.toBeInstanceOf(ApiError);
    expect(usePaintQueue.getState().queue).toHaveLength(5);
  });
});

describe("the owner's paint area", () => {
  afterEach(() => useSiteConfig.setState({ config: { signupEmail: true, email: true, paintArea: null }, outside: 0 }));

  it("leaves pixels outside out of the queue and says so; an admin is not bound", () => {
    useSiteConfig.setState({ config: { signupEmail: true, email: true, paintArea: { x0: 1, y0: 1, x1: 1, y1: 1 } } });
    withCharges(50);
    const inside = px(TILE_SIZE, TILE_SIZE);
    const outside = px(TILE_SIZE - 1, TILE_SIZE);
    expect(usePaintQueue.getState().enqueueMany([inside, outside])).toEqual({ added: 1, rejected: 0 });
    expect(coords()).toEqual([[TILE_SIZE, TILE_SIZE]]);
    expect(useSiteConfig.getState().outside).toBe(1);
    withCharges(50, { role: "admin" });
    usePaintQueue.getState().enqueue(outside);
    expect(coords()).toHaveLength(2);
  });
});
