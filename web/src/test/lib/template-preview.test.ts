/**
 * Locks src/lib/template-preview.ts: short-code resolution through the
 * share service (fetch mocked), OPTT1J/OPTT1G payload decoding, the
 * data:image gates for the preview (`r`) and template (`d`) fields, and
 * the per-code promise cache. The module caches in module scope, so each
 * test re-imports a fresh copy.
 */
import { Blob as NodeBlob } from "node:buffer";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ORIGIN = "https://share.example.invalid";
const SHORT = "AbCdEfGh12";
const PNG = "data:image/png;base64,iVBORw0KGgo=";
const JPEG = "data:image/jpeg;base64,/9j/4AAQ";

function base64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function jCode(payload: unknown): string {
  return `OPTT1J.${base64Url(new TextEncoder().encode(JSON.stringify(payload)))}`;
}

function gCode(payload: unknown): string {
  return `OPTT1G.${base64Url(new Uint8Array(gzipSync(Buffer.from(JSON.stringify(payload)))))}`;
}

function textResponse(body: string, ok = true): Response {
  return { ok, status: ok ? 200 : 404, text: () => Promise.resolve(body) } as unknown as Response;
}

let fetchMock: ReturnType<typeof vi.fn>;

async function load() {
  vi.resetModules();
  return await import("@/lib/template-preview");
}

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("code validation", () => {
  it.each(["", "abc", "ABCDEFGHI", "ABCDEFGHIJK", "ABCDE-FGHI", "OPTT1X.abcd", "OPTT1J.", "OPTT1J.a+b"])(
    "resolves null without fetching for the invalid code %j",
    async (code) => {
      const { getTemplatePreview } = await load();
      await expect(getTemplatePreview(code)).resolves.toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});

describe("short codes", () => {
  it("fetches the share service without credentials or cache and decodes the answer", async () => {
    fetchMock.mockResolvedValue(textResponse(jCode({ r: PNG })));
    const { getTemplatePreview } = await load();
    await expect(getTemplatePreview(SHORT)).resolves.toBe(PNG);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(`${ORIGIN}/v1/share/${SHORT}`, {
      credentials: "omit",
      cache: "no-store",
    });
  });

  it("accepts a JSON-string-wrapped full code", async () => {
    fetchMock.mockResolvedValue(textResponse(JSON.stringify(jCode({ r: PNG }))));
    const { getTemplatePreview } = await load();
    await expect(getTemplatePreview(SHORT)).resolves.toBe(PNG);
  });

  it("resolves null when the service answers a JSON object", async () => {
    fetchMock.mockResolvedValue(textResponse(JSON.stringify({ code: jCode({ r: PNG }) })));
    const { getTemplatePreview } = await load();
    await expect(getTemplatePreview(SHORT)).resolves.toBeNull();
  });

  it("resolves null when the service answers text that is not a full code", async () => {
    fetchMock.mockResolvedValue(textResponse("nope"));
    const { getTemplatePreview } = await load();
    await expect(getTemplatePreview(SHORT)).resolves.toBeNull();
  });

  it("resolves null on a non-ok response", async () => {
    fetchMock.mockResolvedValue(textResponse(jCode({ r: PNG }), false));
    const { getTemplatePreview } = await load();
    await expect(getTemplatePreview(SHORT)).resolves.toBeNull();
  });

  it("resolves null when fetch rejects", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const { getTemplatePreview } = await load();
    await expect(getTemplatePreview(SHORT)).resolves.toBeNull();
  });

  it("trims surrounding whitespace before validating and fetching", async () => {
    fetchMock.mockResolvedValue(textResponse(jCode({ r: PNG })));
    const { getTemplatePreview } = await load();
    await expect(getTemplatePreview(`  ${SHORT}\n`)).resolves.toBe(PNG);
    expect(fetchMock.mock.calls[0][0]).toBe(`${ORIGIN}/v1/share/${SHORT}`);
  });
});

describe("full codes", () => {
  it("decodes an OPTT1J code locally and prefers the pre-rendered PNG preview", async () => {
    const { getTemplatePreview } = await load();
    await expect(getTemplatePreview(jCode({ r: PNG, d: JPEG }))).resolves.toBe(PNG);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("falls back to the template image when the preview is not a PNG data URL", async () => {
    const { getTemplatePreview } = await load();
    await expect(getTemplatePreview(jCode({ r: JPEG, d: JPEG }))).resolves.toBe(JPEG);
  });

  it("falls back to the template image when there is no preview", async () => {
    const { getTemplatePreview } = await load();
    await expect(getTemplatePreview(jCode({ d: PNG }))).resolves.toBe(PNG);
  });

  it("accepts the data:image prefixes case-insensitively", async () => {
    const { getTemplatePreview } = await load();
    const upper = "DATA:IMAGE/PNG;BASE64,AAAA";
    await expect(getTemplatePreview(jCode({ r: upper }))).resolves.toBe(upper);
    const upperD = "Data:Image/Webp;base64,AAAA";
    await expect(getTemplatePreview(jCode({ d: upperD }))).resolves.toBe(upperD);
  });

  it("resolves null when neither field is an image data URL", async () => {
    const { getTemplatePreview } = await load();
    await expect(getTemplatePreview(jCode({ r: "https://x/a.png", d: "data:text/plain,hi" }))).resolves.toBeNull();
    await expect(getTemplatePreview(jCode({ r: 5, d: null }))).resolves.toBeNull();
    await expect(getTemplatePreview(jCode({}))).resolves.toBeNull();
  });

  it("resolves null for a payload that is not a JSON object", async () => {
    const { getTemplatePreview } = await load();
    await expect(getTemplatePreview(jCode("just a string"))).resolves.toBeNull();
    await expect(getTemplatePreview(jCode(7))).resolves.toBeNull();
  });

  it("resolves null for a payload that is not JSON at all", async () => {
    const { getTemplatePreview } = await load();
    const code = `OPTT1J.${base64Url(new TextEncoder().encode("{oops"))}`;
    await expect(getTemplatePreview(code)).resolves.toBeNull();
  });

  it("resolves null for an OPTT1G code when DecompressionStream is unavailable", async () => {
    vi.stubGlobal("DecompressionStream", undefined);
    const { getTemplatePreview } = await load();
    await expect(getTemplatePreview(gCode({ r: PNG }))).resolves.toBeNull();
  });

  it("gunzips an OPTT1G payload when DecompressionStream is available", async () => {
    // jsdom's Blob has no stream(); Node's does, and the runtime one in a
    // real browser does too.
    vi.stubGlobal("Blob", NodeBlob);
    const { getTemplatePreview } = await load();
    await expect(getTemplatePreview(gCode({ r: PNG }))).resolves.toBe(PNG);
    await expect(getTemplatePreview(gCode({ d: JPEG }))).resolves.toBe(JPEG);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("resolves null when the gzip stream is corrupt", async () => {
    vi.stubGlobal("Blob", NodeBlob);
    const { getTemplatePreview } = await load();
    const corrupt = `OPTT1G.${base64Url(new TextEncoder().encode("not gzip"))}`;
    await expect(getTemplatePreview(corrupt)).resolves.toBeNull();
  });
});

describe("cache", () => {
  it("returns the same promise for the same code and fetches once", async () => {
    fetchMock.mockResolvedValue(textResponse(jCode({ r: PNG })));
    const { getTemplatePreview } = await load();
    const first = getTemplatePreview(SHORT);
    const second = getTemplatePreview(SHORT);
    expect(second).toBe(first);
    await expect(first).resolves.toBe(PNG);
    await getTemplatePreview(SHORT);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("caches failures too (a broken code is never retried)", async () => {
    fetchMock.mockRejectedValueOnce(new Error("down")).mockResolvedValue(textResponse(jCode({ r: PNG })));
    const { getTemplatePreview } = await load();
    await expect(getTemplatePreview(SHORT)).resolves.toBeNull();
    await expect(getTemplatePreview(SHORT)).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keys the cache on the raw (untrimmed) code", async () => {
    fetchMock.mockResolvedValue(textResponse(jCode({ r: PNG })));
    const { getTemplatePreview } = await load();
    await getTemplatePreview(SHORT);
    await getTemplatePreview(` ${SHORT}`);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps separate entries per code", async () => {
    fetchMock
      .mockResolvedValueOnce(textResponse(jCode({ r: PNG })))
      .mockResolvedValueOnce(textResponse(jCode({ d: JPEG })));
    const { getTemplatePreview } = await load();
    await expect(getTemplatePreview("AAAAAAAAAA")).resolves.toBe(PNG);
    await expect(getTemplatePreview("BBBBBBBBBB")).resolves.toBe(JPEG);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
