import { NextFunction, Request, Response } from "@tinyhttp/app";
import multer from "multer";
import { createErrorResponse, ERROR_MESSAGES, HTTP_STATUS, VPN_BLOCKED_CODE, VPN_BLOCKED_MESSAGE } from "../utils/response.js";
import { ValidationError } from "../utils/error.js";

const PAYLOAD_TOO_LARGE = 413;

/**
 * Answers an error of a multer upload as JSON (audit B-19). Before, it went
 * to tinyhttp's default handler: a plain-text 500. A file over the size limit
 * is 413 with `tooLargeMessage`; every other upload error (a file under
 * another field name, a refused file type, a broken form) is the client's
 * fault: 400 with the error text.
 */
export function handleUploadError(error: unknown, res: Response, tooLargeMessage: string) {
	if (error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE") {
		return res.status(PAYLOAD_TOO_LARGE)
			.json(createErrorResponse(tooLargeMessage, PAYLOAD_TOO_LARGE));
	}
	let message = error instanceof Error && error.message ? error.message : ERROR_MESSAGES.BAD_REQUEST;
	// multer 2.4 says "Unexpected file field" for a file under another field
	// name; the answer keeps the old text (Batch 12, U-4).
	if (error instanceof multer.MulterError && error.code === "LIMIT_UNEXPECTED_FILE") message = "Unexpected field";
	return res.status(HTTP_STATUS.BAD_REQUEST)
		.json(createErrorResponse(message, HTTP_STATUS.BAD_REQUEST));
}

/**
 * Route middleware for one uploaded file in `field`. Upload errors get the
 * JSON answers of handleUploadError instead of reaching the default handler.
 */
export function singleUpload(upload: multer.Multer, field: string, tooLargeMessage: string) {
	return uploaded(upload.single(field), tooLargeMessage);
}

/** The same for up to `count` files in one field. */
export function manyUploads(upload: multer.Multer, field: string, count: number, tooLargeMessage: string) {
	return uploaded(upload.array(field, count), tooLargeMessage);
}

function uploaded(middleware: unknown, tooLargeMessage: string) {
	return (req: Request, res: Response, next?: NextFunction) => {
		// multer is typed for Express; tinyhttp's request and response are compatible at run time.
		(middleware as (req: Request, res: Response, done: (error?: unknown) => void) => void)(req, res, (error?: unknown) => {
			if (error) {
				handleUploadError(error, res, tooLargeMessage);
				return;
			}
			next?.();
		});
	};
}

/** Status and body of an error that handleServiceError knows, or null for an unexpected one. */
function knownServiceError(error: Error): { status: number; body: unknown } | null {
	if (error instanceof ValidationError) {
		return { status: HTTP_STATUS.BAD_REQUEST, body: createErrorResponse(error.message, HTTP_STATUS.BAD_REQUEST) };
	}

	// Six of these messages are never thrown as a plain Error: "The name has
	// more than 16 characters", "Alliance name is required" and "Alliance
	// name taken" (no code throws them), and "Already in alliance", "Invalid
	// invite" and "Already Reported" (thrown as ValidationError and answered
	// 400 above, so the 208 case is unreachable). Kept: upstream has them
	// and legacy clients may rely on them (audit L-3).
	switch (error.message) {
	case "Bad Request":
		return { status: HTTP_STATUS.BAD_REQUEST, body: createErrorResponse(ERROR_MESSAGES.BAD_REQUEST, HTTP_STATUS.BAD_REQUEST) };

	case "User not found":
		return { status: HTTP_STATUS.NOT_FOUND, body: createErrorResponse(ERROR_MESSAGES.USER_NOT_FOUND, HTTP_STATUS.NOT_FOUND) };

	case "No Alliance":
		return { status: HTTP_STATUS.NOT_FOUND, body: createErrorResponse(ERROR_MESSAGES.NO_ALLIANCE, HTTP_STATUS.NOT_FOUND) };

	case "Forbidden":
		return { status: HTTP_STATUS.FORBIDDEN, body: createErrorResponse(ERROR_MESSAGES.FORBIDDEN, HTTP_STATUS.FORBIDDEN) };

	case "refresh":
		return { status: HTTP_STATUS.UNAUTHORIZED, body: createErrorResponse(ERROR_MESSAGES.REFRESH_TOKEN, HTTP_STATUS.UNAUTHORIZED) };

	case "banned":
		return { status: HTTP_STATUS.UNAVAILABLE_FOR_LEGAL_REASONS, body: { err: "other", suspension: "ban" } };

	case "vpn":
		return { status: HTTP_STATUS.FORBIDDEN, body: { error: VPN_BLOCKED_MESSAGE, code: VPN_BLOCKED_CODE, status: HTTP_STATUS.FORBIDDEN } };

	case "attempted to paint more pixels than there was charges.":
		return { status: HTTP_STATUS.FORBIDDEN, body: createErrorResponse(error.message, HTTP_STATUS.FORBIDDEN) };

	case "attempted to paint with a colour that was not purchased.":
		return { status: HTTP_STATUS.FORBIDDEN, body: createErrorResponse(error.message, HTTP_STATUS.FORBIDDEN) };

	case "The name has more than 16 characters":
	case "The nickname has more than 16 characters":
	case "The nickname cannot be empty":
	case "Can’t change Discord username while account is linked.":
		return { status: HTTP_STATUS.BAD_REQUEST, body: createErrorResponse(error.message, HTTP_STATUS.BAD_REQUEST) };

	case "Alliance name is required":
	case "Alliance name taken":
	case "Already in alliance":
		return { status: HTTP_STATUS.BAD_REQUEST, body: createErrorResponse(error.message, HTTP_STATUS.BAD_REQUEST) };

	case "Invalid invite":
		return { status: HTTP_STATUS.BAD_REQUEST, body: createErrorResponse(ERROR_MESSAGES.INVALID_INVITE, HTTP_STATUS.BAD_REQUEST) };

	case "Not Found":
		return { status: HTTP_STATUS.NOT_FOUND, body: createErrorResponse(ERROR_MESSAGES.NOT_FOUND, HTTP_STATUS.NOT_FOUND) };

	case "Already Reported":
		return { status: HTTP_STATUS.ALREADY_REPORTED, body: createErrorResponse(ERROR_MESSAGES.ALREADY_REPORTED, HTTP_STATUS.ALREADY_REPORTED) };

	default:
		return null;
	}
}

// TODO: I don’t like this function
export function handleServiceError(error: Error, res: Response) {
	const known = knownServiceError(error);
	if (!known) {
		console.error("Service error:", error);
		return res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR)
			.json(createErrorResponse(ERROR_MESSAGES.INTERNAL_SERVER_ERROR, HTTP_STATUS.INTERNAL_SERVER_ERROR));
	}
	// An expected client error gets one log line without the stack (audit
	// L-3): refused paints (no charges, suspended) come at paint volume, and
	// each one logged a full stack trace.
	console.error(`Service error (${known.status}): ${error.message}`);
	return res.status(known.status)
		.json(known.body);
}
