import { describe, expect, it } from "vitest";
import {
  MAX_FLAG_ID,
  MIN_FLAG_ID,
  decodeFlagsBitmap,
  encodeFlagsBitmap,
  isFlagOwned,
} from "@/game/flags";

/** Build a base64 bitmap from raw byte values (index 0 = first byte). */
function b64(bytes: number[]): string {
  return btoa(String.fromCharCode(...bytes));
}

/** All-zero 32-byte bitmap as produced by encodeFlagsBitmap([]). */
const EMPTY_32 = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

describe("flag id range", () => {
  it("covers ids 1..251 (0 = no flag)", () => {
    expect(MIN_FLAG_ID).toBe(1);
    expect(MAX_FLAG_ID).toBe(251);
  });
});

describe("encodeFlagsBitmap", () => {
  it("encodes no flags as 32 zero bytes", () => {
    const out = encodeFlagsBitmap([]);
    expect(out).toBe(EMPTY_32);
    expect(atob(out)).toHaveLength(32);
  });

  it("always produces a 32-byte bitmap regardless of the highest id", () => {
    expect(atob(encodeFlagsBitmap([1]))).toHaveLength(32);
    expect(atob(encodeFlagsBitmap([251]))).toHaveLength(32);
  });

  it("puts flag 1 in bit 1 of the LAST byte (byte-reversed big-endian)", () => {
    const bytes = atob(encodeFlagsBitmap([1]));
    expect(bytes.charCodeAt(31)).toBe(0b10);
    for (let i = 0; i < 31; i++) expect(bytes.charCodeAt(i)).toBe(0);
    expect(encodeFlagsBitmap([1])).toBe("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAI=");
  });

  it("puts flag 7 in bit 7 of the last byte and flag 8 in bit 0 of the second-to-last", () => {
    expect(atob(encodeFlagsBitmap([7])).charCodeAt(31)).toBe(0b1000_0000);
    const eight = atob(encodeFlagsBitmap([8]));
    expect(eight.charCodeAt(31)).toBe(0);
    expect(eight.charCodeAt(30)).toBe(0b1);
  });

  it("puts flag 251 in bit 3 of the FIRST byte", () => {
    const bytes = atob(encodeFlagsBitmap([251]));
    expect(bytes.charCodeAt(0)).toBe(0b1000);
    expect(encodeFlagsBitmap([251])).toBe("CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=");
  });

  it("ORs several ids together", () => {
    expect(encodeFlagsBitmap([1, 8, 9, 251])).toBe(
      "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAwI=",
    );
  });

  it("is order-independent and idempotent on duplicates", () => {
    expect(encodeFlagsBitmap([251, 9, 1, 8])).toBe(encodeFlagsBitmap([1, 8, 9, 251]));
    expect(encodeFlagsBitmap([5, 5, 5])).toBe(encodeFlagsBitmap([5]));
  });

  it("silently skips ids outside 1..251", () => {
    expect(encodeFlagsBitmap([0])).toBe(EMPTY_32);
    expect(encodeFlagsBitmap([252])).toBe(EMPTY_32);
    expect(encodeFlagsBitmap([-1])).toBe(EMPTY_32);
    expect(encodeFlagsBitmap([1000])).toBe(EMPTY_32);
    expect(encodeFlagsBitmap([0, 3, 252])).toBe(encodeFlagsBitmap([3]));
  });

  it("encodes every valid id into a bitmap that decodes back to all 251 ids", () => {
    const all = Array.from({ length: MAX_FLAG_ID }, (_, i) => i + MIN_FLAG_ID);
    const out = encodeFlagsBitmap(all);
    expect(out).toBe("D/////////////////////////////////////////4=");
    expect(decodeFlagsBitmap(out)).toEqual(all);
  });

  it("quirk: a fractional id is truncated by the shift operator (1.5 encodes as 1)", () => {
    expect(encodeFlagsBitmap([1.5])).toBe(encodeFlagsBitmap([1]));
  });
});

describe("decodeFlagsBitmap", () => {
  it("returns an empty list for an empty string", () => {
    expect(decodeFlagsBitmap("")).toEqual([]);
  });

  it("returns an empty list for an invalid base64 string", () => {
    expect(decodeFlagsBitmap("!!!")).toEqual([]);
    expect(decodeFlagsBitmap("%%%%")).toEqual([]);
    expect(decodeFlagsBitmap("AAA=A")).toEqual([]);
  });

  it("quirk: forgiving base64 ignores whitespace and missing padding", () => {
    const one = encodeFlagsBitmap([1]);
    expect(decodeFlagsBitmap(" " + one + "\n")).toEqual([1]);
    expect(decodeFlagsBitmap(one.replace(/=+$/, ""))).toEqual([1]);
  });

  it("returns an empty list for an all-zero bitmap", () => {
    expect(decodeFlagsBitmap(EMPTY_32)).toEqual([]);
  });

  it("ignores bit 0 of the last byte (that would be flag id 0)", () => {
    expect(decodeFlagsBitmap(b64([0b1]))).toEqual([]);
    expect(decodeFlagsBitmap("AQ==")).toEqual([]);
  });

  it("decodes a single-byte bitmap covering ids 1..7 only", () => {
    expect(decodeFlagsBitmap(b64([0b10]))).toEqual([1]);
    expect(decodeFlagsBitmap(b64([0xff]))).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(decodeFlagsBitmap(b64([0xfe]))).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("stops at the bitmap length: a short bitmap cannot own high ids", () => {
    // Two bytes cover ids 1..15. Byte 0 (first) is the HIGH byte.
    expect(decodeFlagsBitmap(b64([0b1, 0]))).toEqual([8]);
    expect(decodeFlagsBitmap(b64([0, 0b1]))).toEqual([]);
    expect(decodeFlagsBitmap(b64([0xff, 0xff]))).toEqual(
      Array.from({ length: 15 }, (_, i) => i + 1),
    );
  });

  it("decodes id 251 from bit 3 of the first of 32 bytes", () => {
    const bytes = new Array<number>(32).fill(0);
    bytes[0] = 0b1000;
    expect(decodeFlagsBitmap(b64(bytes))).toEqual([251]);
  });

  it("ignores bits above id 251 in the top byte", () => {
    const bytes = new Array<number>(32).fill(0);
    bytes[0] = 0xf0; // would be ids 252..255
    expect(decodeFlagsBitmap(b64(bytes))).toEqual([]);
    bytes[0] = 0x0f; // ids 248..251
    expect(decodeFlagsBitmap(b64(bytes))).toEqual([248, 249, 250, 251]);
  });

  it("ignores extra leading bytes beyond 32 (they map to ids > 251)", () => {
    const bytes = new Array<number>(40).fill(0xff);
    for (let i = 0; i < 40; i++) bytes[i] = 0;
    bytes[39] = 0b10; // last byte: id 1
    bytes[0] = 0xff; // far above id 251
    expect(decodeFlagsBitmap(b64(bytes))).toEqual([1]);
  });

  it("returns ids in ascending order", () => {
    const ids = decodeFlagsBitmap(encodeFlagsBitmap([200, 3, 77, 251, 1]));
    expect(ids).toEqual([1, 3, 77, 200, 251]);
  });

  it("round-trips arbitrary sets through encode", () => {
    for (const set of [[1], [251], [1, 251], [8, 16, 24, 32], [7, 15, 23, 31], [100, 101, 102]]) {
      expect(decodeFlagsBitmap(encodeFlagsBitmap(set))).toEqual(set);
    }
  });

  it("does not throw on non-string falsy input at runtime", () => {
    expect(decodeFlagsBitmap(undefined as unknown as string)).toEqual([]);
    expect(decodeFlagsBitmap(null as unknown as string)).toEqual([]);
  });
});

describe("isFlagOwned", () => {
  it("reports ownership from the bitmap", () => {
    const bitmap = encodeFlagsBitmap([5, 42, 251]);
    expect(isFlagOwned(bitmap, 5)).toBe(true);
    expect(isFlagOwned(bitmap, 42)).toBe(true);
    expect(isFlagOwned(bitmap, 251)).toBe(true);
    expect(isFlagOwned(bitmap, 6)).toBe(false);
    expect(isFlagOwned(bitmap, 1)).toBe(false);
  });

  it("never owns id 0 (no flag) or ids outside the range", () => {
    const bitmap = encodeFlagsBitmap([1, 251]);
    expect(isFlagOwned(bitmap, 0)).toBe(false);
    expect(isFlagOwned(bitmap, 252)).toBe(false);
    expect(isFlagOwned(bitmap, -1)).toBe(false);
  });

  it("owns nothing on an empty or invalid bitmap", () => {
    expect(isFlagOwned("", 1)).toBe(false);
    expect(isFlagOwned("!!!", 1)).toBe(false);
    expect(isFlagOwned(EMPTY_32, 1)).toBe(false);
  });
});

describe("isFlagOwned reads one byte (audit P-52m)", () => {
  it("answers exactly like decodeFlagsBitmap(...).includes for every id and many bitmaps", () => {
    let seed = 7;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    const bitmaps = ["", "!!!", "AAAA", encodeFlagsBitmap([1, 8, 9, 250, 251])];
    for (let n = 0; n < 40; n++) {
      // Random lengths too: short (old) bitmaps and longer ones.
      const bytes = Array.from({ length: 1 + Math.floor(random() * 40) }, () => Math.floor(random() * 256));
      bitmaps.push(btoa(String.fromCharCode(...bytes)));
    }
    const ids = [-1, 0, 0.5, 7.5, 252, 1_000, Number.NaN, ...Array.from({ length: 251 }, (_, i) => i + 1)];
    for (const bitmap of bitmaps) {
      const owned = decodeFlagsBitmap(bitmap);
      for (const id of ids) {
        expect(isFlagOwned(bitmap, id), `${bitmap} / ${id}`).toBe(owned.includes(id));
      }
    }
  });
});
