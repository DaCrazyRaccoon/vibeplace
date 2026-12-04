import { PrismaClient } from "@prisma/client";

/**
 * Drop expired Session rows and expired reset / verification tokens
 * (audit B2-8/D2). Expired rows were refused but never removed, so the
 * tables only ever grew. Called on boot and hourly (see index.ts).
 */
export async function purgeExpiredSessions(prisma: PrismaClient): Promise<{ sessions: number; resetTokens: number; verificationTokens: number }> {
	const now = new Date();
	const [sessions, resetTokens, verificationTokens] = await Promise.all([
		prisma.session.deleteMany({ where: { expiresAt: { lt: now } } }),
		prisma.passwordResetToken.deleteMany({ where: { expiresAt: { lt: now } } }),
		prisma.emailVerificationToken.deleteMany({ where: { expiresAt: { lt: now } } })
	]);
	const result = { sessions: sessions.count, resetTokens: resetTokens.count, verificationTokens: verificationTokens.count };
	if (result.sessions + result.resetTokens + result.verificationTokens > 0) {
		console.log(`[SessionCleanup] removed ${result.sessions} expired session(s), ${result.resetTokens} reset token(s), ${result.verificationTokens} verification token(s)`);
	}
	return result;
}
