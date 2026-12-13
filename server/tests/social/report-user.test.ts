import { beforeAll, describe, expect, it, vi } from "vitest";
import { crc32, deflateSync } from "node:zlib";
import sharp from "sharp";
import type TestAgent from "supertest/lib/agent.js";
import { agent } from "../helpers/app.js";
import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { BanReason, TicketResolution, UserRole } from "../../src/types/index.js";
import { hasReportImageMagic, REPORTS_PER_HOUR, TicketService } from "../../src/services/ticket.js";
import { pngBuffer, signedIn } from "./helpers.js";

beforeAll(async () => {
	await resetDb();
	await ensureSystemUsers();
	await ensureRegion();
});

const DAY = 86_400_000;

/** `undefined` skips the field (exactOptionalPropertyTypes is on in tsconfig). */
interface ReportFields {
	reportedUserId?: string | undefined;
	latitude?: string | undefined;
	longitude?: string | undefined;
	zoom?: string | undefined;
	reason?: string | undefined;
	notes?: string | undefined;
}

function defaults(reportedUserId: number): Record<keyof ReportFields, string> {
	return {
		reportedUserId: String(reportedUserId),
		latitude: "48.85",
		longitude: "2.35",
		zoom: "14.5",
		reason: BanReason.Griefing,
		notes: "They painted over my art"
	};
}

/** Multipart report request; `image` false skips the file, a Buffer attaches it as image/png. */
function report(a: TestAgent, path: string, fields: ReportFields, image: Buffer | false = pngBuffer(), fileOptions = { filename: "shot.png", contentType: "image/png" }) {
	let req = a.post(path);
	for (const [key, value] of Object.entries(fields)) {
		if (value !== undefined) req = req.field(key, value);
	}
	if (image !== false) req = req.attach("image", image, fileOptions);
	return req;
}

describe("POST /report-user", () => {
	it("answers 401 without a session", async () => {
		const res = await report(await agent(), "/report-user", defaults(1));
		expect(res.status).toBe(401);
	});

	it("creates a ticket with a JPEG copy of the screenshot and answers {}", async () => {
		const { user, agent: a } = await signedIn();
		const target = await createUser();
		const res = await report(a, "/report-user", defaults(target.id));
		expect(res.status).toBe(200);
		expect(res.body).toEqual({});
		const ticket = await prisma.ticket.findFirstOrThrow({ where: { userId: user.id } });
		expect(ticket).toMatchObject({
			reportedUserId: target.id,
			latitude: 48.85,
			longitude: 2.35,
			zoom: 14.5,
			reason: "griefing",
			notes: "They painted over my art",
			resolution: null,
			moderatorUserId: null,
			severe: false
		});
		const image = Buffer.from(ticket.image!);
		expect(image.length).toBeGreaterThan(0);
		expect([image[0], image[1]]).toEqual([0xFF, 0xD8]); // JPEG SOI marker
		// The server's own evidence: the name at that moment and a PNG of the canvas around the place.
		const evidence = JSON.parse(ticket.evidence!);
		expect(evidence).toMatchObject({ name: target.name, areaSize: 96 });
		expect(Buffer.from(evidence.area, "base64").subarray(1, 4).toString()).toBe("PNG");
		expect(evidence.chat).toBeUndefined();
	});

	it("answers 400 Parameters missing when reason is absent", async () => {
		const { agent: a } = await signedIn();
		const target = await createUser();
		const res = await report(a, "/report-user", { ...defaults(target.id), reason: undefined });
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Parameters missing", status: 400 });
	});

	it("accepts 0 as a coordinate or zoom; a 0 user id is still missing (Batch 3, B2-26)", async () => {
		const { agent: a } = await signedIn();
		// One target per report: a second open report about one player is refused since Batch 2 (X-10).
		for (const patch of [{ latitude: "0" }, { longitude: "0" }, { zoom: "0" }]) {
			const target = await createUser();
			const res = await report(a, "/report-user", { ...defaults(target.id), ...patch });
			expect(res.status, JSON.stringify(patch)).toBe(200);
		}
		const zeroUser = await report(a, "/report-user", { ...defaults(1), reportedUserId: "0" });
		expect(zeroUser.status).toBe(400);
		expect(zeroUser.body).toEqual({ error: "Parameters missing", status: 400 });
	});

	it("treats non-numeric coordinates as missing (the NaN branch is unreachable)", async () => {
		const { agent: a } = await signedIn();
		const target = await createUser();
		const res = await report(a, "/report-user", { ...defaults(target.id), latitude: "north" });
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Parameters missing", status: 400 });
	});

	it("rejects a negative user id; a missing id is a missing parameter (Batch 3)", async () => {
		const { agent: a } = await signedIn();
		const negative = await report(a, "/report-user", { ...defaults(-5) });
		expect(negative.status).toBe(400);
		expect(negative.body).toEqual({ error: "You cannot report a user id with a negative integer.", status: 400 });
		const missing = await report(a, "/report-user", { ...defaults(1), reportedUserId: undefined });
		expect(missing.status).toBe(400);
		expect(missing.body).toEqual({ error: "Parameters missing", status: 400 });
	});

	it("answers 400 when notes are missing or shorter than 5 characters", async () => {
		const { agent: a } = await signedIn();
		const target = await createUser();
		for (const notes of [undefined, "", "abcd"]) {
			const res = await report(a, "/report-user", { ...defaults(target.id), notes });
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "Note must be at least 5 characters", status: 400 });
		}
	});

	it("answers 400 Image is required without a file", async () => {
		const { agent: a } = await signedIn();
		const target = await createUser();
		const res = await report(a, "/report-user", defaults(target.id), false);
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Image is required", status: 400 });
	});

	it("answers 400 Invalid ban reason for a reason outside the BanReason enum", async () => {
		const { agent: a } = await signedIn();
		const target = await createUser();
		const res = await report(a, "/report-user", { ...defaults(target.id), reason: "spam" });
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Invalid ban reason", status: 400 });
	});

	it("accepts every BanReason value", async () => {
		const { user, agent: a } = await signedIn();
		for (const reason of Object.values(BanReason)) {
			const target = await createUser(); // one open report per reported player (Batch 2, X-10)
			const res = await report(a, "/report-user", { ...defaults(target.id), reason });
			expect(res.status).toBe(200);
		}
		expect(await prisma.ticket.count({ where: { userId: user.id } })).toBe(Object.values(BanReason).length);
	});

	it("checks in order: user id, notes, image, reason", async () => {
		const { agent: a } = await signedIn();
		const target = await createUser();
		const idFirst = await report(a, "/report-user", { ...defaults(-1), notes: "x", reason: "spam" }, false);
		expect(idFirst.body.error).toBe("You cannot report a user id with a negative integer.");
		const notesNext = await report(a, "/report-user", { ...defaults(target.id), notes: "x", reason: "spam" }, false);
		expect(notesNext.body.error).toBe("Note must be at least 5 characters");
		const imageNext = await report(a, "/report-user", { ...defaults(target.id), reason: "spam" }, false);
		expect(imageNext.body.error).toBe("Image is required");
	});

	it("answers a JSON 400 for a non-image file: the content decides, not the declared type (Batch 2, X-4; the upload filter answered a plain-text 500)", async () => {
		const { user, agent: a } = await signedIn();
		const target = await createUser();
		const res = await report(a, "/report-user", defaults(target.id), Buffer.from("hello"), { filename: "notes.txt", contentType: "text/plain" });
		expect(res.status).toBe(400);
		// Refused by the signature check before libvips reads it (audit 2026-12 #1).
		expect(res.body).toEqual({ error: "The image must be a PNG, JPEG or WebP file", status: 400 });
		expect(await prisma.ticket.count({ where: { userId: user.id } })).toBe(0);
	});

	it("answers a JSON 400 for a file sent under another field name (Batch 4, B-19; it was a plain-text 500)", async () => {
		const { user, agent: a } = await signedIn();
		const target = await createUser();
		let req = a.post("/report-user");
		for (const [key, value] of Object.entries(defaults(target.id))) req = req.field(key, value);
		const res = await req.attach("photo", pngBuffer(), { filename: "shot.png", contentType: "image/png" });
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Unexpected field", status: 400 });
		expect(await prisma.ticket.count({ where: { userId: user.id } })).toBe(0);
	});

	it("answers 400 'Parameters missing' for a request that is not multipart, with or without a body (Batch 4, B-19; no body was a TypeError 500)", async () => {
		const { user, agent: a } = await signedIn();
		const empty = await a.post("/report-user");
		expect(empty.status).toBe(400);
		expect(empty.body).toEqual({ error: "Parameters missing", status: 400 });
		const json = await a.post("/report-user")
			.send({ reportedUserId: 1 });
		expect(json.status).toBe(400);
		expect(json.body).toEqual({ error: "Parameters missing", status: 400 });
		expect(await prisma.ticket.count({ where: { userId: user.id } })).toBe(0);
	});

	it("answers 400 when the image bytes cannot be decoded (Batch 2, X-4 reads the header first; it was a 500)", async () => {
		const { user, agent: a } = await signedIn();
		const target = await createUser();
		const res = await report(a, "/report-user", defaults(target.id), Buffer.from("not really a png"));
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "The image must be a PNG, JPEG or WebP file", status: 400 });
		// A real PNG signature with a broken body still reaches the decoder and fails there.
		const broken = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("garbage after the signature")]);
		const brokenRes = await report(a, "/report-user", defaults(target.id), broken);
		expect(brokenRes.status).toBe(400);
		expect(brokenRes.body).toEqual({ error: "The image could not be read", status: 400 });
		expect(await prisma.ticket.count({ where: { userId: user.id } })).toBe(0);
	});

	it("answers 404 'User not found' when the reported user does not exist, also above the INT range (Batch 4, B-19; it was a foreign-key 500)", async () => {
		const { user, agent: a } = await signedIn();
		for (const id of [987_654_321, 99_999_999_999]) {
			const res = await report(a, "/report-user", defaults(id));
			expect(res.status, String(id)).toBe(404);
			expect(res.body, String(id)).toEqual({ error: "User not found", status: 404 });
		}
		expect(await prisma.ticket.count({ where: { userId: user.id } })).toBe(0);
	});

	it("answers 404 when the reported account is deleted between the check and the insert (foreign key P2003)", async () => {
		const { agent: a } = await signedIn();
		const target = await createUser();
		const original = prisma.user.findUnique.bind(prisma.user);
		const spy = vi.spyOn(prisma.user, "findUnique").mockImplementation(((args: Parameters<typeof original>[0]) => {
			const result = original(args);
			if ((args.where as { id?: number }).id === target.id) {
				// The row exists for the check, then disappears before the ticket insert.
				return result.then(async (row: unknown) => {
					await prisma.user.delete({ where: { id: target.id } });
					return row;
				});
			}
			return result;
		}) as never);
		try {
			const res = await report(a, "/report-user", defaults(target.id));
			expect(res.status).toBe(404);
			expect(res.body).toEqual({ error: "User not found", status: 404 });
		} finally {
			spy.mockRestore();
		}
	});

	it("lets a user report themself", async () => {
		const { user, agent: a } = await signedIn();
		const res = await report(a, "/report-user", defaults(user.id));
		expect(res.status).toBe(200);
	});
});

describe("POST /admin/ban-user", () => {
	it("answers 401 without a session and 403 for users and moderators", async () => {
		expect((await report(await agent(), "/admin/ban-user", defaults(1))).status).toBe(401);
		const { agent: user } = await signedIn();
		const res = await report(user, "/admin/ban-user", defaults(1));
		expect(res.status).toBe(403);
		expect(res.body).toEqual({ error: "Forbidden", status: 403 });
		const { agent: mod } = await signedIn({ role: UserRole.Moderator });
		expect((await report(mod, "/admin/ban-user", defaults(1))).status).toBe(403);
	});

	it("applies the same field validation as /report-user", async () => {
		const { agent: admin } = await signedIn({ role: UserRole.Admin });
		const target = await createUser();
		const res = await report(admin, "/admin/ban-user", defaults(target.id), false);
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Image is required", status: 400 });
	});

	it("creates a resolved ban ticket, bans the target and logs the action; no notification to the admin reporter", async () => {
		const { user: adminUser, agent: admin } = await signedIn({ role: UserRole.Admin });
		const target = await createUser();
		const before = Date.now();
		const res = await report(admin, "/admin/ban-user", { ...defaults(target.id), reason: BanReason.HateSpeech });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({});
		const ticket = await prisma.ticket.findFirstOrThrow({ where: { reportedUserId: target.id } });
		expect(ticket).toMatchObject({ userId: adminUser.id, resolution: "ban", moderatorUserId: adminUser.id, reason: "hate-speech" });
		const row = await prisma.user.findUniqueOrThrow({ where: { id: target.id } });
		expect(row.banned).toBe(true);
		expect(row.suspensionReason).toBe("hate-speech");
		expect(row.suspendedAt!.getTime()).toBeGreaterThanOrEqual(before - 1000);
		const logs = await prisma.moderationLog.findMany({ where: { targetUserId: target.id }, orderBy: { id: "asc" } });
		expect(logs.map(l => [l.action, l.actorId])).toEqual([["ban", adminUser.id], ["ticket-ban", adminUser.id]]);
		expect(JSON.parse(logs[1]!.details)).toEqual({ ticketId: ticket.id, reason: "hate-speech" });
		// (Login itself files a "Verify your email" nudge, so filter on the report title.)
		expect(await prisma.notification.count({ where: { userId: adminUser.id, title: "Update on your report" } })).toBe(0);
	});

	it("resolves the ticket but leaves an administrator target unbanned (bans refuse admins)", async () => {
		const { agent: admin } = await signedIn({ role: UserRole.Admin });
		const target = await createUser({ role: UserRole.Admin });
		const res = await report(admin, "/admin/ban-user", defaults(target.id));
		expect(res.status).toBe(200);
		const ticket = await prisma.ticket.findFirstOrThrow({ where: { reportedUserId: target.id } });
		expect(ticket.resolution).toBe("ban");
		expect((await prisma.user.findUniqueOrThrow({ where: { id: target.id } })).banned).toBe(false);
	});
});

describe("POST /moderator/timeout-user", () => {
	it("answers 403 for a moderator (the route is gated by adminMiddleware) and for a user", async () => {
		const { agent: mod } = await signedIn({ role: UserRole.Moderator });
		expect((await report(mod, "/moderator/timeout-user", defaults(1))).status).toBe(403);
		const { agent: user } = await signedIn();
		expect((await report(user, "/moderator/timeout-user", defaults(1))).status).toBe(403);
	});

	it("as admin: creates a timeout-resolved ticket and times the target out for 3 days", async () => {
		const { user: adminUser, agent: admin } = await signedIn({ role: UserRole.Admin });
		const target = await createUser();
		const before = Date.now();
		const res = await report(admin, "/moderator/timeout-user", defaults(target.id));
		expect(res.status).toBe(200);
		expect(res.body).toEqual({});
		const ticket = await prisma.ticket.findFirstOrThrow({ where: { reportedUserId: target.id } });
		expect(ticket).toMatchObject({ resolution: "timeout", moderatorUserId: adminUser.id });
		const row = await prisma.user.findUniqueOrThrow({ where: { id: target.id } });
		expect(row.banned).toBe(false);
		expect(row.timeoutUntil.getTime()).toBeGreaterThanOrEqual(before + 3 * DAY - 5000);
		expect(row.timeoutUntil.getTime()).toBeLessThanOrEqual(Date.now() + 3 * DAY + 5000);
		expect(row.suspendedAt).not.toBeNull();
		const logs = await prisma.moderationLog.findMany({ where: { targetUserId: target.id } });
		expect(logs.map(l => l.action)).toEqual(["ticket-timeout"]);
	});
});

describe("TicketService", () => {
	const service = new TicketService(prisma);

	async function openTicket(reporterId: number, reportedId: number, reason = BanReason.Griefing) {
		return service.reportUser({
			reportingUserId: reporterId,
			reportedUserId: reportedId,
			latitude: 1,
			longitude: 2,
			zoom: 3,
			reason,
			notes: "service notes",
			image: { buffer: pngBuffer(6, 3) } as unknown as Express.Multer.File
		});
	}

	it("reportUser stores the ticket with the screenshot re-encoded as JPEG", async () => {
		const reporter = await createUser();
		const reported = await createUser();
		const ticket = await openTicket(reporter.id, reported.id);
		expect(ticket).toMatchObject({ userId: reporter.id, reportedUserId: reported.id, latitude: 1, longitude: 2, zoom: 3, reason: "griefing", notes: "service notes", resolution: null });
		const image = Buffer.from(ticket.image!);
		expect([image[0], image[1]]).toEqual([0xFF, 0xD8]);
	});

	it("reportUser rejects undecodable image bytes", async () => {
		const reporter = await createUser();
		await expect(service.reportUser({
			reportingUserId: reporter.id,
			reportedUserId: reporter.id,
			latitude: 1,
			longitude: 2,
			zoom: 3,
			reason: BanReason.Other,
			notes: "bad image",
			image: { buffer: Buffer.from("nope") } as unknown as Express.Multer.File
		})).rejects.toThrow();
	});

	it("resolve Ignore: marks the ticket, touches nobody, logs ticket-ignore, sends no notification", async () => {
		const reporter = await createUser();
		const reported = await createUser();
		const moderator = await createUser({ role: UserRole.Moderator });
		const ticket = await openTicket(reporter.id, reported.id);
		await service.resolve(ticket.id, moderator.id, TicketResolution.Ignore);
		const row = await prisma.ticket.findUniqueOrThrow({ where: { id: ticket.id } });
		expect(row).toMatchObject({ resolution: "ignore", moderatorUserId: moderator.id });
		const target = await prisma.user.findUniqueOrThrow({ where: { id: reported.id } });
		expect(target.banned).toBe(false);
		expect(target.timeoutUntil.getTime()).toBeLessThanOrEqual(Date.now());
		const logs = await prisma.moderationLog.findMany({ where: { targetUserId: reported.id } });
		expect(logs.map(l => [l.action, l.actorId])).toEqual([["ticket-ignore", moderator.id]]);
		expect(await prisma.notification.count({ where: { userId: reporter.id } })).toBe(0);
	});

	it("resolve Timeout: 3-day timeout, ticket-timeout log, and a report notification sent by the moderator", async () => {
		const reporter = await createUser();
		const reported = await createUser();
		const moderator = await createUser({ role: UserRole.Moderator });
		const ticket = await openTicket(reporter.id, reported.id);
		const before = Date.now();
		await service.resolve(ticket.id, moderator.id, TicketResolution.Timeout);
		const target = await prisma.user.findUniqueOrThrow({ where: { id: reported.id } });
		expect(target.timeoutUntil.getTime()).toBeGreaterThanOrEqual(before + 3 * DAY - 5000);
		const note = await prisma.notification.findFirstOrThrow({ where: { userId: reporter.id } });
		expect(note).toMatchObject({
			sendingUserId: moderator.id,
			icon: "report",
			title: "Update on your report",
			message: "Thank you for reporting a violation of the rules. The moderators have reviewed your report and taken appropriate action.",
			read: false
		});
		const logs = await prisma.moderationLog.findMany({ where: { targetUserId: reported.id } });
		expect(logs.map(l => l.action)).toEqual(["ticket-timeout"]);
	});

	it("resolve Ban: bans with the ticket's reason, logs ban + ticket-ban, notifies the reporter", async () => {
		const reporter = await createUser();
		const reported = await createUser();
		const moderator = await createUser({ role: UserRole.Moderator });
		const ticket = await openTicket(reporter.id, reported.id, BanReason.Doxxing);
		await service.resolve(ticket.id, moderator.id, TicketResolution.Ban);
		const target = await prisma.user.findUniqueOrThrow({ where: { id: reported.id } });
		expect(target).toMatchObject({ banned: true, suspensionReason: "doxxing" });
		const logs = await prisma.moderationLog.findMany({ where: { targetUserId: reported.id }, orderBy: { id: "asc" } });
		expect(logs.map(l => l.action)).toEqual(["ban", "ticket-ban"]);
		expect(JSON.parse(logs[0]!.details)).toEqual({ reason: "doxxing", viaIpCascade: false });
		expect(await prisma.notification.count({ where: { userId: reporter.id } })).toBe(1);
	});

	it("resolve skips the notification when the reporter is the resolving moderator", async () => {
		const moderator = await createUser({ role: UserRole.Moderator });
		const reported = await createUser();
		const ticket = await openTicket(moderator.id, reported.id);
		await service.resolve(ticket.id, moderator.id, TicketResolution.Timeout);
		expect(await prisma.notification.count({ where: { userId: moderator.id } })).toBe(0);
	});

	it("resolve refuses an already-resolved ticket and applies no second sanction (Batch 3, BUG-34e)", async () => {
		const reporter = await createUser();
		const reported = await createUser();
		const first = await createUser({ role: UserRole.Moderator });
		const second = await createUser({ role: UserRole.Moderator });
		const ticket = await openTicket(reporter.id, reported.id);
		await service.resolve(ticket.id, first.id, TicketResolution.Ignore);
		await expect(service.resolve(ticket.id, second.id, TicketResolution.Ban)).rejects.toThrow("Ticket already resolved");
		const row = await prisma.ticket.findUniqueOrThrow({ where: { id: ticket.id } });
		expect(row).toMatchObject({ resolution: "ignore", moderatorUserId: first.id });
		expect((await prisma.user.findUniqueOrThrow({ where: { id: reported.id } })).banned).toBe(false);
		const logs = await prisma.moderationLog.findMany({ where: { targetUserId: reported.id }, orderBy: { id: "asc" } });
		expect(logs.map(l => l.action)).toEqual(["ticket-ignore"]);
	});

	it("resolve rejects an unknown ticket id", async () => {
		const moderator = await createUser({ role: UserRole.Moderator });
		await expect(service.resolve("00000000-0000-0000-0000-000000000000", moderator.id, TicketResolution.Ignore)).rejects.toThrow();
	});

	it("resolve refusals carry their HTTP status: 409 already resolved, 404 unknown (Batch 4, B-19)", async () => {
		const reporter = await createUser();
		const reported = await createUser();
		const moderator = await createUser({ role: UserRole.Moderator });
		const ticket = await openTicket(reporter.id, reported.id);
		await service.resolve(ticket.id, moderator.id, TicketResolution.Ignore);
		await expect(service.resolve(ticket.id, moderator.id, TicketResolution.Ignore)).rejects.toMatchObject({ message: "Ticket already resolved", status: 409 });
		await expect(service.resolve("00000000-0000-0000-0000-000000000000", moderator.id, TicketResolution.Ignore)).rejects.toMatchObject({ message: "Ticket not found", status: 404 });
	});

	it("the claim writes the assigned ban reason; a losing resolve changes nothing (Batch 4, B-19)", async () => {
		const reporter = await createUser();
		const reported = await createUser();
		const winner = await createUser({ role: UserRole.Moderator });
		const loser = await createUser({ role: UserRole.Moderator });
		const ticket = await openTicket(reporter.id, reported.id, BanReason.Griefing);
		await service.resolve(ticket.id, winner.id, TicketResolution.Ban, undefined, BanReason.Bot);
		expect((await prisma.ticket.findUniqueOrThrow({ where: { id: ticket.id } })).reason).toBe("bot");
		expect((await prisma.user.findUniqueOrThrow({ where: { id: reported.id } })).suspensionReason).toBe("bot");
		await expect(service.resolve(ticket.id, loser.id, TicketResolution.Ban, undefined, BanReason.HateSpeech)).rejects.toThrow("Ticket already resolved");
		expect(await prisma.ticket.findUniqueOrThrow({ where: { id: ticket.id } })).toMatchObject({ reason: "bot", moderatorUserId: winner.id });
	});

	it("an assigned reason only applies to bans", async () => {
		const reporter = await createUser();
		const reported = await createUser();
		const moderator = await createUser({ role: UserRole.Moderator });
		const ticket = await openTicket(reporter.id, reported.id, BanReason.Griefing);
		await service.resolve(ticket.id, moderator.id, TicketResolution.Timeout, undefined, BanReason.Bot);
		expect((await prisma.ticket.findUniqueOrThrow({ where: { id: ticket.id } })).reason).toBe("griefing");
	});
});

describe("POST /report-user — body encodings and numeric edges", () => {
	it("accepts a JSON body for the fields but then fails on the missing file", async () => {
		const { agent: a } = await signedIn();
		const target = await createUser();
		const res = await a.post("/report-user")
			.send({ reportedUserId: target.id, latitude: 1, longitude: 2, zoom: 3, reason: "griefing", notes: "hello world" });
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Image is required", status: 400 });
	});

	it("treats a non-numeric user id as missing (parseInt gives NaN, which is falsy)", async () => {
		const { agent: a } = await signedIn();
		const res = await report(a, "/report-user", { ...defaults(1), reportedUserId: "abc" });
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Parameters missing", status: 400 });
	});

	it("accepts negative latitude, longitude and zoom (only NaN is refused)", async () => {
		const { user, agent: a } = await signedIn();
		const target = await createUser();
		const res = await report(a, "/report-user", { ...defaults(target.id), latitude: "-33.87", longitude: "-70.64", zoom: "-1" });
		expect(res.status).toBe(200);
		const ticket = await prisma.ticket.findFirstOrThrow({ where: { userId: user.id, reportedUserId: target.id } });
		expect(ticket).toMatchObject({ latitude: -33.87, longitude: -70.64, zoom: -1 });
	});

	it("parses the user id with parseInt, so '<id>.9' and '<id>abc' both report <id>", async () => {
		const { user, agent: a } = await signedIn();
		// Two targets: one open report per reported player since Batch 2 (X-10).
		const first = await createUser();
		const second = await createUser();
		expect((await report(a, "/report-user", { ...defaults(first.id), reportedUserId: `${first.id}.9` })).status).toBe(200);
		expect((await report(a, "/report-user", { ...defaults(second.id), reportedUserId: `${second.id}abc` })).status).toBe(200);
		expect(await prisma.ticket.count({ where: { userId: user.id, reportedUserId: first.id } })).toBe(1);
		expect(await prisma.ticket.count({ where: { userId: user.id, reportedUserId: second.id } })).toBe(1);
	});

	it("accepts notes of 5 to 2000 characters and answers 400 above that (Batch 3 D19; TEXT column since Batch 6)", async () => {
		const { agent: a } = await signedIn();
		const target = await createUser();
		const other = await createUser(); // one open report per reported player (Batch 2, X-10)
		expect((await report(a, "/report-user", { ...defaults(target.id), notes: "12345" })).status).toBe(200);
		expect((await report(a, "/report-user", { ...defaults(other.id), notes: "n".repeat(2000) })).status).toBe(200);
		const long = await report(a, "/report-user", { ...defaults(target.id), notes: "n".repeat(2001) });
		expect(long.status).toBe(400);
		expect(long.body).toEqual({ error: "Note must be at most 2000 characters", status: 400 });
	});
});

/** One PNG chunk: length, type, data, CRC over type and data. */
function pngChunk(type: string, data: Buffer): Buffer {
	const length = Buffer.alloc(4);
	length.writeUInt32BE(data.length);
	const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
	const crc = Buffer.alloc(4);
	crc.writeUInt32BE(crc32(body));
	return Buffer.concat([length, body, crc]);
}

/** 68 bytes: a valid PNG header that declares width × height, with almost no pixel data. */
function pngHeaderOnly(width: number, height: number): Buffer {
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr.writeUInt8(8, 8); // bit depth
	ihdr.writeUInt8(2, 9); // colour type RGB
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
		pngChunk("IHDR", ihdr),
		pngChunk("IDAT", deflateSync(Buffer.alloc(16))), // a token of data: the decoder needs one IDAT
		pngChunk("IEND", Buffer.alloc(0))
	]);
}

async function solidImage(width: number, height: number, format: "png" | "webp" | "gif" | "jpeg"): Promise<Buffer> {
	return sharp({ create: { width, height, channels: 3, background: { r: 200, g: 30, b: 30 } } })
		.toFormat(format)
		.toBuffer();
}

/** Inserts `count` report tickets by `reporterId`, created `ageMs` ago, each about a fresh player. */
async function pastReports(reporterId: number, count: number, ageMs: number): Promise<void> {
	for (let i = 0; i < count; i++) {
		const target = await createUser();
		await prisma.ticket.create({
			data: {
				userId: reporterId,
				reportedUserId: target.id,
				latitude: 1,
				longitude: 2,
				zoom: 3,
				reason: BanReason.Griefing,
				notes: "an older report",
				createdAt: new Date(Date.now() - ageMs)
			}
		});
	}
}

describe("POST /report-user — screenshot rules (Batch 2, X-4)", () => {
	it("refuses a header that declares more than 16,777,216 pixels before any decode, with no ticket", async () => {
		const { user, agent: a } = await signedIn();
		for (const [width, height] of [[4097, 4096], [5000, 5000]] as const) {
			const target = await createUser();
			const res = await report(a, "/report-user", defaults(target.id), pngHeaderOnly(width, height));
			expect(res.status, `${width}x${height}`).toBe(400);
			expect(res.body).toEqual({ error: "The image is too large (at most 16,777,216 pixels)", status: 400 });
		}
		// Exactly 4096 × 4096 passes the size check; this header has no pixel data, so the decode fails.
		const target = await createUser();
		const atLimit = await report(a, "/report-user", defaults(target.id), pngHeaderOnly(4096, 4096));
		expect(atLimit.status).toBe(400);
		expect(atLimit.body).toEqual({ error: "The image could not be read", status: 400 });
		expect(await prisma.ticket.count({ where: { userId: user.id } })).toBe(0);
	});

	it("refuses a huge declared size (100,000 × 100,000 in a 68-byte file) with a 400, not an out-of-memory decode", async () => {
		const { user, agent: a } = await signedIn();
		const target = await createUser();
		const bomb = pngHeaderOnly(100_000, 100_000);
		expect(bomb.length).toBeLessThan(100);
		const res = await report(a, "/report-user", defaults(target.id), bomb);
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "The image is too large (at most 16,777,216 pixels)", status: 400 });
		expect(await prisma.ticket.count({ where: { userId: user.id } })).toBe(0);
	});

	it("accepts only PNG, JPEG and WebP by content: SVG, GIF and TIFF are refused even as image/*", async () => {
		const { user, agent: a } = await signedIn();
		const svg = Buffer.from("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"20\" height=\"20\"><rect width=\"20\" height=\"20\" fill=\"red\"/></svg>");
		const gif = await solidImage(8, 8, "gif");
		const tiff = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 1, g: 2, b: 3 } } }).tiff().toBuffer();
		for (const [file, contentType] of [[svg, "image/svg+xml"], [gif, "image/gif"], [tiff, "image/tiff"]] as const) {
			const target = await createUser();
			const res = await report(a, "/report-user", defaults(target.id), file, { filename: "shot", contentType });
			expect(res.status, contentType).toBe(400);
			expect(res.body).toEqual({ error: "The image must be a PNG, JPEG or WebP file", status: 400 });
		}
		expect(await prisma.ticket.count({ where: { userId: user.id } })).toBe(0);
	});

	it("hasReportImageMagic: PNG, JPEG and WebP signatures only (audit 2026-12 #1)", async () => {
		expect(hasReportImageMagic(await solidImage(4, 4, "png"))).toBe(true);
		expect(hasReportImageMagic(await solidImage(4, 4, "jpeg"))).toBe(true);
		expect(hasReportImageMagic(await solidImage(4, 4, "webp"))).toBe(true);
		expect(hasReportImageMagic(await solidImage(4, 4, "gif"))).toBe(false);
		expect(hasReportImageMagic(Buffer.from("<svg xmlns=\"http://www.w3.org/2000/svg\"/>"))).toBe(false);
		expect(hasReportImageMagic(Buffer.from("RIFF0000AVI LIST"))).toBe(false);
		expect(hasReportImageMagic(Buffer.alloc(0))).toBe(false);
	});

	it("answers 400 for a multipart body with more text fields than the limit (audit 2026-12 #3)", async () => {
		const { user, agent: a } = await signedIn();
		const target = await createUser();
		let req = a.post("/report-user");
		for (const [key, value] of Object.entries(defaults(target.id))) req = req.field(key, value);
		for (let i = 0; i < 30; i++) req = req.field(`extra${i}`, "x");
		const res = await req.attach("image", pngBuffer(), { filename: "shot.png", contentType: "image/png" });
		expect(res.status).toBe(400);
		expect(await prisma.ticket.count({ where: { userId: user.id } })).toBe(0);
	});

	it("accepts a PNG, a JPEG and a WebP whatever type the client declares, and stores each as JPEG", async () => {
		const { user, agent: a } = await signedIn();
		for (const format of ["png", "jpeg", "webp"] as const) {
			const target = await createUser();
			const res = await report(a, "/report-user", defaults(target.id), await solidImage(10, 6, format), { filename: "blob", contentType: "application/octet-stream" });
			expect(res.status, format).toBe(200);
			const ticket = await prisma.ticket.findFirstOrThrow({ where: { userId: user.id, reportedUserId: target.id } });
			const stored = await sharp(Buffer.from(ticket.image!)).metadata();
			expect(stored).toMatchObject({ format: "jpeg", width: 10, height: 6 });
		}
	});

	it("scales a large screenshot down to fit 2048 × 2048 and keeps the aspect ratio", async () => {
		const { user, agent: a } = await signedIn();
		const target = await createUser();
		const res = await report(a, "/report-user", defaults(target.id), await solidImage(3000, 1500, "png"));
		expect(res.status).toBe(200);
		const ticket = await prisma.ticket.findFirstOrThrow({ where: { userId: user.id } });
		expect(await sharp(Buffer.from(ticket.image!)).metadata()).toMatchObject({ format: "jpeg", width: 2048, height: 1024 });
	});

	it("the staff routes follow the same image rules", async () => {
		const { agent: admin } = await signedIn({ role: UserRole.Admin });
		const target = await createUser();
		const res = await report(admin, "/admin/ban-user", defaults(target.id), pngHeaderOnly(5000, 5000));
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "The image is too large (at most 16,777,216 pixels)", status: 400 });
		expect((await prisma.user.findUniqueOrThrow({ where: { id: target.id } })).banned).toBe(false);
	});
});

describe("POST /report-user — report limits (Batch 2, X-10 and X-18)", () => {
	it("a banned account gets 403 before its upload is read, and files nothing", async () => {
		const { user, agent: a } = await signedIn({ banned: true });
		const target = await createUser();
		const res = await report(a, "/report-user", defaults(target.id));
		expect(res.status).toBe(403);
		expect(res.body).toEqual({ error: "Banned accounts cannot report players", status: 403 });
		// Without a file the answer is still 403: the ban check runs first.
		expect((await report(a, "/report-user", defaults(target.id), false)).status).toBe(403);
		expect(await prisma.ticket.count({ where: { userId: user.id } })).toBe(0);
	});

	it("allows 10 reports per hour and account, then answers 429; reports older than an hour do not count", async () => {
		const { user, agent: a } = await signedIn();
		expect(REPORTS_PER_HOUR).toBe(10);
		await pastReports(user.id, 5, 2 * 60 * 60 * 1000); // two hours old
		await pastReports(user.id, 9, 10 * 60 * 1000);
		const tenth = await report(a, "/report-user", defaults((await createUser()).id));
		expect(tenth.status).toBe(200);
		const eleventh = await report(a, "/report-user", defaults((await createUser()).id));
		expect(eleventh.status).toBe(429);
		expect(eleventh.body).toEqual({ error: "Too many reports. Please try again later.", status: 429 });
		expect(await prisma.ticket.count({ where: { userId: user.id } })).toBe(15);
		// Another account is not affected.
		const { agent: other } = await signedIn();
		expect((await report(other, "/report-user", defaults((await createUser()).id))).status).toBe(200);
	});

	it("one open report per reporter and reported player: 409 while it is open, allowed again once it is resolved", async () => {
		const { user, agent: a } = await signedIn();
		const target = await createUser();
		expect((await report(a, "/report-user", defaults(target.id))).status).toBe(200);
		const again = await report(a, "/report-user", { ...defaults(target.id), reason: BanReason.HateSpeech });
		expect(again.status).toBe(409);
		expect(again.body).toEqual({ error: "You already have an open report about this player", status: 409 });
		// Another reporter can report the same player.
		const { agent: other } = await signedIn();
		expect((await report(other, "/report-user", defaults(target.id))).status).toBe(200);
		await prisma.ticket.updateMany({ where: { userId: user.id, reportedUserId: target.id }, data: { resolution: TicketResolution.Ignore } });
		expect((await report(a, "/report-user", defaults(target.id))).status).toBe(200);
		expect(await prisma.ticket.count({ where: { userId: user.id, reportedUserId: target.id } })).toBe(2);
	});

	it("parallel reports about one player: exactly one ticket, the others get 409", async () => {
		const { user, agent: a } = await signedIn();
		const target = await createUser();
		const results = await Promise.all(Array.from({ length: 4 }, () => report(a, "/report-user", defaults(target.id))));
		expect(results.map(r => r.status)
			.sort()).toEqual([200, 409, 409, 409]);
		expect(await prisma.ticket.count({ where: { userId: user.id } })).toBe(1);
	});

	it("parallel reports cannot pass the hourly limit together", async () => {
		const { user, agent: a } = await signedIn();
		await pastReports(user.id, 8, 60_000);
		const targets = await Promise.all(Array.from({ length: 5 }, () => createUser()));
		const results = await Promise.all(targets.map(t => report(a, "/report-user", defaults(t.id))));
		expect(results.map(r => r.status)
			.sort()).toEqual([200, 200, 429, 429, 429]);
		expect(await prisma.ticket.count({ where: { userId: user.id } })).toBe(10);
	});

	it("the staff routes are not limited: an admin with 10 recent tickets can still ban through /admin/ban-user", async () => {
		const { user: adminUser, agent: admin } = await signedIn({ role: UserRole.Admin });
		await pastReports(adminUser.id, 10, 60_000);
		const target = await createUser();
		expect((await report(admin, "/admin/ban-user", defaults(target.id))).status).toBe(200);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: target.id } })).banned).toBe(true);
	});
});
