import { deflateSync } from "node:zlib";

/*
 * A PNG writer for the tests, in plain buffer code: the tests used
 * @napi-rs/canvas to make their pictures, and the server no longer has it
 * (its prebuilt binary needs AVX).
 */

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xED_B8_83_20 ^ (c >>> 1) : c >>> 1;
		table[n] = c >>> 0;
	}
	return table;
})();

function crc32(bytes: Uint8Array): number {
	let c = 0xFF_FF_FF_FF;
	for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xFF]! ^ (c >>> 8);
	return (c ^ 0xFF_FF_FF_FF) >>> 0;
}

function chunk(type: string, body: Buffer): Buffer {
	const head = Buffer.alloc(8);
	head.writeUInt32BE(body.length, 0);
	head.write(type, 4, "latin1");
	const tail = Buffer.alloc(4);
	tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
	return Buffer.concat([head, body, tail]);
}

/** An 8-bit RGBA PNG of `width` × `height` from `rgba` (4 bytes per pixel, row by row). */
export function encodePng(rgba: Uint8Array, width: number, height: number): Buffer {
	if (rgba.length !== width * height * 4) throw new Error("encodePng: wrong buffer size");
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width, 0);
	header.writeUInt32BE(height, 4);
	header.set([8, 6, 0, 0, 0], 8); // 8 bits, RGBA, no interlace
	const rows = Buffer.alloc((width * 4 + 1) * height); // filter byte 0 before each row
	for (let y = 0; y < height; y++) {
		rows.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
	}
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
		chunk("IHDR", header),
		chunk("IDAT", deflateSync(rows)),
		chunk("IEND", Buffer.alloc(0))
	]);
}

/** A PNG of one colour. */
export function solidPng(width: number, height: number, [red, green, blue, alpha]: [number, number, number, number]): Buffer {
	const rgba = new Uint8Array(width * height * 4);
	for (let i = 0; i < rgba.length; i += 4) rgba.set([red, green, blue, alpha], i);
	return encodePng(rgba, width, height);
}
