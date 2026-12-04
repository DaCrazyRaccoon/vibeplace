import { beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
	process.env["EMAIL_ENCRYPTION_KEY"] = "test-email-key-0123456789abcdef";
});

import bcrypt from "bcryptjs";
import { agent } from "../helpers/app.js";
import { ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { generateRecoveryCode, normalizeRecoveryCode } from "../../src/utils/recovery-code.js";
import { UserRole } from "../../src/types/index.js";
import { RECOVERY_ALPHABET, RECOVERY_CODE_RE, eventually, loggedIn } from "./helpers.js";

describe("generateRecoveryCode / normalizeRecoveryCode", () => {
	it("emits XXXX-XXXX-XXXX-XXXX from an alphabet without 0/O/1/I/L", () => {
		for (let i = 0; i < 200; i++) {
			const code = generateRecoveryCode();
			expect(code).toMatch(RECOVERY_CODE_RE);
			for (const char of code.replaceAll("-", "")) expect(RECOVERY_ALPHABET).toContain(char);
		}
		expect(RECOVERY_ALPHABET).not.toMatch(/[01ILO]/);
	});

	it("does not repeat itself", () => {
		const codes = new Set<string>();
		for (let i = 0; i < 200; i++) codes.add(generateRecoveryCode());
		expect(codes.size).toBe(200);
	});

	it("normalizeRecoveryCode upper-cases and strips every non-alphanumeric character", () => {
		expect(normalizeRecoveryCode("abcd-efgh-jkmn-pqrs")).toBe("ABCDEFGHJKMNPQRS");
		expect(normalizeRecoveryCode(" ab cd / ef_gh.jk-mn:pq rs ")).toBe("ABCDEFGHJKMNPQRS");
		expect(normalizeRecoveryCode("")).toBe("");
		expect(normalizeRecoveryCode(generateRecoveryCode())).toHaveLength(16);
	});

	it("normalizeRecoveryCode does not substitute look-alike glyphs: 0/1/O/I/L pass through unchanged (they never occur in real codes)", () => {
		expect(normalizeRecoveryCode("0O1I-lL")).toBe("0O1ILL");
	});
});

describe("POST /admin/users/verify-recovery-code", () => {
	const CODE = "ABCD-EFGH-JKMN-PQRS";
	let admin: Awaited<ReturnType<typeof loggedIn>>;
	let holder: { id: number };
	let codeless: { id: number };

	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
		admin = await loggedIn({ role: UserRole.Admin });
		holder = (await loggedIn()).user;
		await prisma.user.update({ where: { id: holder.id }, data: { recoveryCodeHash: await bcrypt.hash(normalizeRecoveryCode(CODE), 4) } });
		codeless = (await loggedIn()).user;
	});

	it("401 without a session", async () => {
		const res = await (await agent()).post("/admin/users/verify-recovery-code")
			.send({ userId: holder.id, code: CODE });
		expect(res.status).toBe(401);
	});

	it("403 for players and moderators", async () => {
		for (const role of [UserRole.User, UserRole.Moderator]) {
			const { agent: a } = await loggedIn({ role });
			const res = await a.post("/admin/users/verify-recovery-code")
				.send({ userId: holder.id, code: CODE });
			expect(res.status).toBe(403);
			expect(res.body).toEqual({ error: "Forbidden", status: 403 });
		}
	});

	it("400 'Bad Request' unless userId is a positive integer and code a non-blank string", async () => {
		const bodies = [
			{},
			{ code: CODE },
			{ userId: holder.id },
			// A numeric string is an id since Batch 4 (B-27: the same forms as the older admin routes).
			{ userId: "holder", code: CODE },
			{ userId: 0, code: CODE },
			{ userId: -1, code: CODE },
			{ userId: "-1.5", code: CODE },
			{ userId: holder.id, code: "" },
			{ userId: holder.id, code: "   " },
			{ userId: holder.id, code: 1234 }
		];
		for (const body of bodies) {
			const res = await admin.agent.post("/admin/users/verify-recovery-code")
				.send(body);
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "Bad Request", status: 400 });
		}
	});

	it("404 for an unknown user, also when the id is a numeric string (Batch 4, B-27)", async () => {
		for (const userId of [99_999_999, "99999999"]) {
			const res = await admin.agent.post("/admin/users/verify-recovery-code")
				.send({ userId, code: CODE });
			expect(res.status).toBe(404);
			expect(res.body).toEqual({ error: "User not found", status: 404 });
		}
	});

	it("matches the stored hash regardless of case, dashes and spaces; a wrong code does not match", async () => {
		for (const code of [CODE, CODE.toLowerCase(), "ABCDEFGHJKMNPQRS", "abcd efgh jkmn pqrs", " abcd-efgh-jkmn-pqrs "]) {
			const res = await admin.agent.post("/admin/users/verify-recovery-code")
				.send({ userId: holder.id, code });
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ match: true, hasCode: true });
		}
		const wrong = await admin.agent.post("/admin/users/verify-recovery-code")
			.send({ userId: holder.id, code: "ABCD-EFGH-JKMN-PQRT" });
		expect(wrong.body).toEqual({ match: false, hasCode: true });
	});

	it("reports hasCode false (and no match) for an account without a stored hash", async () => {
		const res = await admin.agent.post("/admin/users/verify-recovery-code")
			.send({ userId: codeless.id, code: CODE });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ match: false, hasCode: false });
	});

	it("audit-logs every check with the outcome", async () => {
		await admin.agent.post("/admin/users/verify-recovery-code")
			.send({ userId: codeless.id, code: "ZZZZ" });
		const log = await eventually(async () => {
			const row = await prisma.moderationLog.findFirst({
				where: { action: "recovery-code-check", targetUserId: codeless.id },
				orderBy: { id: "desc" }
			});
			expect(row).not.toBeNull();
			return row!;
		});
		expect(log.actorId).toBe(admin.user.id);
		expect(JSON.parse(log.details)).toEqual({ match: false, hasCode: false });
		const matched = await eventually(async () => {
			const rows = await prisma.moderationLog.findMany({ where: { action: "recovery-code-check", targetUserId: holder.id } });
			expect(rows.length).toBeGreaterThanOrEqual(6);
			return rows;
		});
		expect(matched.map(row => JSON.parse(row.details))).toContainEqual({ match: true, hasCode: true });
		expect(matched.map(row => JSON.parse(row.details))).toContainEqual({ match: false, hasCode: true });
	});
});
