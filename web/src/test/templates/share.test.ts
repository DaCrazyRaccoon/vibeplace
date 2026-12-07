/** templates/share.ts: share codes in the format the share service and the template tool use. */
import { Blob as NodeBlob } from "node:buffer";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { storeSharePayload } = vi.hoisted(() => ({ storeSharePayload: vi.fn() }));

vi.mock("@/lib/template-share", async () => {
  const actual = await vi.importActual<typeof import("@/lib/template-share")>("@/lib/template-share");
  return { ...actual, storeSharePayload };
});

import { globalPixelToLngLat } from "@/game/coords";
import { SHARE_SERVICE_ORIGIN } from "@/lib/template-preview";
import { normalizeTemplate, type Template } from "@/templates/model";
import {
  ShareCodeError,
  createShareCode,
  decodeShareText,
  isShareCode,
  normalizeSharePayload,
  readShare,
  shareCodeFromText,
  shareIdentityHash,
  shareLinkFor,
  sharePayloadOf,
  zoomToFit,
} from "@/templates/share";

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const PREVIEW = "data:image/png;base64,AAAA";
const CODE = "Ab3dEf9hIj";
const LABELS = { title: "Share", cancel: "Cancel" };

function template(overrides: Partial<Template> = {}): Template {
  return normalizeTemplate({
    id: "t1",
    name: "Castle",
    image: PNG,
    naturalW: 40,
    naturalH: 30,
    gx: 1500,
    gy: 2500,
    w: 80,
    h: 60,
    opacity: 0.5,
    aspectLock: false,
    disabled: [7, 9],
    updatedAt: 1,
    ...overrides,
  })!;
}

const base64Url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const jText = (payload: unknown) => `OPTT1J.${base64Url(new TextEncoder().encode(JSON.stringify(payload)))}`;
const gText = (payload: unknown) => `OPTT1G.${base64Url(gzipSync(JSON.stringify(payload)))}`;

async function reasonOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ShareCodeError);
    return (error as ShareCodeError).reason;
  }
  throw new Error("expected a ShareCodeError");
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  storeSharePayload.mockReset();
  fetchMock = vi.fn(() => Promise.reject(new Error("fetch was not stubbed")));
  vi.stubGlobal("fetch", fetchMock);
});

describe("shareCodeFromText", () => {
  it("keeps a bare code and strips what was pasted around it", () => {
    expect(shareCodeFromText(CODE)).toBe(CODE);
    expect(shareCodeFromText(`  ${CODE}\n`)).toBe(CODE);
    expect(shareCodeFromText("Ab3d-Ef9h Ij")).toBe(CODE);
  });

  it("takes the template= value of a link", () => {
    expect(shareCodeFromText(`https://vibeplace.art/?lat=1.5&lng=2.5&zoom=12.00&template=${CODE}`)).toBe(CODE);
    expect(shareCodeFromText(`https://vibeplace.art/?template=${CODE}&zoom=3`)).toBe(CODE);
    expect(shareCodeFromText(`https://vibeplace.art/#template=${CODE}`)).toBe(CODE);
  });

  it("does not take a template= value that is not a 10-character code", () => {
    expect(isShareCode(shareCodeFromText(`https://vibeplace.art/?template=${CODE}XYZ`))).toBe(false);
    expect(isShareCode(shareCodeFromText("https://vibeplace.art/?template=short"))).toBe(false);
  });
});

describe("isShareCode", () => {
  it("is ten letters and digits", () => {
    expect(isShareCode(CODE)).toBe(true);
    expect(isShareCode("0123456789")).toBe(true);
    expect(isShareCode("Ab3dEf9hI")).toBe(false);
    expect(isShareCode("Ab3dEf9hIjk")).toBe(false);
    expect(isShareCode("Ab3dEf9hI_")).toBe(false);
    expect(isShareCode("")).toBe(false);
  });
});

describe("shareIdentityHash", () => {
  it("is the SHA-256 of the identity JSON with keys in the order d, w, h, o, a, x, p", async () => {
    // Written out as text on purpose: the share service and the template tool
    // hash exactly these bytes, so key order and number format are the contract.
    const json = `{"d":"${PNG}","w":80,"h":60,"o":0.5,"a":false,"x":[7,9],"p":[1500,2500]}`;
    const expected = createHash("sha256").update(json, "utf8").digest("base64url");
    expect(await shareIdentityHash(template())).toBe(expected);
  });

  it("sorts the left-out colours", async () => {
    const t = template();
    const json = `{"d":"${PNG}","w":80,"h":60,"o":0.5,"a":false,"x":[3,7,9],"p":[1500,2500]}`;
    const expected = createHash("sha256").update(json, "utf8").digest("base64url");
    expect(await shareIdentityHash({ ...t, disabled: [9, 3, 7] })).toBe(expected);
  });

  it("is stable and ignores the name and the other bookkeeping", async () => {
    const hash = await shareIdentityHash(template());
    expect(hash).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await shareIdentityHash(template())).toBe(hash);
    expect(await shareIdentityHash(template({ name: "Another name", id: "t2", visible: false, locked: true, easyPaint: true, updatedAt: 99 }))).toBe(hash);
  });

  it("changes with the position, the size, the look and the image", async () => {
    const hash = await shareIdentityHash(template());
    expect(await shareIdentityHash(template({ gx: 1501 }))).not.toBe(hash);
    expect(await shareIdentityHash(template({ gy: 2501 }))).not.toBe(hash);
    expect(await shareIdentityHash(template({ w: 81 }))).not.toBe(hash);
    expect(await shareIdentityHash(template({ opacity: 0.6 }))).not.toBe(hash);
    expect(await shareIdentityHash(template({ aspectLock: true }))).not.toBe(hash);
    expect(await shareIdentityHash(template({ disabled: [7] }))).not.toBe(hash);
    expect(await shareIdentityHash(template({ image: "data:image/png;base64,AAAA" }))).not.toBe(hash);
  });
});

describe("sharePayloadOf / normalizeSharePayload", () => {
  it("writes the version 3 payload of the template tool", () => {
    expect(sharePayloadOf(template(), PREVIEW)).toEqual({
      v: 3,
      n: "Castle",
      d: PNG,
      r: PREVIEW,
      w: 80,
      h: 60,
      o: 0.5,
      a: false,
      x: [7, 9],
      p: [1500, 2500],
    });
  });

  it("round-trips a template", () => {
    expect(normalizeSharePayload(sharePayloadOf(template(), PREVIEW))).toEqual({
      name: "Castle",
      image: PNG,
      preview: PREVIEW,
      w: 80,
      h: 60,
      opacity: 0.5,
      aspectLock: false,
      disabled: [7, 9],
      position: { gx: 1500, gy: 2500 },
    });
    expect(normalizeSharePayload(sharePayloadOf(template(), null)).preview).toBeNull();
  });

  it("fills the defaults of a minimal payload", () => {
    expect(normalizeSharePayload({ v: 1, d: PNG })).toEqual({
      name: "",
      image: PNG,
      preview: null,
      w: null,
      h: null,
      opacity: 0.7,
      aspectLock: true,
      disabled: [],
      position: null,
    });
  });

  it("repairs the fields it can", () => {
    const shared = normalizeSharePayload({
      v: 2,
      n: `  ${"n".repeat(300)}  `,
      d: PNG,
      r: "data:image/jpeg;base64,AAAA",
      w: 10.6,
      h: -4,
      o: 3,
      x: [9, 9, 0, 64, 2],
      p: [-1, 20],
    });
    expect(shared.name).toHaveLength(120);
    expect(shared.preview).toBeNull();
    expect(shared.w).toBe(11);
    expect(shared.h).toBeNull();
    expect(shared.opacity).toBe(1);
    expect(shared.disabled).toEqual([2, 9]);
    expect(shared.position).toBeNull();
  });

  it("refuses an unknown version, a missing image and what is not an object", () => {
    for (const bad of [null, "text", 5, { v: 4, d: PNG }, { d: PNG }, { v: 3 }, { v: 3, d: "https://example.org/a.png" }]) {
      expect(() => normalizeSharePayload(bad)).toThrow(ShareCodeError);
    }
  });
});

describe("decodeShareText", () => {
  it("reads an OPTT1J text", async () => {
    const shared = await decodeShareText(`  ${jText(sharePayloadOf(template(), PREVIEW))}\n`);
    expect(shared).toMatchObject({ name: "Castle", image: PNG, w: 80, h: 60, position: { gx: 1500, gy: 2500 } });
  });

  it("reads a gzipped OPTT1G text", async () => {
    // jsdom's Blob has no stream(); Node's does, like a browser's.
    vi.stubGlobal("Blob", NodeBlob);
    const shared = await decodeShareText(gText(sharePayloadOf(template(), PREVIEW)));
    expect(shared).toMatchObject({ name: "Castle", image: PNG, preview: PREVIEW, disabled: [7, 9] });
  });

  it("says unsupported for a gzipped text where the browser cannot gunzip", async () => {
    vi.stubGlobal("DecompressionStream", undefined);
    expect(await reasonOf(decodeShareText(gText(sharePayloadOf(template(), null))))).toBe("unsupported");
  });

  it("refuses junk", async () => {
    vi.stubGlobal("Blob", NodeBlob);
    expect(await reasonOf(decodeShareText(""))).toBe("invalid");
    expect(await reasonOf(decodeShareText(CODE))).toBe("invalid");
    expect(await reasonOf(decodeShareText("OPTT1X.AAAA"))).toBe("invalid");
    expect(await reasonOf(decodeShareText("OPTT1J.not base64!"))).toBe("invalid");
    expect(await reasonOf(decodeShareText(`OPTT1J.${base64Url(new TextEncoder().encode("{oops"))}`))).toBe("invalid");
    expect(await reasonOf(decodeShareText(`OPTT1G.${base64Url(new TextEncoder().encode("not gzip"))}`))).toBe("invalid");
    expect(await reasonOf(decodeShareText(jText({ v: 3, n: "no image" })))).toBe("invalid");
  });
});

describe("readShare", () => {
  const text = jText(sharePayloadOf(template(), null));

  it("asks the share service for a short code", async () => {
    fetchMock.mockResolvedValue(new Response(text, { status: 200 }));
    const shared = await readShare(` ${CODE} `);
    expect(shared).toMatchObject({ name: "Castle", image: PNG });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${SHARE_SERVICE_ORIGIN}/v1/share/${CODE}`);
    expect(init.credentials).toBe("omit");
  });

  it("reads an answer sent as a JSON string", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify(text), { status: 200 }));
    expect(await readShare(CODE)).toMatchObject({ name: "Castle" });
  });

  it("decodes a full text without asking the service", async () => {
    expect(await readShare(text)).toMatchObject({ name: "Castle" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("says notFound for a code the service does not know", async () => {
    fetchMock.mockResolvedValue(new Response("", { status: 404 }));
    expect(await reasonOf(readShare(CODE))).toBe("notFound");
  });

  it("says unreachable when the request fails or the service errors", async () => {
    fetchMock.mockRejectedValue(new TypeError("network down"));
    expect(await reasonOf(readShare(CODE))).toBe("unreachable");
    fetchMock.mockResolvedValue(new Response("oops", { status: 500 }));
    expect(await reasonOf(readShare(CODE))).toBe("unreachable");
    fetchMock.mockResolvedValue(new Response("slow down", { status: 429 }));
    expect(await reasonOf(readShare(CODE))).toBe("unreachable");
  });

  it("says invalid for what is not a code, without a request", async () => {
    expect(await reasonOf(readShare("nope"))).toBe("invalid");
    expect(await reasonOf(readShare("../../etc/passwd"))).toBe("invalid");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("says invalid when the service answers with something else", async () => {
    fetchMock.mockResolvedValue(new Response("<html>hello</html>", { status: 200 }));
    expect(await reasonOf(readShare(CODE))).toBe("invalid");
  });
});

describe("createShareCode", () => {
  it("stores the payload under the template's identity and returns the new code", async () => {
    storeSharePayload.mockResolvedValue({ code: CODE, reused: false });
    const onBusy = vi.fn();
    const t = template();
    expect(await createShareCode(t, PREVIEW, LABELS, onBusy)).toBe(CODE);
    expect(storeSharePayload).toHaveBeenCalledTimes(1);
    const [payload, identity, labels, busy] = storeSharePayload.mock.calls[0] as [string, string, unknown, unknown];
    expect(identity).toBe(await shareIdentityHash(t));
    expect(labels).toBe(LABELS);
    expect(busy).toBe(onBusy);
    // What was stored reads back as this template.
    vi.stubGlobal("Blob", NodeBlob);
    expect(await decodeShareText(payload)).toEqual(normalizeSharePayload(sharePayloadOf(t, PREVIEW)));
    // A new code is not read back.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reuses the code the service already has once it reads back as this template", async () => {
    storeSharePayload.mockResolvedValue({ code: CODE, reused: true });
    // Stored under another name: the name is not part of the identity.
    fetchMock.mockResolvedValue(new Response(jText(sharePayloadOf(template({ name: "Older name" }), null)), { status: 200 }));
    expect(await createShareCode(template(), PREVIEW, LABELS)).toBe(CODE);
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe(`${SHARE_SERVICE_ORIGIN}/v1/share/${CODE}`);
  });

  it("refuses a reused code that holds another template or another place", async () => {
    storeSharePayload.mockResolvedValue({ code: CODE, reused: true });
    fetchMock.mockResolvedValue(new Response(jText(sharePayloadOf(template({ gx: 9999 }), null)), { status: 200 }));
    expect(await reasonOf(createShareCode(template(), PREVIEW, LABELS))).toBe("invalid");
    fetchMock.mockResolvedValue(new Response(jText(sharePayloadOf(template({ image: "data:image/png;base64,AAAA" }), null)), { status: 200 }));
    expect(await reasonOf(createShareCode(template(), PREVIEW, LABELS))).toBe("invalid");
  });

  it("passes on a failure of the share service", async () => {
    storeSharePayload.mockRejectedValue(new Error("HTTP 500"));
    await expect(createShareCode(template(), PREVIEW, LABELS)).rejects.toThrow("HTTP 500");
  });
});

describe("shareLinkFor / zoomToFit", () => {
  it("links to the centre of the template with its code", () => {
    const t = { gx: 1_000_000, gy: 700_000, w: 480, h: 270 };
    const url = new URL(shareLinkFor(t, CODE, "https://vibeplace.art"));
    const center = globalPixelToLngLat(t.gx + t.w / 2, t.gy + t.h / 2);
    expect(url.origin).toBe("https://vibeplace.art");
    expect(url.pathname).toBe("/");
    expect(url.searchParams.get("template")).toBe(CODE);
    expect(url.searchParams.get("lat")).toBe(center.lat.toFixed(5));
    expect(url.searchParams.get("lng")).toBe(center.lng.toFixed(5));
    expect(url.searchParams.get("zoom")).toBe(zoomToFit(t.w, t.h).toFixed(2));
    // The app's own reader finds the code in the link.
    expect(shareCodeFromText(url.toString())).toBe(CODE);
  });

  it("uses the page's origin by default", () => {
    expect(shareLinkFor({ gx: 0, gy: 0, w: 10, h: 10 }, CODE).startsWith(`${window.location.origin}/?lat=`)).toBe(true);
  });

  it("zooms out for larger templates, within 6 to 16", () => {
    // 480 x 270 at one world pixel per screen pixel.
    expect(zoomToFit(480, 270)).toBeCloseTo(Math.log2(2_048_000 / 512), 6);
    expect(zoomToFit(960, 270)).toBeCloseTo(Math.log2(2_048_000 / 512) - 1, 6);
    expect(zoomToFit(480, 540)).toBeCloseTo(Math.log2(2_048_000 / 512) - 1, 6);
    expect(zoomToFit(1, 1)).toBeLessThanOrEqual(16);
    expect(zoomToFit(1, 1)).toBeGreaterThan(15.9);
    expect(zoomToFit(1, 1)).toBe(zoomToFit(5, 5));
    expect(zoomToFit(1_000_000, 1_000_000)).toBe(6);
    expect(zoomToFit(4000, 4000)).toBeLessThan(zoomToFit(400, 400));
  });
});
