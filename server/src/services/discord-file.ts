import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { ValidationError } from "../utils/error.js";
import { eventMediaDir } from "./event-history.js";

/**
 * Copies of the files in Discord tickets: attachments (a-), custom emojis
 * (e-), stickers (s-) and pictures of link previews (m-), named after their
 * Discord ids, and pictures staff send from the website (w-). Discord's own links stop working after a day. The bot uploads
 * them, only staff can read them, and they live beside the event videos.
 */

export const MAX_DISCORD_FILE = 25 * 1024 * 1024;

const KEY = /^(?:[aes]-\d{15,22}|m-\d{15,22}-\d{1,2}|w-[\da-f]{32})$/;

export function isFileKey(key: unknown): key is string {
	return typeof key === "string" && KEY.test(key);
}

export function discordFilePath(key: string): string {
	if (!isFileKey(key)) throw new Error("Not a file key");
	return path.join(eventMediaDir(), "discord", key);
}

export async function saveDiscordFile(key: string, bytes: Buffer): Promise<void> {
	const target = discordFilePath(key);
	await fs.mkdir(path.dirname(target), { recursive: true });
	const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
	try {
		await fs.writeFile(temp, bytes);
		await fs.rename(temp, target);
	} catch (error) {
		await fs.rm(temp, { force: true })
			.catch(() => null);
		throw error;
	}
}

/** Removes a ticket's own files. Emojis and stickers stay: other tickets use them too. */
export async function removeDiscordFiles(keys: string[]): Promise<void> {
	await Promise.all(keys.filter(key => isFileKey(key) && /^[amw]-/.test(key))
		.map(key => fs.rm(discordFilePath(key), { force: true })));
}

/** What the first bytes are; null for anything a browser should not open on this site. */
export function mediaType(head: Buffer): string | null {
	const text = head.toString("latin1");
	const brand = text.slice(8, 12);
	if (text.startsWith("\u0089PNG")) return "image/png";
	if (text.startsWith("\u00FF\u00D8\u00FF")) return "image/jpeg";
	if (text.startsWith("GIF8")) return "image/gif";
	if (text.startsWith("RIFF") && brand === "WEBP") return "image/webp";
	if (text.startsWith("RIFF") && brand === "WAVE") return "audio/wav";
	if (text.startsWith("OggS")) return "audio/ogg";
	if (text.startsWith("ID3") || (head[0] === 0xFF && ((head[1] ?? 0) & 0xE6) === 0xE2)) return "audio/mpeg";
	if (text.startsWith("fLaC")) return "audio/flac";
	if (text.startsWith("\u001A\u0045\u00DF\u00A3")) return "video/webm";
	if (text.slice(4, 8) === "ftyp") {
		if (brand === "avif" || brand === "avis") return "image/avif";
		if (brand.startsWith("M4A")) return "audio/mp4";
		return brand === "qt  " ? "video/quicktime" : "video/mp4";
	}
	return null;
}

/** Pictures one reply from the website may carry, and the size of each (Discord takes 10 MB from a bot). */
export const REPLY_PICTURES = 4;
export const MAX_REPLY_PICTURE = 8 * 1024 * 1024;

const PICTURE_EXTENSION: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };

/** Stores a picture staff send, without the camera's data (place, device). */
export async function saveReplyPicture(bytes: Buffer, name: string) {
	const type = mediaType(bytes.subarray(0, 16));
	const extension = PICTURE_EXTENSION[type ?? ""];
	if (!type || !extension) throw new ValidationError("Only PNG, JPEG, WebP and GIF pictures can be sent");
	let clean = bytes;
	try {
		if (type === "image/jpeg") {
			clean = await sharp(bytes)
				.rotate()
				.jpeg({ quality: 92 })
				.toBuffer();
		} else {
			await sharp(bytes)
				.metadata();
		}
	} catch {
		throw new ValidationError("A picture could not be read");
	}
	const key = `w-${randomBytes(16)
		.toString("hex")}`;
	await saveDiscordFile(key, clean);
	const base = path.basename(name)
		.replace(/\.[^.]*$/, "")
		.replaceAll(/[^\w .-]+/g, "_")
		.slice(0, 80) || "picture";
	return { key, name: `${base}.${extension}`, type, size: clean.length, state: "ok" as const };
}

/** Path, size and type of a stored file; null when there is none. */
export async function openDiscordFile(key: unknown): Promise<{ path: string; size: number; type: string | null } | null> {
	if (!isFileKey(key)) return null;
	const file = discordFilePath(key);
	const handle = await fs.open(file, "r")
		.catch(() => null);
	if (!handle) return null;
	try {
		const { size } = await handle.stat();
		const head = Buffer.alloc(16);
		const { bytesRead } = await handle.read(head, 0, 16, 0);
		return { path: file, size, type: mediaType(head.subarray(0, bytesRead)) };
	} finally {
		await handle.close();
	}
}
