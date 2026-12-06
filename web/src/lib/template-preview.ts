/**
 * Template share-code preview reader — used by event notifications to show
 * a small image of the attached template without opening the overlay tool.
 *
 * Mirrors the overlay's share format: a 10-character code resolves via the
 * share service to an "OPTT1G./OPTT1J." payload — base64url (G = gzipped)
 * JSON carrying `d` (the full template image as a data URL) and, for v3
 * codes, `r` (a small pre-rendered preview PNG). Failures resolve to null:
 * a notification without a preview is fine, a broken one is not.
 */

export const SHARE_SERVICE_ORIGIN = "https://share.example.invalid";
const SHORT_CODE = /^[A-Za-z0-9]{10}$/;
const FULL_CODE = /^OPTT1([GJ])\.([A-Za-z0-9_-]+)$/;

/** One in-flight/settled promise per code — panels re-open often. */
const cache = new Map<string, Promise<string | null>>();

function base64UrlToBytes(text: string): Uint8Array {
  const base64 =
    text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function load(code: string): Promise<string | null> {
  let text = code.trim();
  if (!FULL_CODE.test(text)) {
    if (!SHORT_CODE.test(text)) return null;
    const response = await fetch(`${SHARE_SERVICE_ORIGIN}/v1/share/${text}`, {
      credentials: "omit",
      cache: "no-store",
    });
    if (!response.ok) return null;
    // The service returns the full code as raw text (some deployments wrap
    // it in a JSON string — accept both).
    const body = await response.text();
    text = body;
    try {
      const parsed: unknown = JSON.parse(body);
      if (typeof parsed === "string") text = parsed;
    } catch {
      /* raw text — use as-is */
    }
  }
  const match = text.match(FULL_CODE);
  if (!match) return null;
  let bytes = base64UrlToBytes(match[2]);
  if (match[1] === "G") {
    if (typeof DecompressionStream !== "function") return null;
    bytes = await gunzip(bytes);
  }
  const payload = JSON.parse(new TextDecoder().decode(bytes)) as { d?: unknown; r?: unknown };
  // Prefer the pre-rendered preview; fall back to the template image itself.
  if (typeof payload.r === "string" && /^data:image\/png;base64,/i.test(payload.r)) {
    return payload.r;
  }
  if (typeof payload.d === "string" && /^data:image\//i.test(payload.d)) {
    return payload.d;
  }
  return null;
}

/** Resolve a share code to a preview image data URL, or null if it can't be. */
export function getTemplatePreview(code: string): Promise<string | null> {
  let hit = cache.get(code);
  if (!hit) {
    hit = load(code).catch(() => null);
    cache.set(code, hit);
  }
  return hit;
}
