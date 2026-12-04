import { describe, expect, it } from "vitest";
import { WplaceBitMap } from "../../src/utils/bitmap.js";

describe("utils/bitmap WplaceBitMap", () => {
	it("starts empty", () => {
		const bitmap = new WplaceBitMap();
		expect(bitmap.bytes).toEqual(new Uint8Array(0));
		expect(bitmap.get(0)).toBe(false);
		expect(bitmap.get(1000)).toBe(false);
		expect(bitmap.toBase64()).toBe("");
	});

	it("wraps the bytes it is given", () => {
		const bytes = new Uint8Array([0b0000_0011]);
		const bitmap = new WplaceBitMap(bytes);
		expect(bitmap.bytes).toBe(bytes);
		expect(bitmap.get(0)).toBe(true);
		expect(bitmap.get(1)).toBe(true);
		expect(bitmap.get(2)).toBe(false);
	});

	it("stores bit 0 in the LAST byte and grows towards the front (big-endian layout)", () => {
		const bitmap = new WplaceBitMap();
		bitmap.set(0, true);
		expect(bitmap.bytes).toEqual(new Uint8Array([1]));
		bitmap.set(8, true);
		expect(bitmap.bytes).toEqual(new Uint8Array([1, 1]));
		bitmap.set(17, true);
		expect(bitmap.bytes).toEqual(new Uint8Array([2, 1, 1]));
		expect(bitmap.get(0)).toBe(true);
		expect(bitmap.get(8)).toBe(true);
		expect(bitmap.get(17)).toBe(true);
		expect(bitmap.get(1)).toBe(false);
		expect(bitmap.get(16)).toBe(false);
	});

	it("clears a bit with set(index, false) without shrinking", () => {
		const bitmap = new WplaceBitMap(new Uint8Array([0xFF]));
		bitmap.set(3, false);
		expect(bitmap.bytes).toEqual(new Uint8Array([0b1111_0111]));
		expect(bitmap.get(3)).toBe(false);
		expect(bitmap.get(4)).toBe(true);
	});

	it("clearing a bit beyond the current length still grows the array", () => {
		const bitmap = new WplaceBitMap(new Uint8Array([1]));
		bitmap.set(9, false);
		expect(bitmap.bytes).toEqual(new Uint8Array([0, 1]));
	});

	it("reads beyond the stored bytes as false", () => {
		const bitmap = new WplaceBitMap(new Uint8Array([0xFF]));
		expect(bitmap.get(7)).toBe(true);
		expect(bitmap.get(8)).toBe(false);
	});

	it("round-trips through base64 (btoa/atob path in Node)", () => {
		const bitmap = new WplaceBitMap(new Uint8Array([1, 1]));
		expect(bitmap.toBase64()).toBe("AQE=");
		const back = WplaceBitMap.fromBase64("AQE=");
		expect(back.bytes).toEqual(new Uint8Array([1, 1]));
		expect(back.get(0)).toBe(true);
		expect(back.get(8)).toBe(true);
		expect(back.get(1)).toBe(false);
	});

	it("round-trips bytes above 127", () => {
		const bitmap = new WplaceBitMap(new Uint8Array([255, 128, 0]));
		const encoded = bitmap.toBase64();
		expect(encoded).toBe(Buffer.from([255, 128, 0]).toString("base64"));
		expect(WplaceBitMap.fromBase64(encoded).bytes).toEqual(new Uint8Array([255, 128, 0]));
	});

	it("decodes the flag layout the paint path uses (bit index = flag id, in the last byte)", () => {
		// services/pixel.ts re-encodes User.flagsBitmap to base64 and reads flagId bits from it.
		const fromDb = Buffer.from([0b0000_0010]);
		const bitmap = WplaceBitMap.fromBase64(fromDb.toString("base64"));
		expect(bitmap.get(1)).toBe(true);
		expect(bitmap.get(0)).toBe(false);
	});
});
