import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
	process.env["EMAIL_ENCRYPTION_KEY"] = "test-email-key-0123456789abcdef";
});

const { createTransport, sendMail } = vi.hoisted(() => {
	const sendMail = vi.fn(async () => ({ messageId: "test" }));
	const createTransport = vi.fn(() => ({ sendMail }));
	return { createTransport, sendMail };
});

// account-security.ts loads nodemailer with a dynamic import on the first send.
vi.mock("nodemailer", () => ({ default: { createTransport }, createTransport }));

import { encryptEmail, hashEmail, sendPasswordReset } from "../../src/services/account-security.js";
import { createUser, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { uniqueEmail } from "./helpers.js";

async function verifiedUser() {
	const user = await createUser();
	const email = uniqueEmail();
	await prisma.user.update({
		where: { id: user.id },
		data: { email: encryptEmail(email), emailHash: hashEmail(email), emailVerified: true }
	});
	return user;
}

describe("getMailer after a failed setup (Batch 4, B-36)", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		process.env["SMTP_HOST"] = "127.0.0.1";
	});

	afterAll(() => {
		delete process.env["SMTP_HOST"];
	});

	it("a failed transport setup is not kept: the next send tries again, and a working transport is then reused", async () => {
		const actor = await createUser();
		createTransport.mockImplementationOnce(() => {
			throw new Error("broken SMTP setup");
		});
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			// The first send fails; outside production the admin reset falls back to a notification.
			expect(await sendPasswordReset(prisma, (await verifiedUser()).id, actor.id)).toEqual({ delivery: "notification" });
			expect(sendMail).not.toHaveBeenCalled();
			expect(errors).toHaveBeenCalledWith("[AccountSecurity] reset email send failed:", expect.any(Error));

			// Before the fix the rejected setup was cached and every later send failed until a restart.
			expect(await sendPasswordReset(prisma, (await verifiedUser()).id, actor.id)).toEqual({ delivery: "email" });
			expect(await sendPasswordReset(prisma, (await verifiedUser()).id, actor.id)).toEqual({ delivery: "email" });
			expect(createTransport).toHaveBeenCalledTimes(2);
			expect(sendMail).toHaveBeenCalledTimes(2);
		} finally {
			errors.mockRestore();
		}
	});
});
