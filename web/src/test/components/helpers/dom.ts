/**
 * jsdom gap fillers shared by the component tests: pointer capture (Radix
 * Select/menus), scrollIntoView, clipboard, canvas 2d contexts, ImageData
 * and createImageBitmap. Each installer is idempotent.
 */
import { vi, type Mock } from "vitest";

/**
 * Node 25 exposes a non-functional `localStorage` global (no --localstorage-file)
 * that shadows jsdom's Storage in this environment. Replace it with a real
 * in-memory Storage so the theme engine / first-visit flags behave.
 */
export function installLocalStorage(): void {
  const current = (globalThis as { localStorage?: { getItem?: unknown } }).localStorage;
  if (current && typeof current.getItem === "function") return;
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index: number) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
  };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
}

/**
 * The object that owns the Storage methods of `window.localStorage`. A real
 * Storage (jsdom's, or Node's own from version 25) keeps them on its
 * prototype, and jsdom turns an assignment or a spy on the instance into a
 * stored item, so the method is not replaced. The stub of installLocalStorage
 * keeps them on the instance.
 */
export function storageMethods(): Storage {
  const storage = window.localStorage;
  const proto = Object.getPrototypeOf(storage) as Storage | null;
  return proto && typeof proto.getItem === "function" && proto !== Object.prototype ? proto : storage;
}

export function installPointerPolyfills(): void {
  const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.releasePointerCapture ??= () => {};
  proto.setPointerCapture ??= () => {};
  proto.scrollIntoView ??= () => {};
}

/** Replace navigator.clipboard with a controllable writeText mock. */
export function installClipboard(): Mock<(text: string) => Promise<void>> {
  const writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  return writeText;
}

export function removeClipboard(): void {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
}

export interface FakeContext2D {
  canvas: HTMLCanvasElement;
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  imageSmoothingEnabled: boolean;
  imageSmoothingQuality: string;
  fillRect: Mock;
  clearRect: Mock;
  strokeRect: Mock;
  drawImage: Mock;
  putImageData: Mock;
}

/**
 * Stub HTMLCanvasElement#getContext("2d") with a recording context. Returns
 * the list of contexts created (one per canvas) so tests can inspect calls
 * by canvas size. Both stubs are vi.spyOn spies, so the shared afterEach
 * (vi.restoreAllMocks in setup.ts) puts the jsdom methods back (audit T-25).
 */
export function installCanvasStub(): { contexts: FakeContext2D[]; blob: Blob | null } {
  const state = { contexts: [] as FakeContext2D[], blob: new Blob(["png"], { type: "image/png" }) as Blob | null };
  const byCanvas = new WeakMap<HTMLCanvasElement, FakeContext2D>();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function getContext(this: HTMLCanvasElement) {
    let ctx = byCanvas.get(this);
    if (!ctx) {
      ctx = {
        canvas: this,
        fillStyle: "",
        strokeStyle: "",
        lineWidth: 1,
        imageSmoothingEnabled: true,
        imageSmoothingQuality: "low",
        fillRect: vi.fn(),
        clearRect: vi.fn(),
        strokeRect: vi.fn(),
        drawImage: vi.fn(),
        putImageData: vi.fn(),
      };
      byCanvas.set(this, ctx);
      state.contexts.push(ctx);
    }
    return ctx as unknown as CanvasRenderingContext2D;
  } as unknown as typeof HTMLCanvasElement.prototype.getContext);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback: BlobCallback) => {
    callback(state.blob);
  });
  return state;
}

/** Minimal ImageData for environments without the canvas package. */
export function installImageData(): void {
  if (typeof globalThis.ImageData === "function") return;
  class FakeImageData {
    readonly width: number;
    readonly height: number;
    readonly data: Uint8ClampedArray;
    constructor(width: number, height: number) {
      this.width = width;
      this.height = height;
      this.data = new Uint8ClampedArray(width * height * 4);
    }
  }
  (globalThis as unknown as { ImageData: unknown }).ImageData = FakeImageData;
}

export interface FakeBitmap {
  width: number;
  height: number;
  close: Mock;
}

/** createImageBitmap stub resolving to a plain {width,height,close} object. */
export function installCreateImageBitmap(size: { width: number; height: number } = { width: 64, height: 32 }) {
  const bitmaps: FakeBitmap[] = [];
  const fn = vi.fn(() => {
    const bitmap: FakeBitmap = { ...size, close: vi.fn() };
    bitmaps.push(bitmap);
    return Promise.resolve(bitmap);
  });
  // stubGlobal: the shared afterEach (vi.unstubAllGlobals) removes it again (audit T-25).
  vi.stubGlobal("createImageBitmap", fn);
  return { fn, bitmaps };
}

/** Flush pending promise callbacks (React commits included). */
export async function flushPromises(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await new Promise<void>((resolve) => queueMicrotask(resolve));
  }
}
