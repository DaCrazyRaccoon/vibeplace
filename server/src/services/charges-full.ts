import { Prisma } from "@prisma/client";
import { prisma } from "../config/database.js";
import { accountCooldownMs, BOOST_FLOOR_MS, currentQuietFactor, verifiedCooldownCapMs } from "../config/cooldown.js";
import { UserRole } from "../types/index.js";
import { calculateChargeRecharge } from "../utils/charges.js";
import { botLinkEnabled } from "./bot-link.js";
import { effectiveCooldownMs } from "./game-event.js";
import { hasLiveStream } from "./live.js";

/**
 * The opt-in "charges are full" Discord DM. The site only keeps the switch
 * (User.chargesFullDm) and says who is due; the outside bot sends the DM
 * (POST /bot/charges-full/claim, see protocol-spa-patch.md "Discord bot").
 */

export const CLAIM_DEFAULT_LIMIT = 50;
export const CLAIM_MAX_LIMIT = 200;
/** Most candidate rows one claim reads; players with an open stream are dropped after the read. */
const CLAIM_SCAN = 1000;

export type SwitchResult = "ok" | "not-configured" | "not-linked";

/**
 * Turns the DM on or off. On needs the outside-bot link feature and a linked
 * Discord account. A player whose charges are full at that moment is stamped
 * (chargesFullNotifiedAt), so their first DM comes after they next spend
 * charges; anyone still refilling gets the DM for the refill under way.
 */
export async function setChargesFullDm(userId: number, enabled: boolean): Promise<SwitchResult> {
	if (!enabled) {
		await prisma.user.updateMany({ where: { id: userId, chargesFullDm: true }, data: { chargesFullDm: false } });
		return "ok";
	}
	if (!botLinkEnabled()) return "not-configured";
	const user = await prisma.user.findUnique({
		where: { id: userId },
		select: {
			discordUserId: true,
			chargesFullDm: true,
			emailVerified: true,
			currentCharges: true,
			maxCharges: true,
			chargesCooldownMs: true,
			chargesLastUpdatedAt: true,
			banned: true,
			timeoutUntil: true
		}
	});
	if (!user?.discordUserId) return "not-linked";
	if (!user.chargesFullDm) {
		const cooldownMs = await effectiveCooldownMs(prisma, accountCooldownMs(user.chargesCooldownMs, user.emailVerified, true));
		const full = calculateChargeRecharge(user.currentCharges, user.maxCharges, user.chargesLastUpdatedAt, cooldownMs, user) >= user.maxCharges;
		// The link is tested again in the write: an unlink may have run in between.
		const changed = await prisma.user.updateMany({
			where: { id: userId, discordUserId: { not: null } },
			data: { chargesFullDm: true, chargesFullNotifiedAt: full ? new Date() : null }
		});
		if (changed.count === 0) return "not-linked";
	}
	return "ok";
}

export interface ChargesFullPlayer {
	userId: number;
	discordUserId: string;
	name: string;
	charges: number;
	maxCharges: number;
}

interface Candidate {
	id: number;
	name: string;
	nickname: string | null;
	discordUserId: string;
	currentCharges: number;
	maxCharges: number;
	chargesCooldownMs: number;
	emailVerified: boolean | number;
	chargesLastUpdatedAt: Date;
	chargesFullNotifiedAt: Date | null;
	timeoutUntil: Date;
}

/**
 * The players to DM now; each one is marked as notified before it is returned,
 * so nobody is returned twice for one refill.
 *
 * "Spent charges since the last DM, and refilled": a paint (and a store paint
 * refill) is the only write of currentCharges, and it always sets
 * chargesLastUpdatedAt to that moment; the recharge itself is never stored.
 * So a player is due when
 *   - chargesLastUpdatedAt > chargesFullNotifiedAt: they painted after the
 *     last DM (or after they turned the switch on with full charges); no
 *     stamp at all means the switch went on during a refill,
 *   - the stored currentCharges is below maxCharges: that paint left them
 *     short of full (not a paint from a bought surplus), and
 *   - the server's charge formula says they are full now.
 * Raising maxCharges in the store does not touch chargesLastUpdatedAt, so it
 * gives no DM by itself; the next paint does.
 *
 * Cost: one SELECT over the opted-in rows only (index User_chargesFullDm_idx;
 * the switch is off by default, so that is a small part of the table), with
 * the charge maths in the WHERE, then one primary-key UPDATE per returned
 * player (at most 200).
 */
export async function claimChargesFull(limit: number): Promise<ChargesFullPlayer[]> {
	const now = new Date();
	// The event part of the cooldown, as the paint transaction reads it.
	const cap = await effectiveCooldownMs(prisma, Number.POSITIVE_INFINITY);
	// Every row read here has Discord linked; a verified email can make it faster still (config/cooldown.ts).
	const linkedCap = Math.min(cap, verifiedCooldownCapMs(false, true));
	const emailCap = Math.min(cap, verifiedCooldownCapMs(true, true));
	const capSql = (value: number) => (Number.isFinite(value) ? Prisma.sql`LEAST(chargesCooldownMs, ${value})` : Prisma.sql`chargesCooldownMs`);
	const plain = Prisma.sql`(CASE WHEN emailVerified THEN ${capSql(emailCap)} ELSE ${capSql(linkedCap)} END)`;
	// The quiet-server boost, as boostedCooldownMs applies it (the streak
	// boost is left out here: such a player's DM comes a little late).
	const quiet = currentQuietFactor();
	const cooldown = quiet < 1 && Number.isFinite(cap) === false
		? Prisma.sql`GREATEST(LEAST(${plain}, ${BOOST_FLOOR_MS}), ${plain} * ${quiet})`
		: plain;
	const blocked = [UserRole.Deleted, UserRole.Disabled] as string[];

	// The fullness test here only narrows the read; calculateChargeRecharge decides below.
	const rows = await prisma.$queryRaw<Candidate[]>(Prisma.sql`
		SELECT id, name, nickname, discordUserId, emailVerified, currentCharges, maxCharges, chargesCooldownMs, chargesLastUpdatedAt, chargesFullNotifiedAt, timeoutUntil
		FROM User
		WHERE chargesFullDm = true
			AND discordUserId IS NOT NULL
			AND banned = false
			AND role NOT IN (${Prisma.join(blocked)})
			AND timeoutUntil <= ${now}
			AND currentCharges < maxCharges
			AND (chargesFullNotifiedAt IS NULL OR chargesLastUpdatedAt > chargesFullNotifiedAt)
			AND currentCharges + TIMESTAMPDIFF(MICROSECOND, chargesLastUpdatedAt, ${now}) / 1000 / ${cooldown} >= maxCharges
		ORDER BY id
		LIMIT ${Prisma.raw(String(CLAIM_SCAN))}
	`);

	const players: ChargesFullPlayer[] = [];
	for (const row of rows) {
		if (players.length >= limit) break;
		// On the site right now: the charge bar there already shows it. Not
		// marked, so the DM still comes when they leave with full charges.
		if (hasLiveStream(row.id)) continue;
		const cooldownMs = Math.min(cap, accountCooldownMs(row.chargesCooldownMs, Boolean(Number(row.emailVerified)), true));
		const charges = calculateChargeRecharge(row.currentCharges, row.maxCharges, row.chargesLastUpdatedAt, cooldownMs, { banned: false, timeoutUntil: row.timeoutUntil });
		if (charges < row.maxCharges) continue;
		// Marked only when the row is as it was read: a paint, an unlink, the
		// switch or a parallel claim in between drops the player from this answer.
		const marked = await prisma.user.updateMany({
			where: {
				id: row.id,
				chargesFullDm: true,
				discordUserId: row.discordUserId,
				chargesLastUpdatedAt: row.chargesLastUpdatedAt,
				chargesFullNotifiedAt: row.chargesFullNotifiedAt
			},
			data: { chargesFullNotifiedAt: new Date() }
		});
		if (marked.count !== 1) continue;
		players.push({
			userId: row.id,
			discordUserId: row.discordUserId,
			name: row.nickname || row.name,
			charges: Math.floor(charges),
			maxCharges: Math.floor(row.maxCharges)
		});
	}
	return players;
}
