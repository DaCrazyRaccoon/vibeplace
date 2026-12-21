import { createReadStream } from "node:fs";
import type { Request, Response } from "@tinyhttp/app";

/** Reads a request body as bytes, up to `limit`; null when it is larger. */
export function readBody(req: Request, limit: number): Promise<Buffer | null> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let size = 0;
		let over = false;
		req.on("data", (chunk: Buffer) => {
			if (over) return;
			size += chunk.length;
			if (size > limit) {
				over = true;
				chunks.length = 0;
				return;
			}
			chunks.push(chunk);
		});
		req.on("end", () => resolve(over ? null : Buffer.concat(chunks)));
		req.on("error", reject);
	});
}

/**
 * Sends a file from disk, or the one range of it that was asked for, so a
 * player can seek. Content-Type and caching are the caller's.
 */
export function sendFile(req: Request, res: Response, file: string, size: number) {
	res.setHeader("Accept-Ranges", "bytes");
	const range = req.get("range") as string | undefined;
	let start = 0;
	let end = size - 1;
	if (range !== undefined) {
		// One range: "bytes=a-b", "bytes=a-" or "bytes=-n" (the last n bytes).
		const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
		const from = match?.[1] ?? "";
		const to = match?.[2] ?? "";
		if (!match || (from === "" && to === "")) {
			start = -1;
		} else if (from === "") {
			start = Math.max(0, size - Number(to));
		} else {
			start = Number(from);
			if (to !== "") end = Math.min(end, Number(to));
		}
		if (start < 0 || start > end || start >= size) {
			res.setHeader("Content-Range", `bytes */${size}`);
			return res.status(416)
				.end();
		}
		res.status(206);
		res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
	}
	res.setHeader("Content-Length", String(end - start + 1));
	const stream = createReadStream(file, { start, end });
	stream.on("error", (error) => {
		console.error("[Files] read failed:", error);
		res.destroy();
	});
	return stream.pipe(res);
}
