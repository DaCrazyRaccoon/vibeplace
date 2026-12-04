import { createServer, type AddressInfo, type Server } from "node:net";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
	process.env["EMAIL_ENCRYPTION_KEY"] = "test-email-key-0123456789abcdef";
});

import {
	encryptEmail,
	hashEmail,
	sendEmailVerification,
	sendPasswordReset,
	sendRecoveryCodeCopy,
	sendSelfServeReset
} from "../../src/services/account-security.js";
import { discordBot } from "../../src/discord/bot.js";
import { UserRole } from "../../src/types/index.js";
import { createUser, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { uniqueEmail } from "./helpers.js";

interface SmtpSink {
	readonly port: number;
	readonly messages: string[];
	readonly commands: string[];
	close(): Promise<void>;
}

/**
 * The smallest SMTP server nodemailer will talk to. The three mail paths of
 * account-security have no other coverage — every other test takes the
 * "SMTP not configured" branch — so this is what proves the transport still
 * works after a nodemailer upgrade (Batch 8, DEP-3).
 */
async function startSmtpSink(): Promise<SmtpSink> {
	const messages: string[] = [];
	const commands: string[] = [];
	const server: Server = createServer(socket => {
		let buffered = "";
		let body: string | null = null;
		socket.write("220 sink.test ESMTP\r\n");
		socket.on("error", () => {
			// A client that drops the connection must not fail the test run.
		});
		socket.on("data", chunk => {
			buffered += chunk.toString("utf8");
			let at = buffered.indexOf("\r\n");
			while (at !== -1) {
				const line = buffered.slice(0, at);
				buffered = buffered.slice(at + 2);
				if (body !== null) {
					if (line === ".") {
						messages.push(body);
						body = null;
						socket.write("250 2.0.0 Ok: queued\r\n");
					} else {
						// Dot-stuffing: a body line starting with "." travels doubled.
						body += `${line.startsWith("..") ? line.slice(1) : line}\n`;
					}
				} else {
					commands.push(line);
					const verb = line.slice(0, 4).toUpperCase();
					if (verb === "EHLO" || verb === "HELO") {
						socket.write("250-sink.test\r\n250 8BITMIME\r\n");
					} else if (verb === "DATA") {
						body = "";
						socket.write("354 End data with <CR><LF>.<CR><LF>\r\n");
					} else if (verb === "QUIT") {
						socket.write("221 2.0.0 Bye\r\n");
						socket.end();
					} else {
						socket.write("250 2.0.0 Ok\r\n");
					}
				}
				at = buffered.indexOf("\r\n");
			}
		});
	});
	await new Promise<void>(resolve => {
		server.listen(0, "127.0.0.1", resolve);
	});
	return {
		port: (server.address() as AddressInfo).port,
		messages,
		commands,
		close: () => new Promise<void>(resolve => {
			server.close(() => {
				resolve();
			});
		})
	};
}

/** Undoes the transfer encoding nodemailer chose for the text part. */
function decodeMessage(raw: string): string {
	const split = raw.indexOf("\n\n");
	if (split === -1) return raw;
	const headers = raw.slice(0, split);
	const body = raw.slice(split + 2);
	if (/content-transfer-encoding:\s*base64/i.test(headers)) {
		return Buffer.from(body.replaceAll("\n", ""), "base64").toString("utf8");
	}
	// Quoted-printable: soft line breaks first, then the escaped octets.
	return body
		.replaceAll("=\n", "")
		.replaceAll(/=([\dA-Fa-f]{2})/g, (_match, hex: string) =>
			String.fromCodePoint(Number.parseInt(hex, 16)));
}

function subjectOf(raw: string): string {
	return /^subject:\s*(.*)$/im.exec(raw)?.[1]?.trim() ?? "";
}

async function verifiedUser() {
	const user = await createUser();
	const email = uniqueEmail();
	await prisma.user.update({
		where: { id: user.id },
		data: { email: encryptEmail(email), emailHash: hashEmail(email), emailVerified: true }
	});
	return { user, email };
}

describe("SMTP delivery (nodemailer transport)", () => {
	let sink: SmtpSink;

	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		sink = await startSmtpSink();
		// getMailer() reads these on its first call, so they are set before
		// the first send rather than at import time.
		process.env["SMTP_HOST"] = "127.0.0.1";
		process.env["SMTP_PORT"] = String(sink.port);
		process.env["SMTP_SECURE"] = "0";
		process.env["SMTP_FROM"] = "openplace <no-reply@sink.test>";
	});

	afterAll(async () => {
		delete process.env["SMTP_HOST"];
		delete process.env["SMTP_PORT"];
		delete process.env["SMTP_SECURE"];
		delete process.env["SMTP_FROM"];
		await sink.close();
	});

	it("sends the self-service reset link to the verified address", async () => {
		const { user, email } = await verifiedUser();
		const before = sink.messages.length;

		expect(await sendSelfServeReset(prisma, user.id)).toBe(true);

		expect(sink.messages).toHaveLength(before + 1);
		const raw = sink.messages.at(-1)!;
		const token = await prisma.passwordResetToken.findFirstOrThrow({ where: { userId: user.id } });
		expect(subjectOf(raw)).toBe("Reset your openplace password");
		expect(raw).toContain("From: openplace <no-reply@sink.test>");
		expect(decodeMessage(raw)).toContain(`/login/set-password?token=${token.id}`);
		// The mail states the login name: that is how a forgotten username is recovered.
		expect(decodeMessage(raw)).toContain(`Username: ${user.name}`);
		expect(sink.commands.some(line => line.toUpperCase().startsWith("RCPT TO:") && line.includes(email)))
			.toBe(true);
	});

	it("a verified address wins over a linked Discord when SMTP can send: an email, no DM (Batch 4, B-12)", async () => {
		const { user } = await verifiedUser();
		await prisma.user.update({ where: { id: user.id }, data: { discordUserId: `${process.pid}9${user.id}` } });
		const configured = vi.spyOn(discordBot, "isConfigured", "get").mockReturnValue(true);
		const sendDM = vi.spyOn(discordBot, "sendDM").mockResolvedValue(true);
		const before = sink.messages.length;
		try {
			expect(await sendSelfServeReset(prisma, user.id)).toBe(true);
			expect(sink.messages).toHaveLength(before + 1);
			expect(subjectOf(sink.messages.at(-1)!)).toBe("Reset your openplace password");
			expect(sendDM).not.toHaveBeenCalled();
		} finally {
			configured.mockRestore();
			sendDM.mockRestore();
		}
	});

	it("the admin-initiated reset reports delivery by email", async () => {
		const { user } = await verifiedUser();
		const admin = await createUser({ role: UserRole.Admin });
		const before = sink.messages.length;

		expect(await sendPasswordReset(prisma, user.id, admin.id)).toEqual({ delivery: "email" });

		expect(sink.messages).toHaveLength(before + 1);
		expect(subjectOf(sink.messages.at(-1)!)).toBe("Reset your openplace password");
		// The link went to the inbox, so no in-app notification carries it.
		expect(await prisma.notification.count({ where: { userId: user.id } })).toBe(0);
	});

	it("the verification link goes to the address, not to an in-app notification", async () => {
		const user = await createUser();
		const email = uniqueEmail();
		await prisma.user.update({
			where: { id: user.id },
			data: { email: encryptEmail(email), emailHash: hashEmail(email), emailVerified: false }
		});
		const before = sink.messages.length;

		expect(await sendEmailVerification(prisma, user.id)).toEqual({ delivery: "email" });

		expect(sink.messages).toHaveLength(before + 1);
		const raw = sink.messages.at(-1)!;
		const token = await prisma.emailVerificationToken.findFirstOrThrow({ where: { userId: user.id } });
		expect(subjectOf(raw)).toBe("Verify your openplace email address");
		expect(decodeMessage(raw)).toContain(`/verify-email?token=${token.id}`);
		expect(await prisma.notification.count({ where: { userId: user.id } })).toBe(0);
	});

	it("mails the recovery-code copy with its warning", async () => {
		const { user } = await verifiedUser();
		await prisma.user.update({
			where: { id: user.id },
			data: { recoveryCodeEnc: encryptEmail("ABCD-EFGH-JKMN-PQRS") }
		});
		const before = sink.messages.length;

		await sendRecoveryCodeCopy(prisma, user.id);

		expect(sink.messages).toHaveLength(before + 1);
		const text = decodeMessage(sink.messages.at(-1)!);
		expect(subjectOf(sink.messages.at(-1)!)).toBe("Your openplace account recovery code");
		// encryptEmail lower-cases; the service upper-cases the code back.
		expect(text).toContain("ABCD-EFGH-JKMN-PQRS");
		expect(text).toContain("NEVER share it with anyone");
	});
});
