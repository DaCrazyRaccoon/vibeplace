import type TestAgent from "supertest/lib/agent.js";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { agent } from "../helpers/app.js";
import { ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { createPainter, nextTile, paint } from "../paint/helpers.js";
import { signedIn } from "../social/helpers.js";
import { findLog, liveProbe, staffAgent, UserRole } from "../staff/helpers.js";
import {
	cleanAnswers, cleanStaffNote, DEFAULT_LINK_QUESTION, isLinkedAccount, LINK_APPROVED_TITLE, LINK_DECLINED_TITLE, LINK_REMOVED_TITLE,
	linkFormQuestions, linkMethodsOffered, warnIfNobodyCanLink
} from "../../src/services/link.js";

const HOUR_MS = 60 * 60 * 1000;
const LINK_ENV = ["LINK_FORM_ENABLED", "LINK_FORM_QUESTIONS", "REQUIRE_LINKED_TO_PAINT", "SMTP_HOST", "BOT_API_KEY", "NODE_ENV"] as const;
const saved: Record<string, string | undefined> = {};

const send = (a: TestAgent, answers: unknown = ["I am a friend of the owner"]) => a.post("/me/link-form")
	.send({ answers });
/** The link notices of a player (a new account also gets "Verify your email"). */
const notices = (userId: number) => prisma.notification.findMany({ where: { userId, title: { in: [LINK_APPROVED_TITLE, LINK_DECLINED_TITLE, LINK_REMOVED_TITLE] } }, orderBy: { id: "asc" } });

/** A pending request of a fresh player, sent through the route. */
async function pendingRequest() {
	const player = await signedIn();
	const res = await send(player.agent);
	expect(res.status, res.text)
		.toBe(200);
	const row = await prisma.linkRequest.findFirstOrThrow({ where: { userId: player.user.id } });
	return { ...player, requestId: row.id };
}

beforeAll(async () => {
	await resetDb();
	await ensureSystemUsers();
	await ensureRegion();
	for (const key of LINK_ENV) saved[key] = process.env[key];
});

beforeEach(() => {
	process.env["LINK_FORM_ENABLED"] = "true";
	process.env["LINK_FORM_QUESTIONS"] = "";
	process.env["REQUIRE_LINKED_TO_PAINT"] = "";
});

afterEach(() => {
	for (const key of LINK_ENV) process.env[key] = saved[key];
});

describe("link settings (services/link.ts)", () => {
	it("reads up to 5 questions of 120 characters and falls back to the default", () => {
		expect(linkFormQuestions(undefined))
			.toEqual([DEFAULT_LINK_QUESTION]);
		expect(linkFormQuestions(" | |"))
			.toEqual([DEFAULT_LINK_QUESTION]);
		expect(linkFormQuestions("One? | Two?"))
			.toEqual(["One?", "Two?"]);
		expect(linkFormQuestions("1|2|3|4|5|6|7"))
			.toEqual(["1", "2", "3", "4", "5"]);
		expect(linkFormQuestions("x".repeat(300))[0])
			.toHaveLength(120);
		expect(linkFormQuestions("a\u0007b"))
			.toEqual(["a b"]);
	});

	it("knows one rule of linked", () => {
		const plain = { emailVerified: false, discordUserId: null };
		expect(isLinkedAccount(plain, false))
			.toBe(false);
		expect(isLinkedAccount({ ...plain, emailVerified: true }, false))
			.toBe(true);
		expect(isLinkedAccount({ ...plain, discordUserId: "123" }, false))
			.toBe(true);
		expect(isLinkedAccount(plain, true))
			.toBe(true);
	});

	it("checks answers and notes", () => {
		expect(cleanAnswers(["  hello\r\nthere  "], ["Q"]))
			.toEqual([{ question: "Q", answer: "hello\nthere" }]);
		for (const bad of [undefined, "text", [], ["a", "b"], [5], ["   "], ["x".repeat(501)], ["a\u0000b"], ["a\u001Bb"]]) {
			expect(() => cleanAnswers(bad, ["Q"]), JSON.stringify(bad))
				.toThrow();
		}
		expect(cleanAnswers(["x".repeat(500)], ["Q"])[0]!.answer)
			.toHaveLength(500);
		expect(cleanStaffNote(undefined))
			.toBeNull();
		expect(cleanStaffNote("  "))
			.toBeNull();
		expect(cleanStaffNote(" no "))
			.toBe("no");
		expect(() => cleanStaffNote("x".repeat(201)))
			.toThrow();
		expect(() => cleanStaffNote("a\nb"))
			.toThrow();
		expect(() => cleanStaffNote(5))
			.toThrow();
	});

	it("warns at start when linking is required and nobody can link", () => {
		const lines: string[] = [];
		const log = { warn: (line: string) => void lines.push(line) };
		process.env["LINK_FORM_ENABLED"] = "";
		process.env["REQUIRE_LINKED_TO_PAINT"] = "";
		expect(warnIfNobodyCanLink(log))
			.toBe(false);
		process.env["REQUIRE_LINKED_TO_PAINT"] = "true";
		expect(warnIfNobodyCanLink(log))
			.toBe(true);
		expect(lines[0])
			.toContain("REQUIRE_LINKED_TO_PAINT");
		process.env["LINK_FORM_ENABLED"] = "true";
		expect(warnIfNobodyCanLink(log))
			.toBe(false);
		process.env["LINK_FORM_ENABLED"] = "";
		process.env["SMTP_HOST"] = "smtp.example.test";
		expect(warnIfNobodyCanLink(log))
			.toBe(false);
		process.env["SMTP_HOST"] = "";
		process.env["BOT_API_KEY"] = "k";
		expect(warnIfNobodyCanLink(log))
			.toBe(false);
		expect(lines)
			.toHaveLength(1);
	});

	it("lists the ways to link that the server offers", () => {
		process.env["LINK_FORM_ENABLED"] = "";
		process.env["NODE_ENV"] = "production";
		expect(linkMethodsOffered())
			.toEqual({ email: false, discord: false, form: false });
		process.env["LINK_FORM_ENABLED"] = "1";
		process.env["SMTP_HOST"] = "smtp.example.test";
		expect(linkMethodsOffered())
			.toEqual({ email: true, discord: false, form: true });
	});
});

describe("link form: who may call what", () => {
	it("needs a session, and an admin for the admin routes", async () => {
		const anonymous = await agent();
		const player = await signedIn();
		const moderator = await staffAgent(UserRole.Moderator);
		const routes: [("get" | "post"), string, object?][] = [
			["get", "/admin/link-requests"],
			["get", "/admin/link-requests/pending-count"],
			["post", "/admin/link-requests/1/approve"],
			["post", "/admin/link-requests/1/decline", { note: "no" }],
			["post", "/admin/users/unlink-form", { userId: 1 }]
		];
		for (const [method, path, body] of [...routes, ["get", "/me/link-form"] as const, ["post", "/me/link-form", { answers: ["a"] }] as const]) {
			const res = await anonymous[method](path)
				.send(body);
			expect(res.status, path)
				.toBe(401);
		}
		for (const [method, path, body] of routes) {
			for (const caller of [player.agent, moderator.agent]) {
				const res = await caller[method](path)
					.send(body);
				expect(res.status, path)
					.toBe(403);
			}
		}
	});

	it("tells everyone the rule and the methods, without secrets", async () => {
		process.env["REQUIRE_LINKED_TO_PAINT"] = "true";
		const res = await (await agent()).get("/link/config");
		expect(res.status)
			.toBe(200);
		expect(res.body)
			.toEqual({ paintRequiresLink: true, socialRequiresLink: false, methods: { email: true, discord: false, form: true } });
	});
});

describe("link form: the player", () => {
	it("answers a clear disabled state and 404 on submit with the form off", async () => {
		process.env["LINK_FORM_ENABLED"] = "";
		const { agent: a, user } = await signedIn();
		const view = await a.get("/me/link-form");
		expect(view.status)
			.toBe(200);
		expect(view.body)
			.toMatchObject({ enabled: false, questions: [], linked: false, status: "none", request: null });
		const res = await send(a);
		expect(res.status)
			.toBe(404);
		expect(await prisma.linkRequest.count({ where: { userId: user.id } }))
			.toBe(0);
		const me = await a.get("/me");
		expect(me.body.linkForm)
			.toEqual({ enabled: false, status: "none" });
	});

	it("shows the questions and takes one request at a time", async () => {
		process.env["LINK_FORM_QUESTIONS"] = "Who are you?|Who invited you?";
		const { agent: a, user } = await signedIn();
		const view = await a.get("/me/link-form");
		expect(view.body)
			.toMatchObject({ enabled: true, questions: ["Who are you?", "Who invited you?"], maxAnswerLength: 500, linked: false, linkMethods: { email: false, discord: false, form: false }, status: "none", request: null, retryAt: null });

		expect((await send(a, ["only one"])).status)
			.toBe(400);
		const staff = liveProbe((await staffAgent(UserRole.Admin)).user.id, true);
		const res = await send(a, ["  Sam  ", "Alex\nfrom school"]);
		expect(res.status, res.text)
			.toBe(200);
		expect(res.body)
			.toMatchObject({ success: true, status: "pending", linked: false });
		expect(res.body.request.answers)
			.toEqual([{ question: "Who are you?", answer: "Sam" }, { question: "Who invited you?", answer: "Alex\nfrom school" }]);
		expect(res.body.request.staffNote)
			.toBeNull();
		await new Promise(resolve => setTimeout(resolve, 50));
		staff.close();
		expect(staff.chunks.join(""))
			.toContain("link-request");

		const again = await send(a, ["Sam", "Alex"]);
		expect(again.status)
			.toBe(409);
		expect(await prisma.linkRequest.count({ where: { userId: user.id } }))
			.toBe(1);
		const me = await a.get("/me");
		expect(me.body)
			.toMatchObject({ linked: false, linkMethods: { email: false, discord: false, form: false }, linkForm: { enabled: true, status: "pending" }, paintRequiresLink: false });
	});

	it("refuses bad answers", async () => {
		const { agent: a, user } = await signedIn();
		for (const answers of [null, "text", [], [""], ["  "], [7], ["x".repeat(501)], ["bad\u0000byte"], ["a", "b"]]) {
			const res = await send(a, answers);
			expect(res.status, JSON.stringify(answers))
				.toBe(400);
			expect(res.body.error)
				.toEqual(expect.any(String));
		}
		expect(await prisma.linkRequest.count({ where: { userId: user.id } }))
			.toBe(0);
		expect((await send(a, ["x".repeat(500)])).status)
			.toBe(200);
	});

	it("leaves one pending request when two arrive together", async () => {
		const { agent: a, user } = await signedIn();
		const results = await Promise.all([send(a), send(a), send(a)]);
		expect(results.map(res => res.status)
			.sort())
			.toEqual([200, 409, 409]);
		expect(await prisma.linkRequest.count({ where: { userId: user.id } }))
			.toBe(1);
	});

	it("refuses banned and timed-out accounts and accounts that are linked", async () => {
		const banned = await signedIn();
		await prisma.user.update({ where: { id: banned.user.id }, data: { banned: true } });
		expect((await send(banned.agent)).status)
			.toBe(403);
		const timedOut = await signedIn();
		await prisma.user.update({ where: { id: timedOut.user.id }, data: { timeoutUntil: new Date(Date.now() + HOUR_MS) } });
		expect((await send(timedOut.agent)).status)
			.toBe(403);
		const verified = await signedIn();
		await prisma.user.update({ where: { id: verified.user.id }, data: { emailVerified: true } });
		const res = await send(verified.agent);
		expect(res.status)
			.toBe(409);
		expect(await prisma.linkRequest.count({ where: { userId: { in: [banned.user.id, timedOut.user.id, verified.user.id] } } }))
			.toBe(0);
	});

	it("is rate limited per account", async () => {
		process.env["ENABLE_RATE_LIMIT"] = "true";
		try {
			const { agent: a } = await signedIn();
			const statuses: number[] = [];
			for (let i = 0; i < 6; i++) statuses.push((await send(a, [""])).status);
			expect(statuses)
				.toEqual([400, 400, 400, 400, 400, 429]);
		} finally {
			process.env["ENABLE_RATE_LIMIT"] = "false";
		}
	});
});

describe("link form: the admin", () => {
	it("lists requests with the player's facts, by status and page", async () => {
		await prisma.linkRequest.deleteMany();
		const admin = await staffAgent(UserRole.Admin);
		const first = await pendingRequest();
		await prisma.user.update({ where: { id: first.user.id }, data: { pixelsPainted: 42, nickname: "Sammy" } });
		const second = await pendingRequest();

		const list = await admin.agent.get("/admin/link-requests");
		expect(list.status)
			.toBe(200);
		expect(list.body)
			.toMatchObject({ page: 1, pageSize: 20, total: 2, pending: 2 });
		expect(list.body.requests.map((row: { id: number }) => row.id))
			.toEqual([first.requestId, second.requestId]);
		expect(list.body.requests[0])
			.toMatchObject({
				userId: first.user.id, name: "Sammy", username: first.user.name, pixelsPainted: 42, banned: false, formLinked: false,
				status: "pending", staffNote: null, decidedBy: null, decidedByName: null, decidedAt: null,
				answers: [{ question: DEFAULT_LINK_QUESTION, answer: "I am a friend of the owner" }]
			});
		expect(list.body.requests[0].accountCreatedAt)
			.toEqual(expect.any(String));
		// Nothing private of the player.
		const text = JSON.stringify(list.body);
		for (const word of ["email", "passwordHash", "lastIP", "registrationIP", "recovery"]) {
			expect(text, word).not.toContain(`"${word}`);
		}

		expect((await admin.agent.get("/admin/link-requests/pending-count")).body)
			.toEqual({ count: 2 });
		expect((await admin.agent.get("/admin/link-requests?status=approved")).body)
			.toMatchObject({ requests: [], total: 0, pending: 2 });
		expect((await admin.agent.get("/admin/link-requests?status=all&page=2")).body)
			.toMatchObject({ requests: [], total: 2, page: 2 });
		for (const query of ["status=nope", "page=0", "page=abc", "page=-1"]) {
			expect((await admin.agent.get(`/admin/link-requests?${query}`)).status, query)
				.toBe(400);
		}
	});

	it("approves: the account is linked, the player is told, the log has a row", async () => {
		const admin = await staffAgent(UserRole.Admin);
		const player = await pendingRequest();
		const live = liveProbe(player.user.id);
		const res = await admin.agent.post(`/admin/link-requests/${player.requestId}/approve`);
		expect(res.status, res.text)
			.toBe(200);
		expect(res.body)
			.toEqual({ success: true, userId: player.user.id });
		live.close();
		expect(live.chunks.join(""))
			.toContain("link");

		expect(await prisma.userLink.findUnique({ where: { userId: player.user.id } }))
			.toMatchObject({ method: "form" });
		const row = await prisma.linkRequest.findUniqueOrThrow({ where: { id: player.requestId } });
		expect(row)
			.toMatchObject({ status: "approved", decidedBy: admin.user.id, staffNote: null });
		expect(row.decidedAt)
			.toBeInstanceOf(Date);
		const sent = await notices(player.user.id);
		expect(sent.map(n => n.title))
			.toEqual([LINK_APPROVED_TITLE]);
		expect(await findLog("link-approve", { targetUserId: player.user.id, actorId: admin.user.id }))
			.not.toBeNull();

		const me = await player.agent.get("/me");
		expect(me.body)
			.toMatchObject({ linked: true, linkMethods: { email: false, discord: false, form: true }, linkForm: { enabled: true, status: "approved" } });
		const view = await player.agent.get("/me/link-form");
		expect(view.body)
			.toMatchObject({ linked: true, status: "approved", retryAt: null });
		// The player never learns who decided.
		expect(JSON.stringify(view.body)).not.toContain("decidedBy");
		expect(JSON.stringify(me.body)).not.toContain("decidedBy");

		// Decided once.
		expect((await admin.agent.post(`/admin/link-requests/${player.requestId}/approve`)).status)
			.toBe(409);
		expect((await admin.agent.post(`/admin/link-requests/${player.requestId}/decline`)
			.send({ note: "late" })).status)
			.toBe(409);
		expect((await send(player.agent)).status)
			.toBe(409);
		const listed = await admin.agent.get("/admin/link-requests?status=approved");
		expect(listed.body.requests.find((r: { id: number }) => r.id === player.requestId))
			.toMatchObject({ formLinked: true, decidedBy: admin.user.id, decidedByName: admin.user.name });
	});

	it("declines with a note the player sees, and a new request waits 24 hours", async () => {
		const admin = await staffAgent(UserRole.Admin);
		const player = await pendingRequest();
		for (const note of ["x".repeat(201), "two\nlines", 5]) {
			expect((await admin.agent.post(`/admin/link-requests/${player.requestId}/decline`)
				.send({ note })).status)
				.toBe(400);
		}
		const res = await admin.agent.post(`/admin/link-requests/${player.requestId}/decline`)
			.send({ note: "  Tell us who invited you  " });
		expect(res.status, res.text)
			.toBe(200);
		expect(await prisma.userLink.count({ where: { userId: player.user.id } }))
			.toBe(0);
		const sent = await notices(player.user.id);
		expect(sent.map(n => n.title))
			.toEqual([LINK_DECLINED_TITLE]);
		expect(sent[0]!.message)
			.toContain("Tell us who invited you");
		expect(await findLog("link-decline", { targetUserId: player.user.id, actorId: admin.user.id }))
			.not.toBeNull();

		const view = await player.agent.get("/me/link-form");
		expect(view.body)
			.toMatchObject({ linked: false, status: "declined", request: { status: "declined", staffNote: "Tell us who invited you" } });
		expect(new Date(view.body.retryAt)
			.getTime())
			.toBeGreaterThan(Date.now() + 23 * HOUR_MS);
		const early = await send(player.agent);
		expect(early.status)
			.toBe(409);
		expect(early.body.retryAt)
			.toBe(view.body.retryAt);

		await prisma.linkRequest.update({ where: { id: player.requestId }, data: { decidedAt: new Date(Date.now() - 25 * HOUR_MS) } });
		expect((await player.agent.get("/me/link-form")).body.retryAt)
			.toBeNull();
		expect((await send(player.agent)).status)
			.toBe(200);
		expect(await prisma.linkRequest.count({ where: { userId: player.user.id } }))
			.toBe(2);
	});

	it("declines without a note", async () => {
		const admin = await staffAgent(UserRole.Admin);
		const player = await pendingRequest();
		expect((await admin.agent.post(`/admin/link-requests/${player.requestId}/decline`)).status)
			.toBe(200);
		expect((await prisma.linkRequest.findUniqueOrThrow({ where: { id: player.requestId } })).staffNote)
			.toBeNull();
	});

	it("lets one of two admins decide", async () => {
		const one = await staffAgent(UserRole.Admin);
		const two = await staffAgent(UserRole.Admin);
		const player = await pendingRequest();
		const results = await Promise.all([
			one.agent.post(`/admin/link-requests/${player.requestId}/approve`),
			two.agent.post(`/admin/link-requests/${player.requestId}/decline`)
		]);
		expect(results.map(res => res.status)
			.sort())
			.toEqual([200, 409]);
		expect(await notices(player.user.id))
			.toHaveLength(1);
	});

	it("answers 404 and 400 for unknown and bad ids", async () => {
		const admin = await staffAgent(UserRole.Admin);
		expect((await admin.agent.post("/admin/link-requests/999999/approve")).status)
			.toBe(404);
		expect((await admin.agent.post("/admin/link-requests/abc/decline")).status)
			.toBe(400);
		expect((await admin.agent.post("/admin/users/unlink-form")
			.send({ userId: "x" })).status)
			.toBe(400);
		expect((await admin.agent.post("/admin/users/unlink-form")
			.send({ userId: 999_999 })).status)
			.toBe(404);
	});

	it("removes a form link: the account is unlinked and may ask again", async () => {
		const admin = await staffAgent(UserRole.Admin);
		const player = await pendingRequest();
		await admin.agent.post(`/admin/link-requests/${player.requestId}/approve`);
		const res = await admin.agent.post("/admin/users/unlink-form")
			.send({ userId: player.user.id });
		expect(res.status, res.text)
			.toBe(200);
		expect(await prisma.userLink.count({ where: { userId: player.user.id } }))
			.toBe(0);
		expect((await notices(player.user.id)).map(n => n.title))
			.toEqual([LINK_APPROVED_TITLE, LINK_REMOVED_TITLE]);
		expect(await findLog("link-remove", { targetUserId: player.user.id, actorId: admin.user.id }))
			.not.toBeNull();
		const me = await player.agent.get("/me");
		expect(me.body)
			.toMatchObject({ linked: false, linkForm: { status: "none" } });
		expect((await admin.agent.post("/admin/users/unlink-form")
			.send({ userId: player.user.id })).status)
			.toBe(404);
		expect((await send(player.agent)).status)
			.toBe(200);
	});
});

describe("link form: privacy and deletion", () => {
	it("shows the answers to the owner and to admins only", async () => {
		const player = await signedIn();
		const secret = "my-very-private-answer";
		expect((await send(player.agent, [secret])).status)
			.toBe(200);
		const other = await signedIn();
		const moderator = await staffAgent(UserRole.Moderator);
		for (const caller of [other.agent, moderator.agent, await agent()]) {
			for (const path of ["/me", "/me/link-form", `/users/${player.user.id}`, "/link/config", "/admin/link-requests", `/admin/users?id=${player.user.id}`]) {
				const res = await caller.get(path);
				expect(res.text, path).not.toContain(secret);
			}
		}
		expect((await player.agent.get("/me/link-form")).text)
			.toContain(secret);
		// The profile carries the status, not the answers.
		expect((await player.agent.get("/me")).text).not.toContain(secret);
	});

	it("deletes the requests and the link with the account", async () => {
		const admin = await staffAgent(UserRole.Admin);
		const player = await pendingRequest();
		await admin.agent.post(`/admin/link-requests/${player.requestId}/approve`);
		expect(await prisma.userLink.count({ where: { userId: player.user.id } }))
			.toBe(1);
		const res = await player.agent.delete("/me")
			.send({ password: player.user.password, confirmText: player.user.name });
		expect(res.status, res.text)
			.toBe(200);
		expect(await prisma.linkRequest.count({ where: { userId: player.user.id } }))
			.toBe(0);
		expect(await prisma.userLink.count({ where: { userId: player.user.id } }))
			.toBe(0);
	});
});

describe("REQUIRE_LINKED_TO_PAINT", () => {
	const paintOne = (a: TestAgent) => paint(a, nextTile(), [5], [1, 1]);
	const LINK_REQUIRED = { error: "Link your account to paint on this server.", code: "link_required", status: 403 };

	it("is off by default: an unlinked account paints", async () => {
		const { agent: a } = await createPainter();
		const res = await paintOne(a);
		expect(res.status, res.text)
			.toBe(200);
		expect((await a.get("/me")).body.paintRequiresLink)
			.toBe(false);
	});

	it("refuses an unlinked account with a code and paints nothing", async () => {
		process.env["REQUIRE_LINKED_TO_PAINT"] = "true";
		const { agent: a, user } = await createPainter();
		const res = await paintOne(a);
		expect(res.status)
			.toBe(403);
		expect(res.body)
			.toEqual(LINK_REQUIRED);
		const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(after.pixelsPainted)
			.toBe(0);
		expect(after.currentCharges)
			.toBe(user.currentCharges);
		expect((await a.get("/me")).body)
			.toMatchObject({ paintRequiresLink: true, linked: false });
	});

	it("lets email, Discord and form linked accounts paint", async () => {
		process.env["REQUIRE_LINKED_TO_PAINT"] = "true";
		const email = await createPainter();
		await prisma.user.update({ where: { id: email.user.id }, data: { emailVerified: true } });
		expect((await paintOne(email.agent)).status)
			.toBe(200);

		const discord = await createPainter();
		await prisma.user.update({ where: { id: discord.user.id }, data: { discordUserId: `9${discord.user.id}` } });
		expect((await paintOne(discord.agent)).status)
			.toBe(200);

		const form = await createPainter();
		expect((await paintOne(form.agent)).status)
			.toBe(403);
		await prisma.userLink.create({ data: { userId: form.user.id } });
		expect((await paintOne(form.agent)).status)
			.toBe(200);
		// Revoked: refused again.
		await prisma.userLink.delete({ where: { userId: form.user.id } });
		expect((await paintOne(form.agent)).body)
			.toEqual(LINK_REQUIRED);
	});

	it("exempts staff", async () => {
		process.env["REQUIRE_LINKED_TO_PAINT"] = "true";
		for (const role of [UserRole.Moderator, UserRole.Admin]) {
			const staff = await createPainter({ role });
			const res = await paintOne(staff.agent);
			expect(res.status, `${role} ${res.text}`)
				.toBe(200);
		}
	});

	it("answers the suspension before the link rule", async () => {
		process.env["REQUIRE_LINKED_TO_PAINT"] = "true";
		const banned = await createPainter();
		await prisma.user.update({ where: { id: banned.user.id }, data: { banned: true } });
		expect((await paintOne(banned.agent)).status)
			.toBe(451);
	});
});

describe("username and password changes", () => {
	it("accept a form link like a verified email", async () => {
		const player = await signedIn();
		const change = () => player.agent.post("/me/password")
			.send({ currentPassword: player.user.password, newPassword: "another-pass-1234" });
		expect((await change()).status)
			.toBe(403);
		await prisma.userLink.create({ data: { userId: player.user.id } });
		expect((await change()).status)
			.toBe(200);
	});
});
