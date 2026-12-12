import bcrypt from "bcryptjs";
import { resetBadgeCache } from "../../src/services/badges.js";
import { prisma } from "../../src/config/database.js";
import { loadPalette } from "../../src/utils/colors.js";
import { UserRole } from "../../src/types/index.js";
import { assertTestDatabase } from "./test-db.js";

export { prisma };

/**
 * Every table except the migration bookkeeping, for a clean slate per test file.
 * Asks the server which database the connection really uses and refuses
 * anything that is not a test database (audit T-1).
 */
export async function resetDb(): Promise<void> {
	// The kept top painter is an id of the old rows.
	resetBadgeCache();
	const [current] = await prisma.$queryRaw<{ name: string | null }[]>`SELECT DATABASE() AS name`;
	assertTestDatabase(current?.name ?? "");
	const rows = await prisma.$queryRaw<{ TABLE_NAME: string }[]>`
		SELECT TABLE_NAME FROM information_schema.TABLES
		WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE' AND TABLE_NAME <> '_prisma_migrations'`;
	await prisma.$executeRawUnsafe("SET FOREIGN_KEY_CHECKS = 0");
	for (const { TABLE_NAME } of rows) {
		await prisma.$executeRawUnsafe(`TRUNCATE TABLE \`${TABLE_NAME}\``);
	}
	await prisma.$executeRawUnsafe("SET FOREIGN_KEY_CHECKS = 1");
	// PaletteColor is empty again: the palette of this process goes back to the built-in colours.
	await loadPalette(prisma);
}

export interface TestUserInput {
	name?: string;
	password?: string;
	role?: UserRole;
	droplets?: number;
	pixelsPainted?: number;
	currentCharges?: number;
	maxCharges?: number;
	banned?: boolean;
	id?: number;
}

let counter = 0;

/** Creates a user row the way registration would (bcrypt password hash). */
export async function createUser(input: TestUserInput = {}) {
	counter += 1;
	const name = input.name ?? `tester${counter}_${process.pid}`;
	const password = input.password ?? "preview1234";
	const passwordHash = await bcrypt.hash(password, 4);
	const user = await prisma.user.create({
		data: {
			...(input.id === undefined ? {} : { id: input.id }),
			name,
			passwordHash,
			role: input.role ?? UserRole.User,
			country: "XX",
			droplets: input.droplets ?? 0,
			pixelsPainted: input.pixelsPainted ?? 0,
			currentCharges: input.currentCharges ?? 30,
			maxCharges: input.maxCharges ?? 30,
			banned: input.banned ?? false,
			// Never timed out: tests backdate chargesLastUpdatedAt, and the recharge
			// counts from the end of the last timeout (utils/charges.ts).
			timeoutUntil: new Date("2020-01-01T00:00:00Z")
		}
	});
	return { ...user, password };
}

/** The system users some upstream defaults depend on (Notification.sendingUserId = -1). */
export async function ensureSystemUsers(): Promise<void> {
	for (const id of [-1, -2]) {
		await prisma.user.upsert({
			where: { id },
			update: {},
			create: { id, name: id === -1 ? "System" : "Moderation", passwordHash: "", role: UserRole.Admin, country: "XX" }
		});
	}
}

/** A Region row so the paint path's nearest-region lookup has something to resolve. */
export async function ensureRegion(): Promise<void> {
	const count = await prisma.region.count();
	if (count > 0) return;
	await prisma.region.create({
		data: { cityId: 1, name: "Testville", number: 1, countryId: 1, latitude: 48.85, longitude: 2.35, population: 1000 }
	});
}
