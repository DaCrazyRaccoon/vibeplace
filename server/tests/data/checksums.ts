/**
 * Reusable data checksums for the upgrade / migration runbook.
 *
 * Everything here is read-only SQL (COUNT, CRC32, information_schema) so it
 * is safe to point at any database, including production, before and after
 * a migration. Numbers that can exceed 2^53 (CRC sums) are returned as
 * decimal strings; everything else as plain JS numbers.
 *
 * CLI (see tests/data/README.md):
 *   DATABASE_URL=mysql://… npx tsx tests/data/checksums.ts snapshot [--pixels-where "<sql>"] > before.json
 *   npx tsx tests/data/checksums.ts diff before.json after.json
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** Minimal raw-query surface: a PrismaClient or an interactive-transaction client. */
export interface RawQueryable {
	$queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
}

/**
 * Upgrade backup tables (schema.prisma models with @@ignore): the migrations
 * that change or remove upstream data keep the old data here, and their
 * rollback.sql restores it (Phase 3 Batch 3).
 */
export const UPGRADE_BACKUP_TABLES = [
	"LeaderboardView_pre_patch",
	"UserRegionStats_pre_patch",
	"User_pixelsPainted_pre_patch"
] as const;

/** Every application table (schema.prisma models) in an order that satisfies foreign keys for inserts. */
export const TABLES_IN_FK_ORDER = [
	"Alliance",
	"User",
	"AllianceInvite",
	"BannedUser",
	"FavoriteLocation",
	"BannedIP",
	"Tile",
	"Pixel",
	"DeletedPixel",
	"ModerationLog",
	"OverviewTile",
	"Region",
	"ProfilePicture",
	"Session",
	"GameEvent",
	"GameEventMember",
	"GameEventAward",
	"GameEventTarget",
	"GameEventImage",
	"EventPoll",
	"EventPollOption",
	"EventPollVote",
	"EmailVerificationToken",
	"PasswordResetToken",
	"Ticket",
	"Appeal",
	"UserNote",
	"LeaderboardView",
	"UserRegionStats",
	"UserRegionStatsDaily",
	"DeletionBatch",
	"Notification",
	"SystemNotification",
	"SystemNotificationHidden",
	"SystemNotificationRead",
	"UserNameChange",
	"LegacyEmailOriginal",
	"PaintEvent",
	"BotFlag",
	"AccountSignal",
	"OnlineSample",
	"UptimeSample",
	"UserTemplate",
	"AllianceTemplate",
	"PaletteColor",
	"UserColor",
	"AllianceExtra",
	"AllianceLedger",
	"AllianceImage",
	"AllianceClaim",
	"AllianceCashback",
	"AllianceMessage",
	"AllianceActivity",
	"AllianceJoinRequest",
	"AllianceMemberPref",
	"Friendship",
	"UserSocialSettings",
	"ProfileShowcase",
	"UserAchievement",
	"UserStreak",
	"StreakClaim",
	"LinkRequest",
	"UserLink",
	"RestoreStamp",
	"KnownIssue",
	"RestoreRequest",
	"TicketMessage",
	"DiscordTicket",
	"DiscordTicketMessage",
	"TicketReminder",
	"VpnAllowance",
	"HeldDroplets",
	"Kudos",
	"AllianceRegionClaim",
	"FavoriteFolder",
	"TemplateGalleryEntry",
	"TemplateGalleryImport",
	...UPGRADE_BACKUP_TABLES
] as const;

export const MIGRATIONS_TABLE = "_prisma_migrations";

/** Columns folded into the per-row CRC of Pixel: identity, position, colour and painter. */
export const PIXEL_CRC_COLUMNS = ["id", "tileX", "tileY", "x", "y", "colorId", "paintedBy"] as const;

const IDENTIFIER = /^[A-Z_a-z]\w*$/;

/** Backtick-quotes a table or column name; refuses anything that is not a plain identifier. */
export function quoteIdentifier(name: string): string {
	if (!IDENTIFIER.test(name)) {
		throw new Error(`Invalid SQL identifier: ${JSON.stringify(name)}`);
	}
	return `\`${name}\``;
}

/** Converts a raw driver value (number, bigint, Decimal, string) to a JS number. */
export function toNumber(value: unknown): number {
	if (value === null || value === undefined) return 0;
	if (typeof value === "number") return value;
	if (typeof value === "bigint") return Number(value);
	return Number(String(value));
}

function toNullableNumber(value: unknown): number | null {
	return value === null || value === undefined ? null : toNumber(value);
}

function toIso(value: unknown): string {
	return value instanceof Date ? value.toISOString() : String(value);
}

/**
 * A DATETIME(3) read as text ("2026-09-18 01:02:03.456") in the ISO form that
 * Prisma gives for the same value ("2026-09-18T01:02:03.456Z"; Prisma reads
 * DATETIME as UTC). The zero date ("0000-00-00 00:00:00.000") stays as text:
 * Prisma cannot decode it, and production has such tiles (audit D-12).
 */
function dateTextToIso(value: unknown): string {
	const text = String(value);
	return text.startsWith("0000-") ? text : `${text.replace(" ", "T")}Z`;
}

/** Base tables of the current database, without the Prisma bookkeeping table. */
export async function listTables(db: RawQueryable): Promise<string[]> {
	const rows = await db.$queryRawUnsafe<{ TABLE_NAME: string }[]>(
		"SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE' AND TABLE_NAME <> ? ORDER BY TABLE_NAME",
		MIGRATIONS_TABLE
	);
	return rows.map(r => r.TABLE_NAME);
}

/** Row count per table (defaults to every base table of the database). */
export async function tableCounts(db: RawQueryable, tables?: readonly string[]): Promise<Record<string, number>> {
	const names = tables ?? await listTables(db);
	const out: Record<string, number> = {};
	for (const table of names) {
		const rows = await db.$queryRawUnsafe<{ n: unknown }[]>(`SELECT COUNT(*) AS n FROM ${quoteIdentifier(table)}`);
		out[table] = toNumber(rows[0]?.n);
	}
	return out;
}

export interface RowChecksum {
	count: number;
	/** SUM(CRC32(CONCAT_WS('|', columns…))) as a decimal string (can exceed 2^53 on big tables). */
	crcSum: string;
	minId: number | null;
	maxId: number | null;
}

/**
 * Count + CRC sum over the given columns of a table. `where` is a trusted raw
 * SQL fragment (runbook input, never user input).
 */
export async function rowChecksum(
	db: RawQueryable,
	table: string,
	columns: readonly string[],
	where?: string,
	idColumn = "id"
): Promise<RowChecksum> {
	if (columns.length === 0) throw new Error("rowChecksum needs at least one column");
	const cols = columns.map(quoteIdentifier)
		.join(", ");
	const id = quoteIdentifier(idColumn);
	const sql = `SELECT COUNT(*) AS n, CAST(IFNULL(SUM(CRC32(CONCAT_WS('|', ${cols}))), 0) AS CHAR) AS crc, MIN(${id}) AS minId, MAX(${id}) AS maxId FROM ${quoteIdentifier(table)}${where ? ` WHERE ${where}` : ""}`;
	const rows = await db.$queryRawUnsafe<{ n: unknown; crc: unknown; minId: unknown; maxId: unknown }[]>(sql);
	const row = rows[0];
	return {
		count: toNumber(row?.n),
		crcSum: String(row?.crc ?? "0"),
		minId: toNullableNumber(row?.minId),
		maxId: toNullableNumber(row?.maxId)
	};
}

/** The Pixel checksum used by the fixture sidecar and the runbook. */
export function pixelChecksum(db: RawQueryable, where?: string): Promise<RowChecksum> {
	return rowChecksum(db, "Pixel", PIXEL_CRC_COLUMNS, where);
}

export interface TileChecksum {
	id: number;
	season: number;
	x: number;
	y: number;
	/** LENGTH(imageData); null when the blob is NULL. */
	length: number | null;
	/** CRC32(imageData); null when the blob is NULL. */
	crc32: number | null;
	updatedAt: string;
}

/**
 * Per-tile PNG blob length + CRC32, ordered by (season, x, y). The date is
 * read as text, so a tile with the zero date does not stop the snapshot.
 */
export async function tileChecksums(db: RawQueryable): Promise<TileChecksum[]> {
	const rows = await db.$queryRawUnsafe<{ id: unknown; season: unknown; x: unknown; y: unknown; length: unknown; crc32: unknown; updatedAt: unknown }[]>(
		"SELECT id, season, x, y, LENGTH(imageData) AS length, CRC32(imageData) AS crc32, CAST(updatedAt AS CHAR) AS updatedAt FROM `Tile` ORDER BY season, x, y"
	);
	return rows.map(r => ({
		id: toNumber(r.id),
		season: toNumber(r.season),
		x: toNumber(r.x),
		y: toNumber(r.y),
		length: toNullableNumber(r.length),
		crc32: toNullableNumber(r.crc32),
		updatedAt: dateTextToIso(r.updatedAt)
	}));
}

export interface UserChecksumRow {
	id: number;
	name: string;
	droplets: number;
	pixelsPainted: number;
	level: number;
	role: string;
}

/** The per-user tuple the fixture sidecar records: (id, name, droplets, pixelsPainted, level, role). */
export async function userSnapshot(db: RawQueryable): Promise<UserChecksumRow[]> {
	const rows = await db.$queryRawUnsafe<{ id: unknown; name: string; droplets: unknown; pixelsPainted: unknown; level: unknown; role: string }[]>(
		"SELECT id, name, droplets, pixelsPainted, level, role FROM `User` ORDER BY id"
	);
	return rows.map(r => ({
		id: toNumber(r.id),
		name: r.name,
		droplets: toNumber(r.droplets),
		pixelsPainted: toNumber(r.pixelsPainted),
		level: toNumber(r.level),
		role: r.role
	}));
}

export interface ColumnInfo {
	name: string;
	/** BLOB/BINARY columns are compared as HEX(). */
	binary: boolean;
}

/** Columns of a table in ordinal order, plus its primary key columns. */
export async function tableColumns(db: RawQueryable, table: string): Promise<{ columns: ColumnInfo[]; primaryKey: string[] }> {
	const columns = await db.$queryRawUnsafe<{ COLUMN_NAME: string; DATA_TYPE: string }[]>(
		"SELECT COLUMN_NAME, DATA_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION",
		table
	);
	const keys = await db.$queryRawUnsafe<{ COLUMN_NAME: string }[]>(
		"SELECT COLUMN_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = 'PRIMARY' ORDER BY SEQ_IN_INDEX",
		table
	);
	return {
		columns: columns.map(c => ({ name: c.COLUMN_NAME, binary: /blob|binary/i.test(c.DATA_TYPE) })),
		primaryKey: keys.map(k => k.COLUMN_NAME)
	};
}

export interface TableContent {
	table: string;
	columns: string[];
	primaryKey: string[];
	/** Every row in primary key order: each value as text (blobs as HEX), NULL as null. */
	rows: (string | null)[][];
	/** SHA-256 over the column list and the rows. */
	sha256: string;
}

/**
 * The full content of a table, every column (or the given ones), as text:
 * `CAST(col AS CHAR)`, or `HEX(col)` for binary columns, with NULL kept apart
 * from every string (audit D-16: CONCAT_WS skipped NULL). Two snapshots of
 * the same data are equal even when a migration widened a column type
 * (INT to BIGINT, VARCHAR to TEXT). Reads every row: meant for samples and
 * rehearsal copies, not for a production Pixel table.
 */
export async function tableContent(db: RawQueryable, table: string, only?: readonly string[]): Promise<TableContent> {
	const info = await tableColumns(db, table);
	if (info.columns.length === 0) throw new Error(`Table ${table} does not exist`);
	const byName = new Map(info.columns.map(c => [c.name, c]));
	const columns = only ? [...only] : info.columns.map(c => c.name);
	for (const name of columns) {
		if (!byName.has(name)) throw new Error(`Table ${table} has no column ${name}`);
	}
	const select = columns.map((name, i) => `${byName.get(name)!.binary ? `HEX(${quoteIdentifier(name)})` : `CAST(${quoteIdentifier(name)} AS CHAR)`} AS c${i}`)
		.join(", ");
	const order = (info.primaryKey.length > 0 ? info.primaryKey : [columns[0]!]).map(quoteIdentifier)
		.join(", ");
	const raw = await db.$queryRawUnsafe<Record<string, string | null>[]>(`SELECT ${select} FROM ${quoteIdentifier(table)} ORDER BY ${order}`);
	const rows = raw.map(r => columns.map((_, i) => r[`c${i}`] ?? null));
	const sha256 = createHash("sha256")
		.update(JSON.stringify({ columns, rows }))
		.digest("hex");
	return { table, columns, primaryKey: info.primaryKey, rows, sha256 };
}

export interface ContentChange {
	/** Primary key value(s) of the row, joined with "|". */
	key: string;
	column: string;
	before: string | null;
	after: string | null;
}

export interface ContentDiff {
	/** Keys of rows that only the first snapshot has. */
	missing: string[];
	/** Keys of rows that only the second snapshot has. */
	added: string[];
	changed: ContentChange[];
}

/** Row-by-row differences of two TableContent snapshots over their common columns, keyed by the primary key. */
export function diffTableContent(before: TableContent, after: TableContent): ContentDiff {
	const columns = before.columns.filter(c => after.columns.includes(c));
	const keyOf = (content: TableContent, row: (string | null)[]) => (content.primaryKey.length > 0 ? content.primaryKey : [content.columns[0]!])
		.map(k => row[content.columns.indexOf(k)])
		.join("|");
	const afterRows = new Map(after.rows.map(row => [keyOf(after, row), row]));
	const diff: ContentDiff = { missing: [], added: [], changed: [] };
	for (const row of before.rows) {
		const key = keyOf(before, row);
		const other = afterRows.get(key);
		if (!other) {
			diff.missing.push(key);
			continue;
		}
		afterRows.delete(key);
		for (const column of columns) {
			const a = row[before.columns.indexOf(column)] ?? null;
			const b = other[after.columns.indexOf(column)] ?? null;
			if (a !== b) diff.changed.push({ key, column, before: a, after: b });
		}
	}
	diff.added = [...afterRows.keys()];
	return diff;
}

export interface DigestChunk {
	/** FLOOR(primary key / chunk size); 0 for a table read in one piece. */
	index: number;
	rows: number;
	/** SUM of the first 60 bits of each row's MD5, as a decimal string. */
	sum: string;
	/** BIT_XOR of the last 64 bits of each row's MD5, as a decimal string. */
	xor: string;
}

export interface TableDigest {
	table: string;
	columns: string[];
	rows: number;
	chunkSize: number | null;
	/** Non-empty chunks in key order. */
	chunks: DigestChunk[];
	/** SHA-256 over the column list and every chunk. */
	sha256: string;
}

export interface TableDigestOptions {
	/** Columns to include (default every column of the table). */
	columns?: readonly string[];
	/** Rows per primary-key range for a single integer primary key (default 50,000). */
	chunkSize?: number;
	/** Chunk queries in flight at once (default 4). */
	concurrency?: number;
}

/**
 * The text form of one row for tableDigest: every value as its length and
 * text (`CAST(col AS CHAR)`, or `HEX(col)` for binary columns), NULL as `N`,
 * joined with commas, so no two different rows share a form. It is the same
 * text as tableContent: a widened column type (INT to BIGINT, TEXT to
 * MEDIUMTEXT) gives the same form.
 */
function rowTextSql(columns: readonly ColumnInfo[]): string {
	const parts = columns.map((c) => {
		const value = c.binary ? `HEX(${quoteIdentifier(c.name)})` : `CAST(${quoteIdentifier(c.name)} AS CHAR)`;
		return `IFNULL(CONCAT(LENGTH(${value}), ':', ${value}), 'N')`;
	});
	return `CONCAT_WS(',', ${parts.join(", ")})`;
}

/**
 * A digest of every column of every row of a table, read in primary-key
 * ranges, for tables that are too big for tableContent (the production Pixel
 * table: 133 million rows). Read only. Per chunk: the row count, the SUM and
 * the BIT_XOR of each row's MD5 (the row text includes its primary key, so a
 * value that moves to another row changes the digest too). Two digests of
 * the same data are equal; tables without a single integer primary key are
 * read as one chunk.
 */
export async function tableDigest(db: RawQueryable, table: string, options: TableDigestOptions = {}): Promise<TableDigest> {
	const info = await tableColumns(db, table);
	if (info.columns.length === 0) throw new Error(`Table ${table} does not exist`);
	const byName = new Map(info.columns.map(c => [c.name, c]));
	const names = options.columns ? [...options.columns] : info.columns.map(c => c.name);
	for (const name of names) {
		if (!byName.has(name)) throw new Error(`Table ${table} has no column ${name}`);
	}
	const columns = names.map(name => byName.get(name)!);
	const hash = `MD5(${rowTextSql(columns)})`;
	const aggregate = `SELECT COUNT(*) AS n, CAST(IFNULL(SUM(CAST(CONV(LEFT(h, 15), 16, 10) AS UNSIGNED)), 0) AS CHAR) AS s, CAST(BIT_XOR(CAST(CONV(RIGHT(h, 16), 16, 10) AS UNSIGNED)) AS CHAR) AS x`;
	const tableSql = quoteIdentifier(table);

	const keyTypes = info.primaryKey.length === 1
		? await db.$queryRawUnsafe<{ DATA_TYPE: string }[]>(
			"SELECT DATA_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?",
			table,
			info.primaryKey[0]
		)
		: [];
	const integerKey = keyTypes.length === 1 && /int$/i.test(keyTypes[0]!.DATA_TYPE);
	const chunks: DigestChunk[] = [];

	if (!integerKey) {
		const [row] = await db.$queryRawUnsafe<{ n: unknown; s: unknown; x: unknown }[]>(`${aggregate} FROM (SELECT ${hash} AS h FROM ${tableSql}) q`);
		if (toNumber(row?.n) > 0) chunks.push({ index: 0, rows: toNumber(row?.n), sum: String(row?.s), xor: String(row?.x) });
	} else {
		const chunkSize = options.chunkSize ?? 50_000;
		const key = quoteIdentifier(info.primaryKey[0]!);
		const [range] = await db.$queryRawUnsafe<{ lo: unknown; hi: unknown }[]>(`SELECT MIN(${key}) AS lo, MAX(${key}) AS hi FROM ${tableSql}`);
		if (range?.lo !== null && range?.lo !== undefined) {
			const first = Math.floor(toNumber(range.lo) / chunkSize);
			const last = Math.floor(toNumber(range.hi) / chunkSize);
			const indexes = Array.from({ length: last - first + 1 }, (_, i) => first + i);
			const results = new Map<number, DigestChunk>();
			const worker = async () => {
				for (let next = indexes.shift(); next !== undefined; next = indexes.shift()) {
					const lo = next * chunkSize;
					const [row] = await db.$queryRawUnsafe<{ n: unknown; s: unknown; x: unknown }[]>(
						`${aggregate} FROM (SELECT ${hash} AS h FROM ${tableSql} WHERE ${key} BETWEEN ${lo} AND ${lo + chunkSize - 1}) q`
					);
					if (toNumber(row?.n) > 0) results.set(next, { index: next, rows: toNumber(row?.n), sum: String(row?.s), xor: String(row?.x) });
				}
			};
			await Promise.all(Array.from({ length: Math.max(1, options.concurrency ?? 4) }, worker));
			chunks.push(...[...results.values()].sort((a, b) => a.index - b.index));
		}
	}

	const rows = chunks.reduce((total, c) => total + c.rows, 0);
	const sha256 = createHash("sha256")
		.update(JSON.stringify({ columns: names, chunks }))
		.digest("hex");
	return { table, columns: names, rows, chunkSize: integerKey ? options.chunkSize ?? 50_000 : null, chunks, sha256 };
}

/** Chunk indexes whose digest differs between two digests of one table (missing chunks included). */
export function diffTableDigest(before: TableDigest, after: TableDigest): number[] {
	const a = new Map(before.chunks.map(c => [c.index, c]));
	const b = new Map(after.chunks.map(c => [c.index, c]));
	const out = new Set<number>();
	for (const [index, chunk] of a) {
		const other = b.get(index);
		if (!other || other.rows !== chunk.rows || other.sum !== chunk.sum || other.xor !== chunk.xor) out.add(index);
	}
	for (const index of b.keys()) {
		if (!a.has(index)) out.add(index);
	}
	return [...out].sort((x, y) => x - y);
}

export interface SchemaColumn {
	table: string;
	column: string;
	position: number;
	type: string;
	nullable: string;
	default: string | null;
	extra: string;
	collation: string | null;
}

export interface SchemaIndexColumn {
	table: string;
	index: string;
	unique: boolean;
	seq: number;
	column: string;
	subPart: number | null;
}

export interface SchemaSignature {
	columns: SchemaColumn[];
	indexes: SchemaIndexColumn[];
	foreignKeys: string[];
	tables: { table: string; engine: string | null; collation: string | null }[];
}

/**
 * The structure of the given tables from information_schema: columns (in
 * order, with type, NULL, default, extra and collation), index columns and
 * foreign keys. Two databases with an equal signature have the same schema
 * for these tables, including what `prisma migrate diff` does not compare
 * (column order, collations). Read only.
 */
export async function schemaSignature(db: RawQueryable, tables: readonly string[]): Promise<SchemaSignature> {
	const list = [...tables];
	const placeholders = list.map(() => "?")
		.join(", ");
	const columns = await db.$queryRawUnsafe<{ TABLE_NAME: string; COLUMN_NAME: string; ORDINAL_POSITION: unknown; COLUMN_TYPE: string; IS_NULLABLE: string; COLUMN_DEFAULT: string | null; EXTRA: string; COLLATION_NAME: string | null }[]>(
		`SELECT TABLE_NAME, COLUMN_NAME, ORDINAL_POSITION, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, EXTRA, COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (${placeholders}) ORDER BY TABLE_NAME, ORDINAL_POSITION`,
		...list
	);
	const indexes = await db.$queryRawUnsafe<{ TABLE_NAME: string; INDEX_NAME: string; NON_UNIQUE: unknown; SEQ_IN_INDEX: unknown; COLUMN_NAME: string; SUB_PART: unknown }[]>(
		`SELECT TABLE_NAME, INDEX_NAME, NON_UNIQUE, SEQ_IN_INDEX, COLUMN_NAME, SUB_PART FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (${placeholders}) ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`,
		...list
	);
	const foreignKeys = await db.$queryRawUnsafe<{ TABLE_NAME: string; CONSTRAINT_NAME: string; COLUMN_NAME: string; REFERENCED_TABLE_NAME: string; REFERENCED_COLUMN_NAME: string }[]>(
		`SELECT TABLE_NAME, CONSTRAINT_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL AND TABLE_NAME IN (${placeholders}) ORDER BY TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION`,
		...list
	);
	const tableRows = await db.$queryRawUnsafe<{ TABLE_NAME: string; ENGINE: string | null; TABLE_COLLATION: string | null }[]>(
		`SELECT TABLE_NAME, ENGINE, TABLE_COLLATION FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (${placeholders}) ORDER BY TABLE_NAME`,
		...list
	);
	return {
		columns: columns.map(c => ({
			table: c.TABLE_NAME,
			column: c.COLUMN_NAME,
			position: toNumber(c.ORDINAL_POSITION),
			type: c.COLUMN_TYPE,
			nullable: c.IS_NULLABLE,
			default: c.COLUMN_DEFAULT,
			extra: c.EXTRA,
			collation: c.COLLATION_NAME
		})),
		indexes: indexes.map(i => ({
			table: i.TABLE_NAME,
			index: i.INDEX_NAME,
			unique: toNumber(i.NON_UNIQUE) === 0,
			seq: toNumber(i.SEQ_IN_INDEX),
			column: i.COLUMN_NAME,
			subPart: toNullableNumber(i.SUB_PART)
		})),
		foreignKeys: foreignKeys.map(f => `${f.TABLE_NAME}.${f.CONSTRAINT_NAME}: ${f.COLUMN_NAME} -> ${f.REFERENCED_TABLE_NAME}.${f.REFERENCED_COLUMN_NAME}`),
		tables: tableRows.map(t => ({ table: t.TABLE_NAME, engine: t.ENGINE, collation: t.TABLE_COLLATION }))
	};
}

export interface MigrationRow {
	name: string;
	checksum: string;
	startedAt: string;
	finishedAt: string | null;
	rolledBackAt: string | null;
	appliedStepsCount: number;
	logs: string | null;
}

/** Rows of `_prisma_migrations`, or null when the table does not exist (a `prisma db push` database). */
export async function appliedMigrations(db: RawQueryable): Promise<MigrationRow[] | null> {
	const exists = await db.$queryRawUnsafe<{ n: unknown }[]>(
		"SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?",
		MIGRATIONS_TABLE
	);
	if (toNumber(exists[0]?.n) === 0) return null;
	const rows = await db.$queryRawUnsafe<{ migration_name: string; checksum: string; started_at: unknown; finished_at: unknown; rolled_back_at: unknown; applied_steps_count: unknown; logs: string | null }[]>(
		`SELECT migration_name, checksum, started_at, finished_at, rolled_back_at, applied_steps_count, logs FROM ${quoteIdentifier(MIGRATIONS_TABLE)} ORDER BY migration_name`
	);
	return rows.map(r => ({
		name: r.migration_name,
		checksum: r.checksum,
		startedAt: toIso(r.started_at),
		finishedAt: r.finished_at === null ? null : toIso(r.finished_at),
		rolledBackAt: r.rolled_back_at === null ? null : toIso(r.rolled_back_at),
		appliedStepsCount: toNumber(r.applied_steps_count),
		logs: r.logs
	}));
}

/** SHA-256 hex of the raw migration.sql bytes — the value Prisma stores in `_prisma_migrations.checksum`. */
export function migrationChecksum(migrationSqlPath: string): string {
	return createHash("sha256")
		.update(readFileSync(migrationSqlPath))
		.digest("hex");
}

export interface LocalMigration {
	name: string;
	checksum: string;
	path: string;
}

/** Migration folders (containing migration.sql) sorted by name, with their checksums. */
export function localMigrations(migrationsDir: string): LocalMigration[] {
	return readdirSync(migrationsDir)
		.filter(entry => {
			const full = path.join(migrationsDir, entry);
			return statSync(full)
				.isDirectory() && statSync(path.join(full, "migration.sql"), { throwIfNoEntry: false })
				?.isFile() === true;
		})
		.sort()
		.map(name => {
			const sqlPath = path.join(migrationsDir, name, "migration.sql");
			return { name, checksum: migrationChecksum(sqlPath), path: sqlPath };
		});
}

export interface MigrationHistoryReport {
	/** Local migrations the database has not applied. */
	missing: string[];
	/** Applied migrations that do not exist locally. */
	unknown: string[];
	/** Applied with a different migration.sql content than the local file. */
	checksumMismatch: string[];
	/** Recorded but never finished (crashed mid-way). */
	unfinished: string[];
	rolledBack: string[];
	ok: boolean;
}

/** Compares local migration folders with the rows recorded in `_prisma_migrations`. */
export function compareMigrationHistory(local: readonly LocalMigration[], applied: readonly MigrationRow[] | null): MigrationHistoryReport {
	const appliedRows = applied ?? [];
	const appliedByName = new Map(appliedRows.map(row => [row.name, row]));
	const localByName = new Map(local.map(m => [m.name, m]));
	const report: MigrationHistoryReport = {
		missing: local.filter(m => !appliedByName.has(m.name))
			.map(m => m.name),
		unknown: appliedRows.filter(row => !localByName.has(row.name))
			.map(row => row.name),
		checksumMismatch: appliedRows.filter(row => localByName.has(row.name) && localByName.get(row.name)!.checksum !== row.checksum)
			.map(row => row.name),
		unfinished: appliedRows.filter(row => row.finishedAt === null && row.rolledBackAt === null)
			.map(row => row.name),
		rolledBack: appliedRows.filter(row => row.rolledBackAt !== null)
			.map(row => row.name),
		ok: false
	};
	report.ok = applied !== null
		&& report.missing.length === 0
		&& report.unknown.length === 0
		&& report.checksumMismatch.length === 0
		&& report.unfinished.length === 0
		&& report.rolledBack.length === 0;
	return report;
}

export interface DataSnapshot {
	takenAt: string;
	tables: Record<string, number>;
	pixelsWhere: string | null;
	pixels: RowChecksum;
	tiles: TileChecksum[];
	users: UserChecksumRow[];
	/** null = no `_prisma_migrations` table. */
	migrations: MigrationRow[] | null;
}

export interface SnapshotOptions {
	/** Tables to count; default every base table. */
	tables?: readonly string[];
	/** Restrict the Pixel checksum (raw SQL fragment); default whole table. */
	pixelsWhere?: string;
}

/** Everything the runbook compares before and after a migration. */
export async function snapshot(db: RawQueryable, options: SnapshotOptions = {}): Promise<DataSnapshot> {
	return {
		takenAt: new Date()
			.toISOString(),
		tables: await tableCounts(db, options.tables),
		pixelsWhere: options.pixelsWhere ?? null,
		pixels: await pixelChecksum(db, options.pixelsWhere),
		tiles: await tileChecksums(db),
		users: await userSnapshot(db),
		migrations: await appliedMigrations(db)
	};
}

/** Human-readable differences between two snapshots; an empty list means the data is identical. */
export function diffSnapshots(before: DataSnapshot, after: DataSnapshot): string[] {
	const lines: string[] = [];

	for (const table of new Set([...Object.keys(before.tables), ...Object.keys(after.tables)])) {
		const a = before.tables[table];
		const b = after.tables[table];
		if (a === undefined) lines.push(`table ${table}: new (${b} rows)`);
		else if (b === undefined) lines.push(`table ${table}: missing (had ${a} rows)`);
		else if (a !== b) lines.push(`table ${table}: ${a} -> ${b} rows`);
	}

	if (before.pixelsWhere !== after.pixelsWhere) {
		lines.push(`pixels: where clause differs (${before.pixelsWhere ?? "all"} vs ${after.pixelsWhere ?? "all"})`);
	}
	for (const key of ["count", "crcSum", "minId", "maxId"] as const) {
		if (before.pixels[key] !== after.pixels[key]) {
			lines.push(`pixels.${key}: ${before.pixels[key]} -> ${after.pixels[key]}`);
		}
	}

	const tileKey = (t: TileChecksum) => `${t.season}/${t.x}/${t.y}`;
	const afterTiles = new Map(after.tiles.map(t => [tileKey(t), t]));
	for (const t of before.tiles) {
		const other = afterTiles.get(tileKey(t));
		if (!other) {
			lines.push(`tile ${tileKey(t)}: missing`);
			continue;
		}
		afterTiles.delete(tileKey(t));
		if (t.length !== other.length || t.crc32 !== other.crc32) {
			lines.push(`tile ${tileKey(t)}: blob ${t.length}/${t.crc32} -> ${other.length}/${other.crc32}`);
		}
		if (t.updatedAt !== other.updatedAt) {
			lines.push(`tile ${tileKey(t)}: updatedAt ${t.updatedAt} -> ${other.updatedAt}`);
		}
	}
	for (const key of afterTiles.keys()) lines.push(`tile ${key}: new`);

	const afterUsers = new Map(after.users.map(u => [u.id, u]));
	for (const u of before.users) {
		const other = afterUsers.get(u.id);
		if (!other) {
			lines.push(`user ${u.id} (${u.name}): missing`);
			continue;
		}
		afterUsers.delete(u.id);
		for (const key of ["name", "droplets", "pixelsPainted", "level", "role"] as const) {
			if (u[key] !== other[key]) lines.push(`user ${u.id} ${key}: ${u[key]} -> ${other[key]}`);
		}
	}
	for (const u of afterUsers.values()) lines.push(`user ${u.id} (${u.name}): new`);

	const beforeNames = new Set((before.migrations ?? []).map(m => m.name));
	const afterNames = new Set((after.migrations ?? []).map(m => m.name));
	for (const name of beforeNames) {
		if (!afterNames.has(name)) lines.push(`migration ${name}: no longer recorded`);
	}
	for (const name of afterNames) {
		if (!beforeNames.has(name)) lines.push(`migration ${name}: newly applied`);
	}
	if ((before.migrations === null) !== (after.migrations === null)) {
		lines.push(`migration history table: ${before.migrations === null ? "absent" : "present"} -> ${after.migrations === null ? "absent" : "present"}`);
	}

	return lines;
}

function usage(): never {
	console.error([
		"Usage:",
		"  DATABASE_URL=mysql://… npx tsx tests/data/checksums.ts snapshot [--pixels-where \"<sql>\"]",
		"  npx tsx tests/data/checksums.ts diff <before.json> <after.json>",
		"  DATABASE_URL=mysql://… npx tsx tests/data/checksums.ts digest [--tables T1,T2] [--columns-from <digest.json>] [--chunk 50000]",
		"  npx tsx tests/data/checksums.ts digest-diff <before.json> <after.json>"
	].join("\n"));
	process.exit(2);
}

export interface DigestSnapshot {
	takenAt: string;
	digests: TableDigest[];
	migrations: MigrationRow[] | null;
}

/**
 * `digest`: every column of every listed table (default: every base table),
 * chunked by primary key, plus the migration history. With --columns-from,
 * each table is read with the columns of that earlier digest (the upstream
 * columns only, after a migration added columns).
 */
async function digestCommand(rest: string[]): Promise<void> {
	const url = process.env["DATABASE_URL"];
	if (!url) usage();
	let tables: string[] | undefined;
	let columnsFrom: DigestSnapshot | undefined;
	let chunkSize: number | undefined;
	for (let i = 0; i < rest.length; i++) {
		switch (rest[i]) {
		case "--tables":
			tables = rest[++i]!.split(",");
			break;
		
		case "--columns-from":
			columnsFrom = JSON.parse(readFileSync(rest[++i]!, "utf8")) as DigestSnapshot;
			break;
		
		case "--chunk":
			chunkSize = Number(rest[++i]);
			break;
		
		default: usage();
		}
	}
	const { PrismaClient } = await import("@prisma/client");
	const prisma = new PrismaClient({ datasourceUrl: url });
	try {
		const names = tables ?? columnsFrom?.digests.map(d => d.table) ?? await listTables(prisma);
		const digests: TableDigest[] = [];
		for (const table of names) {
			const started = Date.now();
			const columns = columnsFrom?.digests.find(d => d.table === table)?.columns;
			digests.push(await tableDigest(prisma, table, { ...(columns ? { columns } : {}), ...(chunkSize ? { chunkSize } : {}) }));
			console.error(`${table}: ${digests.at(-1)!.rows} rows, ${Date.now() - started} ms`);
		}
		const result: DigestSnapshot = {
			takenAt: new Date()
				.toISOString(), digests, migrations: await appliedMigrations(prisma) 
		};
		process.stdout.write(`${JSON.stringify(result, null, 1)}\n`);
	} finally {
		await prisma.$disconnect();
	}
}

/** `digest-diff`: one line per table whose digest differs, then the migration history difference. */
export function diffDigestSnapshots(before: DigestSnapshot, after: DigestSnapshot): string[] {
	const lines: string[] = [];
	const afterByTable = new Map(after.digests.map(d => [d.table, d]));
	for (const a of before.digests) {
		const b = afterByTable.get(a.table);
		if (!b) {
			lines.push(`table ${a.table}: not in the second digest`);
			continue;
		}
		if (JSON.stringify(a.columns) !== JSON.stringify(b.columns)) lines.push(`table ${a.table}: other columns (${a.columns.join(",")} / ${b.columns.join(",")})`);
		else if (a.sha256 !== b.sha256) lines.push(`table ${a.table}: ${a.rows} -> ${b.rows} rows; ${diffTableDigest(a, b).length} chunk(s) differ`);
	}
	const key = (m: MigrationRow) => JSON.stringify([m.name, m.checksum, m.startedAt, m.finishedAt, m.rolledBackAt, m.appliedStepsCount, m.logs]);
	const beforeRows = new Set((before.migrations ?? []).map(key));
	const afterRows = new Set((after.migrations ?? []).map(key));
	for (const row of before.migrations ?? []) if (!afterRows.has(key(row))) lines.push(`migration row ${row.name} (${row.startedAt}): not in the second history`);
	for (const row of after.migrations ?? []) if (!beforeRows.has(key(row))) lines.push(`migration row ${row.name} (${row.startedAt}): new`);
	return lines;
}

async function main(argv: string[]): Promise<void> {
	const [command, ...rest] = argv;
	if (command === "digest") {
		await digestCommand(rest);
		return;
	}
	if (command === "digest-diff" && rest.length === 2) {
		const before = JSON.parse(readFileSync(rest[0]!, "utf8")) as DigestSnapshot;
		const after = JSON.parse(readFileSync(rest[1]!, "utf8")) as DigestSnapshot;
		const lines = diffDigestSnapshots(before, after);
		if (lines.length === 0) {
			console.log("No differences.");
			return;
		}
		for (const line of lines) console.log(line);
		process.exit(1);
	}
	if (command === "snapshot") {
		const url = process.env["DATABASE_URL"];
		if (!url) usage();
		let pixelsWhere: string | undefined;
		for (let i = 0; i < rest.length; i++) {
			if (rest[i] === "--pixels-where") pixelsWhere = rest[++i];
		}
		const { PrismaClient } = await import("@prisma/client");
		const prisma = new PrismaClient({ datasourceUrl: url });
		try {
			const result = await snapshot(prisma, pixelsWhere === undefined ? {} : { pixelsWhere });
			process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
		} finally {
			await prisma.$disconnect();
		}
		return;
	}
	if (command === "diff" && rest.length === 2) {
		const before = JSON.parse(readFileSync(rest[0]!, "utf8")) as DataSnapshot;
		const after = JSON.parse(readFileSync(rest[1]!, "utf8")) as DataSnapshot;
		const lines = diffSnapshots(before, after);
		if (lines.length === 0) {
			console.log("No differences.");
			return;
		}
		for (const line of lines) console.log(line);
		process.exit(1);
	}
	usage();
}

const invokedDirectly = process.argv[1] !== undefined
	&& import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
	main(process.argv.slice(2))
		.catch((error) => {
			console.error(error);
			process.exit(1);
		});
}
