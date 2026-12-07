/**
 * Template share codes, in the format the share service and the community
 * template tool use: a 10-character code stands for an "OPTT1G./OPTT1J."
 * text, base64url JSON (G: gzipped) with the image, size, look and place.
 *
 * The service hands out one code per identical template. "Identical" is the
 * identity hash below: it must stay byte for byte what the template tool
 * computes, or the same template at the same place gets a second code.
 */
import { WORLD_PIXELS } from "@/game/coords";
import { globalPixelToLngLat } from "@/game/coords";
import { SHARE_SERVICE_ORIGIN } from "@/lib/template-preview";
import { encodeSharePayload, storeSharePayload, toBase64Url, type ShareCheckLabels } from "@/lib/template-share";
import { clamp, cleanName, isImageDataUrl, paletteIndices, type Template } from "./model";

const SHORT_CODE = /^[A-Za-z0-9]{10}$/;
const FULL_CODE = /^OPTT1([GJ])\.([A-Za-z0-9_-]+)$/;
/** A decoded share above this size is refused. */
const MAX_SHARE_JSON_BYTES = 64 * 1024 * 1024;
const SHARED_NAME_MAX = 120;

/** A share as it arrives: every field checked. */
export interface SharedTemplate {
  name: string;
  image: string;
  /** Small preview picture, when the share carries one. */
  preview: string | null;
  /** Placed size; null: the image's own size. */
  w: number | null;
  h: number | null;
  opacity: number;
  aspectLock: boolean;
  disabled: number[];
  /** World pixel of the top-left corner; null: the share has no place. */
  position: { gx: number; gy: number } | null;
}

export type ShareCodeFailure = "invalid" | "notFound" | "unreachable" | "unsupported" | "tooLarge";

export class ShareCodeError extends Error {
  readonly reason: ShareCodeFailure;
  constructor(reason: ShareCodeFailure) {
    super(reason);
    this.reason = reason;
  }
}

/** The share code in pasted text: a template link's `template=` value, else its letters and digits. */
export function shareCodeFromText(value: string): string {
  const linked = /[?&#]template=([A-Za-z0-9]{10})(?![A-Za-z0-9])/.exec(value);
  return linked ? linked[1]! : value.replace(/[^A-Za-z0-9]/g, "");
}

export const isShareCode = (value: string) => SHORT_CODE.test(value);

type Identity = { d: string; w: number; h: number; o: number; a: boolean; x: number[]; p: [number, number] };

/** The fields that make two shares the same template. Key order matters: it is hashed as JSON. */
function identityOf(t: Pick<Template, "image" | "w" | "h" | "opacity" | "aspectLock" | "disabled" | "gx" | "gy">): Identity {
  return { d: t.image, w: t.w, h: t.h, o: t.opacity, a: t.aspectLock, x: [...t.disabled].sort((a, b) => a - b), p: [t.gx, t.gy] };
}

export async function shareIdentityHash(t: Parameters<typeof identityOf>[0]): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(identityOf(t))));
  return toBase64Url(new Uint8Array(hash));
}

/** The payload object of a template, as the template tool writes it (version 3). */
export function sharePayloadOf(t: Template, preview: string | null): Record<string, unknown> {
  return { v: 3, n: t.name, d: t.image, r: preview, w: t.w, h: t.h, o: t.opacity, a: t.aspectLock, x: t.disabled, p: [t.gx, t.gy] };
}

function base64UrlToBytes(text: string): Uint8Array {
  const base64 = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const reader = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_SHARE_JSON_BYTES) throw new ShareCodeError("tooLarge");
      chunks.push(value);
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

const finite = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const side = (value: unknown): number | null => {
  const n = finite(value);
  return n != null && n > 0 ? Math.max(1, Math.round(n)) : null;
};

/** A decoded payload with every field checked. */
export function normalizeSharePayload(payload: unknown): SharedTemplate {
  const p = payload as Record<string, unknown> | null;
  if (!p || typeof p !== "object" || ![1, 2, 3].includes(p.v as number) || !isImageDataUrl(p.d)) throw new ShareCodeError("invalid");
  const place = Array.isArray(p.p) ? [finite(p.p[0]), finite(p.p[1])] : [null, null];
  const opacity = finite(p.o);
  return {
    name: cleanName(p.n, "", SHARED_NAME_MAX),
    image: p.d,
    preview: typeof p.r === "string" && /^data:image\/png;base64,/i.test(p.r) ? p.r : null,
    w: side(p.w),
    h: side(p.h),
    opacity: opacity == null ? 0.7 : clamp(opacity, 0, 1),
    aspectLock: p.a !== false,
    disabled: paletteIndices(p.x),
    position:
      place[0] != null && place[1] != null && place[0] >= 0 && place[0] < WORLD_PIXELS && place[1] >= 0 && place[1] < WORLD_PIXELS
        ? { gx: Math.round(place[0]), gy: Math.round(place[1]) }
        : null,
  };
}

/** Decode an "OPTT1…" text. */
export async function decodeShareText(text: string): Promise<SharedTemplate> {
  const match = FULL_CODE.exec(text.trim());
  if (!match) throw new ShareCodeError("invalid");
  let bytes = base64UrlToBytes(match[2]!);
  if (match[1] === "G") {
    if (typeof DecompressionStream !== "function") throw new ShareCodeError("unsupported");
    try {
      bytes = await gunzip(bytes);
    } catch (error) {
      throw error instanceof ShareCodeError ? error : new ShareCodeError("invalid");
    }
  }
  if (bytes.length > MAX_SHARE_JSON_BYTES) throw new ShareCodeError("tooLarge");
  let payload: unknown = null;
  try {
    payload = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new ShareCodeError("invalid");
  }
  return normalizeSharePayload(payload);
}

/** Read a share: a 10-character code (asked from the service) or a full "OPTT1…" text. */
export async function readShare(code: string): Promise<SharedTemplate> {
  let text = code.trim();
  if (!FULL_CODE.test(text)) {
    if (!SHORT_CODE.test(text)) throw new ShareCodeError("invalid");
    let response: Response;
    try {
      response = await fetch(`${SHARE_SERVICE_ORIGIN}/v1/share/${text}`, { credentials: "omit", cache: "no-store" });
    } catch {
      throw new ShareCodeError("unreachable");
    }
    if (response.status === 404) throw new ShareCodeError("notFound");
    if (!response.ok) throw new ShareCodeError("unreachable");
    // The service answers with the text, raw or as a JSON string.
    const body = await response.text();
    text = body;
    try {
      const parsed: unknown = JSON.parse(body);
      if (typeof parsed === "string") text = parsed;
    } catch {
      /* raw text */
    }
  }
  return decodeShareText(text);
}

/**
 * Make (or get back) the code of a template. The service asks for a short
 * human check per code. When it answers with an existing code, that code is
 * only trusted once it is read back and holds this very template.
 */
export async function createShareCode(t: Template, preview: string | null, labels: ShareCheckLabels, onBusy?: () => void): Promise<string> {
  const payload = await encodeSharePayload(sharePayloadOf(t, preview));
  const identity = await shareIdentityHash(t);
  const result = await storeSharePayload(payload, identity, labels, onBusy);
  if (result.reused) {
    const stored = await readShare(result.code);
    const same =
      JSON.stringify(
        identityOf({
          image: stored.image,
          w: stored.w ?? 0,
          h: stored.h ?? 0,
          opacity: stored.opacity,
          aspectLock: stored.aspectLock,
          disabled: stored.disabled,
          gx: stored.position?.gx ?? -1,
          gy: stored.position?.gy ?? -1,
        }),
      ) === JSON.stringify(identityOf(t));
    if (!same) throw new ShareCodeError("invalid");
  }
  return result.code;
}

/** A link that opens the map at the template and its import preview. */
export function shareLinkFor(t: Pick<Template, "gx" | "gy" | "w" | "h">, code: string, origin: string = window.location.origin): string {
  const center = globalPixelToLngLat(t.gx + t.w / 2, t.gy + t.h / 2);
  return `${origin}/?lat=${center.lat.toFixed(5)}&lng=${center.lng.toFixed(5)}&zoom=${zoomToFit(t.w, t.h).toFixed(2)}&template=${code}`;
}

/** The zoom at which a w × h template fills about 60% of an 800 × 450 view. */
export function zoomToFit(w: number, h: number): number {
  const worldPerPixel = Math.max(w / 480, h / 270, 1 / 16);
  return Math.min(16, Math.max(6, Math.log2(WORLD_PIXELS / (512 * worldPerPixel))));
}
