import { Request } from "@tinyhttp/app";

export interface AuthenticatedRequest extends Request {
	user?: {
		id: number;
		sessionId: string;
		/** The stored role, read with the session by authMiddleware (not the JWT claim). */
		role?: string;
		/** Banned, or timed out until a future date; the staff gates refuse it (audit X-2). */
		suspended?: boolean;
	};
	/** The upload of a multer memory-storage route (audit L-5: it was typed as a disk upload). */
	file?: Express.Multer.File;
}

export type ColorPalette = Record<number, {
	rgb: [number, number, number];
	paid: boolean;
}>;

export interface BitMap {
	bytes: Uint8Array;
	set(index: number, value: boolean): void;
	get(index: number): boolean;
	toBase64(): string;
}

export enum UserRole {
	User = "user",
	Admin = "admin",
	/** The protected top role: set only by the operator command, never through the API. */
	Owner = "owner",
	Moderator = "moderator",
	GlobalModerator = "global_moderator",
	Deleted = "deleted",
	/** Set by operators to lock an account; acts like Deleted (audit X-1, Q5). */
	Disabled = "disabled"
}

export enum BanReason {
	InappropriateContent = "inappropriate-content",
	HateSpeech = "hate-speech",
	Doxxing = "doxxing",
	Bot = "bot",
	Griefing = "griefing",
	MultiAccounting = "multi-accounting",
	Other = "other",
	IPList = "ip-list"
}

export enum TicketResolution {
	Ignore = "ignore",
	Timeout = "timeout",
	Ban = "ban"
}
