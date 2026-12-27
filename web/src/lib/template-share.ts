/**
 * Makes a template share code from the tile grids of an event template, in
 * the format of the template tool (see template-preview.ts for the reader).
 * The share service asks for a short human check per code, shown in its own
 * frame; nothing here can skip it.
 */
import { TILE_COUNT, TILE_SIZE } from "@/game/coords";
import type { TemplateTile } from "@/game/event-template";
import { PALETTE, paletteDerived } from "@/game/palette";
import { SHARE_SERVICE_ORIGIN } from "@/lib/template-preview";

/** Largest image a share code is made for: 25 game tiles' worth of pixels. */
export const MAX_SHARE_PIXELS = 25_000_000;
const PREVIEW_EDGE = 512;
const PROOF_TIMEOUT_MS = 120_000;

export interface ShareBounds {
  /** World pixel of the top-left corner. */
  gx: number;
  gy: number;
  w: number;
  h: number;
}

const WORLD = TILE_COUNT * TILE_SIZE;

/** The smallest box around every target pixel of the tiles; null when there is none. */
export function templateBounds(tiles: TemplateTile[]): ShareBounds | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  // Tiles on both sides of the world's edge (2047 and 0): the low side counts
  // as the columns after 2047, so the box is narrow, not as wide as the world.
  const columns = tiles.map((tile) => tile.tileX);
  const across = columns.length > 0 && Math.max(...columns) - Math.min(...columns) > TILE_COUNT / 2;
  for (const tile of tiles) {
    const column = across && tile.tileX < TILE_COUNT / 2 ? tile.tileX + TILE_COUNT : tile.tileX;
    for (let y = 0; y < TILE_SIZE; y++) {
      const row = y * TILE_SIZE;
      for (let x = 0; x < TILE_SIZE; x++) {
        if (tile.grid[row + x] === 0) continue;
        const gx = column * TILE_SIZE + x;
        const gy = tile.tileY * TILE_SIZE + y;
        if (gx < minX) minX = gx;
        if (gx > maxX) maxX = gx;
        if (gy < minY) minY = gy;
        if (gy > maxY) maxY = gy;
      }
    }
  }
  if (minX === Infinity) return null;
  return { gx: minX, gy: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

const rgbOf = paletteDerived(() => new Map(PALETTE.map((color) => [color.index, color.rgba] as const)));

/** The template inside `bounds` as RGBA, transparent where there is no target. */
export function templateRgba(tiles: TemplateTile[], bounds: ShareBounds): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(bounds.w * bounds.h * 4);
  for (const tile of tiles) {
    for (let y = 0; y < TILE_SIZE; y++) {
      const py = tile.tileY * TILE_SIZE + y - bounds.gy;
      if (py < 0 || py >= bounds.h) continue;
      for (let x = 0; x < TILE_SIZE; x++) {
        const colorId = tile.grid[y * TILE_SIZE + x];
        if (colorId === 0) continue;
        // Round the world: a tile at its start may lie after the bounds' west side.
        const px = (((tile.tileX * TILE_SIZE + x - bounds.gx) % WORLD) + WORLD) % WORLD;
        const color = rgbOf().get(colorId);
        if (px < 0 || px >= bounds.w || !color) continue;
        const offset = (py * bounds.w + px) * 4;
        rgba[offset] = color[0];
        rgba[offset + 1] = color[1];
        rgba[offset + 2] = color[2];
        rgba[offset + 3] = 255;
      }
    }
  }
  return rgba;
}

export function toBase64Url(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 16384) text += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A share payload as the text the service stores ("OPTT1G." when gzip is there). */
export async function encodeSharePayload(payload: object): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  if (typeof CompressionStream !== "function") return `OPTT1J.${toBase64Url(bytes)}`;
  const source = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
  const stream = source.pipeThrough(new CompressionStream("gzip"));
  return `OPTT1G.${toBase64Url(new Uint8Array(await new Response(stream).arrayBuffer()))}`;
}

/** The hash the service uses to hand out one code per identical template. */
export async function shareIdentity(image: string, bounds: ShareBounds): Promise<string> {
  const identity = { d: image, w: bounds.w, h: bounds.h, o: 0.7, a: true, x: [], p: [bounds.gx, bounds.gy] };
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(identity)));
  return toBase64Url(new Uint8Array(hash));
}

function drawImages(rgba: Uint8ClampedArray, bounds: ShareBounds): { image: string; preview: string } {
  const canvas = document.createElement("canvas");
  canvas.width = bounds.w;
  canvas.height = bounds.h;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no canvas");
  context.putImageData(new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, bounds.w, bounds.h), 0, 0);
  const scale = Math.min(1, PREVIEW_EDGE / Math.max(bounds.w, bounds.h));
  const small = document.createElement("canvas");
  small.width = Math.max(1, Math.round(bounds.w * scale));
  small.height = Math.max(1, Math.round(bounds.h * scale));
  const smallContext = small.getContext("2d");
  if (!smallContext) throw new Error("no canvas");
  smallContext.imageSmoothingEnabled = false;
  smallContext.drawImage(canvas, 0, 0, small.width, small.height);
  return { image: canvas.toDataURL("image/png"), preview: small.toDataURL("image/png") };
}

/** The words around the check: what is being made, and the way out. */
export interface ShareCheckLabels {
  title: string;
  cancel: string;
}

/** The player closed the share check. */
export class ShareCheckCancelled extends Error {}

/** Shows the share service's check in a titled box and resolves with its proof. */
function requestShareProof(labels: ShareCheckLabels): Promise<string> {
  return new Promise((resolve, reject) => {
    const root = document.createElement("div");
    const box = document.createElement("div");
    const title = document.createElement("p");
    const frame = document.createElement("iframe");
    const cancel = document.createElement("button");
    const finish = (error: Error | null, proof?: string) => {
      clearTimeout(timeout);
      window.removeEventListener("message", receive);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("focusout", keepFocus, true);
      root.remove();
      if (error) reject(error);
      else resolve(proof!);
    };
    const receive = (event: MessageEvent) => {
      const data = event.data as { type?: unknown; token?: unknown } | null;
      if (event.origin !== SHARE_SERVICE_ORIGIN || !data || typeof data !== "object") return;
      if (data.type === "openplace-template-share-proof" && typeof data.token === "string") finish(null, data.token);
      if (data.type === "openplace-template-share-error") finish(new Error("share check failed"));
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // Only this check closes, not the dialog under it.
      event.stopPropagation();
      finish(new ShareCheckCancelled("share check cancelled"));
    };
    // The template dialog under this box is modal: it takes the pointer from
    // the rest of the page, closes on a press outside and pulls focus back.
    // None of that may reach the check.
    const keepFocus = (event: FocusEvent) => {
      if (event.relatedTarget instanceof Node && root.contains(event.relatedTarget)) event.stopImmediatePropagation();
    };
    for (const type of ["pointerdown", "mousedown", "touchstart", "focusin"]) {
      root.addEventListener(type, (event) => event.stopPropagation());
    }
    const timeout = setTimeout(() => finish(new Error("share check timed out")), PROOF_TIMEOUT_MS);
    root.className = "pointer-events-auto fixed inset-0 z-[2147483647] grid place-items-center bg-black/60 p-4";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-label", labels.title);
    box.className = "flex w-full max-w-[412px] flex-col gap-3 rounded-xl border border-border bg-background p-4 shadow-xl";
    title.className = "text-sm font-medium text-text";
    title.textContent = labels.title;
    frame.className = "h-[190px] w-full rounded-lg border border-border";
    frame.title = labels.title;
    cancel.type = "button";
    cancel.className = "h-11 self-end rounded-lg border border-border px-4 text-sm font-medium text-text hover:bg-surface-sunken";
    cancel.textContent = labels.cancel;
    cancel.addEventListener("click", () => finish(new ShareCheckCancelled("share check cancelled")));
    window.addEventListener("message", receive);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("focusout", keepFocus, true);
    frame.src = `${SHARE_SERVICE_ORIGIN}/v1/challenge`;
    box.append(title, frame, cancel);
    root.appendChild(box);
    document.body.appendChild(root);
    // The keyboard starts in this box, not in the dialog under it.
    cancel.focus();
  });
}

/** The share service said no; `message` is its own reason when it gave one. */
export class ShareServiceError extends Error {}

/** The service takes 10 new shares a minute per address; this is how long a refusal lasts. */
const BUSY_WAIT_MS = 61_000;
const BUSY_RETRIES = 3;

/**
 * Stores the template as a share and returns its 10-character code. Null
 * when the image is too large for one; throws when the check is cancelled or
 * the service fails. A check is good for one code, so every code asks for
 * its own; when the service is at its limit this waits (`onBusy`) and goes on.
 */
export async function createTemplateShareCode(name: string, tiles: TemplateTile[], labels: ShareCheckLabels, onBusy?: () => void): Promise<string | null> {
  const bounds = templateBounds(tiles);
  if (!bounds) throw new Error("empty template");
  if (bounds.w * bounds.h > MAX_SHARE_PIXELS) return null;
  const { image, preview } = drawImages(templateRgba(tiles, bounds), bounds);
  const payload = await encodeSharePayload({
    v: 3,
    n: name.slice(0, 80),
    d: image,
    r: preview,
    w: bounds.w,
    h: bounds.h,
    o: 0.7,
    a: true,
    x: [],
    p: [bounds.gx, bounds.gy],
  });
  const identity = await shareIdentity(image, bounds);
  return (await storeSharePayload(payload, identity, labels, onBusy)).code;
}

/**
 * Stores an encoded share payload and returns its code. `reused` is true when
 * the service answered with the code it already had for this identity.
 */
export async function storeSharePayload(
  payload: string,
  identity: string,
  labels: ShareCheckLabels,
  onBusy?: () => void,
): Promise<{ code: string; reused: boolean }> {
  // The proof goes in the body: a refusal for the rate limit comes before the
  // service reads it, so the same proof is still good after the wait.
  const proof = await requestShareProof(labels);
  const store = () =>
    fetch(`${SHARE_SERVICE_ORIGIN}/v1/share`, {
      method: "POST",
      credentials: "omit",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ payload, proof, identity }),
    });
  let response = await store();
  for (let attempt = 0; response.status === 429 && attempt < BUSY_RETRIES; attempt++) {
    onBusy?.();
    await new Promise((resolve) => setTimeout(resolve, BUSY_WAIT_MS));
    response = await store();
  }
  if (!response.ok) {
    const reason = (await response.json().catch(() => null)) as { error?: unknown } | null;
    throw new ShareServiceError(typeof reason?.error === "string" ? reason.error : `HTTP ${response.status}`);
  }
  const result = (await response.json()) as { code?: unknown; reused?: unknown };
  if (typeof result.code !== "string" || !/^[A-Za-z0-9]{10}$/.test(result.code)) throw new Error("bad share code");
  return { code: result.code, reused: result.reused === true };
}
