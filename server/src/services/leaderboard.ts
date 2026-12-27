import { prisma } from "../config/database.js";
import { dayBucket, startOfUtcMonth, startOfUtcWeekWindow } from "../utils/day-bucket.js";
import { moderationStatsVersion } from "./pixel-moderation.js";
import { badgeFields, topPainterId } from "./badges.js";
import { hiddenDiscordIds } from "./discord-visibility.js";

export type LeaderboardType = "player" | "alliance" | "country" | "region" | "regionPlayers" | "regionAlliances";
export type LeaderboardMode = "today" | "week" | "month" | "all-time";

interface LeaderboardEntry {
	id: number;
	name?: string;
	pixelsPainted: number;
	rank?: number;
	allianceId?: number;
	allianceName?: string;
	equippedFlag?: number;
	picture?: string;
	discord?: string;
	/** Player rows: badge fields from the LIFETIME count (services/badges.ts). */
	milestone?: number;
	topPainter?: true;
	lastLatitude?: number;
	lastLongitude?: number;
	cityId?: number;
	number?: number;
	countryId?: number;
}

const REBUILD_TYPES: readonly LeaderboardType[] = ["player", "alliance", "country", "region"];
const REBUILD_MODES: readonly LeaderboardMode[] = ["today", "week", "month", "all-time"];

/**
 * The only keys the rebuild queue accepts (audit X-15): the 16 global boards.
 * A per-entity or unknown key (a random region id in a public URL) used to
 * queue a global rebuild of its own, and the queue had no bound on that path.
 * Per-entity boards are read from the global views or computed per request.
 */
export const REBUILD_KEYS: ReadonlySet<string> = new Set(REBUILD_TYPES.flatMap(type => REBUILD_MODES.map(mode => `${type}:${mode}:all`)));

export class LeaderboardService {
	private updateQueue = new Set<string>();
	private isUpdating = false;
	private isWarmingUp = false;
	private batchSize = 5;
	private maxQueueSize = REBUILD_KEYS.size;
	private updateInterval = 3000;
	private lastUpdate = 0;
	private memoryCache = new Map<string, { items: LeaderboardEntry[]; ts: number }>();
	private cacheMaxAge = 60_000;
	private cacheCleanupInterval: NodeJS.Timeout | null = null;
	private queuedCount = 0;
	private processedCount = 0;
	private warmupSnapshotTime: Date | null = null;
	/** The running drain of the rebuild queue (see processUpdateQueue). */
	private drainPromise: Promise<void> | null = null;
	private drainRetryScheduled = false;
	/** What each board's last rebuild read (audit P-14). */
	private lastBuilt = new Map<string, { signature: string; windowStart: number; at: number }>();
	/** Longest time a board goes without a rebuild while nothing seems to change. */
	private static readonly FORCED_REBUILD_MS = 10 * 60 * 1000;

	constructor() {
		this.startCacheCleanup();
	}

	private startCacheCleanup(): void {
		if (this.cacheCleanupInterval) return;
		this.cacheCleanupInterval = setInterval(() => {
			const now = Date.now();
			for (const [key, value] of this.memoryCache.entries()) {
				if (now - value.ts > this.cacheMaxAge) {
					this.memoryCache.delete(key);
				}
			}
		}, 30_000);
	}


	private async ensureConnected(retries = 3): Promise<boolean> {
		for (let i = 0; i < retries; i++) {
			try {
				await prisma.$queryRaw`SELECT 1`;
				return true;
			} catch {
				if (i === retries - 1) return false;
				await new Promise(resolve => setTimeout(resolve, 100 * (i + 1)));
			}
		}
		return false;
	}

	private async updateLeaderboardEntries(
		type: LeaderboardType,
		mode: LeaderboardMode,
		entries: { type: LeaderboardType; mode: LeaderboardMode; entityId: number; rank: number; pixelsPainted: number }[]
	): Promise<void> {
		await this.retryTransaction(async () => {
			// One transaction, delete + createMany (audit D6): readers keep the
			// old board until the commit. The unique key is (type, mode,
			// entityId) since Batch 6 (audit D18), so no per-row lookups.
			await prisma.$transaction([
				prisma.leaderboardView.deleteMany({ where: { type, mode } }),
				...(entries.length > 0 ? [prisma.leaderboardView.createMany({ data: entries })] : [])
			]);
		});
	}

	private async retryTransaction<T>(operation: () => Promise<T>, maxRetries = 5): Promise<T> {
		for (let attempt = 1; attempt <= maxRetries; attempt++) {
			try {
				return await operation();
			} catch (error: any) {
				// Check if it's a deadlock, write conflict, or timeout error
				const isRetryableError = (
					error.code === "P2034" ||
					error.code === "P2024" ||
					error.message?.includes("deadlock") ||
					error.message?.includes("write conflict") ||
					error.message?.includes("timeout") ||
					error.message?.includes("connection")
				);

				if (isRetryableError && attempt < maxRetries) {
					// Exponential backoff with jitter and longer delays
					const baseDelay = 200 * Math.pow(2, attempt - 1);
					const jitter = Math.random() * 100;
					const delay = Math.min(baseDelay + jitter, 2000);

					console.warn(`[LeaderboardService] Retryable error on attempt ${attempt}/${maxRetries}: ${error.message}. Retrying in ${delay}ms`);
					await new Promise(resolve => setTimeout(resolve, delay));
					continue;
				}

				// Log non-retryable errors
				if (!isRetryableError) {
					console.error(`[LeaderboardService] Non-retryable error:`, error);
				}
				throw error;
			}
		}
		throw new Error(`Max retries (${maxRetries}) exceeded for leaderboard transaction`);
	}

	async getLeaderboard(
		type: LeaderboardType,
		mode: LeaderboardMode,
		entityId?: number,
		limit = 50
	): Promise<LeaderboardEntry[]> {
		// Try real-time data first for region-specific leaderboards
		if (type === "regionPlayers" && entityId) {
			const realTimeEntries = await this.getRegionPlayersLeaderboard(entityId, limit, mode);
			if (realTimeEntries.length > 0) {
				return realTimeEntries;
			}
		}

		if (type === "regionAlliances" && entityId) {
			const realTimeEntries = await this.getRegionAlliancesLeaderboard(entityId, limit, mode);
			if (realTimeEntries.length > 0) {
				return realTimeEntries;
			}
		}

		// The cities of one country come from the per-country query, which has
		// its own 60 s cache (audit B-11). The view holds only the global top
		// 50 cities, so filtering it by country showed a few cities of a
		// country and hid the rest.
		if (type === "region" && entityId) {
			return this.getRegionLeaderboardByCountry(mode, entityId, limit, this.warmupSnapshotTime || undefined);
		}

		const cacheKey = this.getCacheKey(type, mode, entityId);
		let entries = await this.getFromView(type, mode, entityId, limit);
		if (entries.length === 0) {
			const cached = this.memoryCache.get(cacheKey);
			if (cached && cached.items.length > 0) {
				entries = cached.items.slice(0, limit);
			}
		}

		if (entries.length === 0 || this.shouldUpdate(type, mode, entityId)) {
			this.queueUpdate(type, mode, entityId);
		}

		return entries;
	}

	private async getRegionPlayersLeaderboard(cityId: number, limit: number, mode: LeaderboardMode = "all-time"): Promise<LeaderboardEntry[]> {
		try {
			// Get date filter like global leaderboard
			const dateFilter = this.getDateFilter(mode, this.warmupSnapshotTime ?? undefined);
			let queryPromise: Promise<any>;
			if (mode === "all-time") {
				queryPromise = prisma.userRegionStats.groupBy({
					by: ["userId"],
					where: {
						regionCityId: cityId
					},
					_sum: { pixelsPainted: true },
					_max: { lastPaintedAt: true },
					orderBy: { _sum: { pixelsPainted: "desc" } },
					take: limit
				});
			} else {
				// today/week/month from the day-bucketed rows (audit D15: the
				// daily rollup table held the same rows and is no longer written)
				const where: any = { regionCityId: cityId };
				if (dateFilter.paintedAt?.gte) {
					where.timePeriod = { gte: dateFilter.paintedAt.gte };
				}
				queryPromise = prisma.userRegionStats.groupBy({
					by: ["userId"],
					where,
					_sum: { pixelsPainted: true },
					_max: { lastPaintedAt: true },
					orderBy: { _sum: { pixelsPainted: "desc" } },
					take: limit
				});
			}

			let timer: NodeJS.Timeout | undefined;
			const timeoutPromise = new Promise((_, reject) => {
				timer = setTimeout(() => reject(new Error("Query timeout after 10 seconds")), 10_000);
			});

			// The timer is cleared once the race is decided (audit S-7: every
			// request left a 10 s timer behind).
			const stats = await Promise.race([queryPromise, timeoutPromise])
				.finally(() => clearTimeout(timer)) as any;

			// Get user details for the grouped results
			const userIds = stats.map((s: any) => s.userId)
				.filter(Boolean) as number[];
			const users = await prisma.user.findMany({
				where: { id: { in: userIds } },
				select: {
					id: true,
					name: true,
					nickname: true,
					picture: true,
					allianceId: true,
					equippedFlag: true,
					discord: true,
					pixelsPainted: true,
					alliance: {
						select: { name: true }
					}
				}
			});

			const userMap = new Map(users.map(u => [u.id, u]));
			const topId = await topPainterId();
			const discordHidden = await hiddenDiscordIds(prisma, users.map(user => user.id));

			const result = stats
				.filter((stat: any) => (stat._sum.pixelsPainted || 0) > 0) // Filter out users with 0 pixels
				.map((stat: any) => {
					const user = userMap.get(stat.userId);
					if (!user) return null;

					// Match format of global leaderboard enrichPlayerEntries
					const entry: any = {
						id: user.id,
						name: user.nickname || user.name,
						pixelsPainted: stat._sum.pixelsPainted || 0,
						allianceId: user.allianceId || 0,
						allianceName: user.alliance?.name || "",
						...(user.picture && { picture: user.picture }),
						...(user.equippedFlag && { equippedFlag: user.equippedFlag }),
						...(user.discord && !discordHidden.has(user.id) && { discord: user.discord }),
						...badgeFields(user.id, user.pixelsPainted, topId)
					};

					// Validate entry has all required fields
					if (!entry.id || !entry.name) {
						console.warn(`[${new Date()
							.toISOString()}] Invalid entry found:`, entry);
					}

					return entry;
				})
				.filter(Boolean);

			return result;
		} catch {
			return [];
		}
	}

	private async getRegionAlliancesLeaderboard(cityId: number, limit: number, mode: LeaderboardMode = "all-time"): Promise<LeaderboardEntry[]> {
		try {
			// Time filter
			const dateFilter = this.getDateFilter(mode, this.warmupSnapshotTime ?? undefined);
			let allianceStats: any[] = [];
			if (mode === "all-time") {
				allianceStats = await prisma.userRegionStats.groupBy({
					by: ["allianceId"],
					where: {
						regionCityId: cityId,
						allianceId: { gt: 0 }
					},
					_sum: { pixelsPainted: true },
					_max: { lastPaintedAt: true },
					orderBy: { _sum: { pixelsPainted: "desc" } },
					take: limit
				} as any);
			} else {
				const where: any = { regionCityId: cityId, allianceId: { gt: 0 } };
				if (dateFilter.paintedAt?.gte) {
					where.timePeriod = { gte: dateFilter.paintedAt.gte };
				}
				allianceStats = await prisma.userRegionStats.groupBy({
					by: ["allianceId"],
					where,
					_sum: { pixelsPainted: true },
					_max: { lastPaintedAt: true },
					orderBy: { _sum: { pixelsPainted: "desc" } },
					take: limit
				} as any);
			}

			const allianceIds = allianceStats.map((s: { allianceId: any; }) => s.allianceId)
				.filter(Boolean) as number[];
			const alliances = await prisma.alliance.findMany({
				where: { id: { in: allianceIds } },
				select: { id: true, name: true }
			});

			const allianceMap = new Map(alliances.map(a => [a.id, a.name]));

			const result = allianceStats.map((stat) => ({
				id: stat.allianceId!,
				name: allianceMap.get(stat.allianceId!) || "",
				pixelsPainted: stat._sum.pixelsPainted || 0,
				allianceId: stat.allianceId!,
				allianceName: allianceMap.get(stat.allianceId!) || "",
				picture: ""
			}));

			return result;
		} catch {
			return [];
		}
	}

	private getCacheKey(type: LeaderboardType, mode: LeaderboardMode, entityId?: number): string {
		return `${type}:${mode}:${entityId || "all"}`;
	}

	private async getFromView(
		type: LeaderboardType,
		mode: LeaderboardMode,
		entityId?: number,
		limit = 50
	): Promise<LeaderboardEntry[]> {
		// For region leaderboards, we now use real-time data, so return empty
		if (type === "regionPlayers" || type === "regionAlliances") {
			return [];
		}

		// For all-time mode, query directly from database instead of leaderboardView
		if (mode === "all-time") {
			if (type === "player") {
				const users = await prisma.user.findMany({
					where: { pixelsPainted: { gt: 0 } },
					orderBy: { pixelsPainted: "desc" },
					take: limit,
					select: {
						id: true,
						name: true,
						nickname: true,
						picture: true,
						allianceId: true,
						alliance: { select: { name: true } },
						equippedFlag: true,
						discord: true,
						pixelsPainted: true
					}
				});

				const topId = await topPainterId();
				const discordHidden = await hiddenDiscordIds(prisma, users.map(user => user.id));
				return users.map(user => ({
					id: user.id,
					name: user.nickname || user.name, // Use nickname as name, fallback to name
					...(user.picture && { picture: user.picture }),
					...(user.allianceId && { allianceId: user.allianceId }),
					...(user.alliance?.name && { allianceName: user.alliance.name }),
					...(user.equippedFlag && { equippedFlag: user.equippedFlag }),
					...(user.discord && !discordHidden.has(user.id) && { discord: user.discord }),
					pixelsPainted: user.pixelsPainted,
					...badgeFields(user.id, user.pixelsPainted, topId)
				}));
			} else if (type === "alliance") {
				const alliances = await prisma.alliance.findMany({
					where: { pixelsPainted: { gt: 0 } },
					orderBy: { pixelsPainted: "desc" },
					take: limit,
					select: { id: true, name: true, pixelsPainted: true }
				});

				return alliances.map((alliance) => ({
					id: alliance.id,
					name: alliance.name,
					pixelsPainted: alliance.pixelsPainted
				}));
			}
		}

		const whereClause: any = {
			type,
			mode
		};

		// A country's region board never reaches this point (getLeaderboard
		// answers it from getRegionLeaderboardByCountry, audit B-11).
		if (entityId) {
			whereClause.entityId = entityId;
		}

		const viewEntries = await prisma.leaderboardView.findMany({
			where: whereClause,
			orderBy: { rank: "asc" },
			take: limit
		});

		if (viewEntries.length === 0) {
			return [];
		}

		return await this.enrichEntries(viewEntries, type, mode);
	}

	private async enrichEntries(viewEntries: any[], type: LeaderboardType, mode?: LeaderboardMode): Promise<LeaderboardEntry[]> {
		const entityIds = viewEntries.map(e => e.entityId)
			.filter(Boolean);

		switch (type) {
		case "player":
			return await this.enrichPlayerEntries(viewEntries, entityIds);
		case "alliance":
			return await this.enrichAllianceEntries(viewEntries, entityIds, mode);
		case "country":
			return await this.enrichCountryEntries(viewEntries, entityIds);
		case "region":
			return await this.enrichRegionEntries(viewEntries, entityIds);
		case "regionPlayers":
			return await this.enrichPlayerEntries(viewEntries, entityIds);
		case "regionAlliances":
			return await this.enrichAllianceEntries(viewEntries, entityIds, mode);
		default:
			return [];
		}
	}

	private async enrichPlayerEntries(viewEntries: any[], userIds: number[]): Promise<LeaderboardEntry[]> {
		const users = await prisma.user.findMany({
			where: { id: { in: userIds } },
			select: {
				id: true,
				name: true,
				nickname: true,
				allianceId: true,
				equippedFlag: true,
				picture: true,
				discord: true,
				// Lifetime count, for the badge fields; the row shows the period's count.
				pixelsPainted: true,
				alliance: { select: { name: true } }
			}
		});

		const userMap = new Map(users.map(u => [u.id, u]));
		const topId = await topPainterId();
		const discordHidden = await hiddenDiscordIds(prisma, users.map(user => user.id));

		return viewEntries.map(entry => {
			const user = userMap.get(entry.entityId);
			if (!user) return null;

			return {
				id: user.id,
				name: user.nickname || user.name,
				...(user.picture && { picture: user.picture }),
				...(user.allianceId && { allianceId: user.allianceId }),
				...(user.alliance?.name && { allianceName: user.alliance.name }),
				...(user.equippedFlag && { equippedFlag: user.equippedFlag }),
				...(user.discord && !discordHidden.has(user.id) && { discord: user.discord }),
				pixelsPainted: entry.pixelsPainted,
				...badgeFields(user.id, user.pixelsPainted, topId)
			};
		})
			.filter(Boolean) as LeaderboardEntry[];
	}

	private async enrichAllianceEntries(viewEntries: any[], allianceIds: number[], mode?: LeaderboardMode): Promise<LeaderboardEntry[]> {
		const alliances = await prisma.alliance.findMany({
			where: { id: { in: allianceIds } },
			select: { id: true, name: true, pixelsPainted: true }
		});

		const allianceMap = new Map(alliances.map(a => [a.id, a]));

		return viewEntries.map(entry => {
			const alliance = allianceMap.get(entry.entityId);
			if (!alliance) return null;

			return {
				id: alliance.id,
				name: alliance.name,
				pixelsPainted: mode === "all-time" ? alliance.pixelsPainted : entry.pixelsPainted
			};
		})
			.filter(Boolean) as LeaderboardEntry[];
	}

	private async enrichCountryEntries(viewEntries: any[], _countryIds: number[]): Promise<LeaderboardEntry[]> {
		return viewEntries.map(entry => ({
			id: entry.entityId,
			pixelsPainted: entry.pixelsPainted
		}));
	}

	private async enrichRegionEntries(viewEntries: any[], cityIds: number[]): Promise<LeaderboardEntry[]> {
		const regions = await prisma.region.findMany({
			where: { cityId: { in: cityIds } },
			select: {
				id: true,
				name: true,
				cityId: true,
				number: true,
				countryId: true,
				latitude: true,
				longitude: true
			}
		});

		const regionMap = new Map(regions.map(r => [r.cityId, r]));

		return viewEntries.map(entry => {
			const region = regionMap.get(entry.entityId);
			if (!region) return null;

			return {
				id: region.id,
				name: region.name,
				pixelsPainted: entry.pixelsPainted,
				cityId: region.cityId,
				number: region.number,
				countryId: region.countryId,
				lastLatitude: Number(region.latitude),
				lastLongitude: Number(region.longitude)
			};
		})
			.filter(Boolean) as LeaderboardEntry[];
	}

	private async getRegionLeaderboardByCountry(mode: LeaderboardMode, countryId: number, limit: number, snapshotTime?: Date): Promise<LeaderboardEntry[]> {
		const cacheKey = this.getCacheKey("region", mode, countryId);
		const cached = this.memoryCache.get(cacheKey);
		if (cached && cached.items.length > 0) {
			return cached.items.slice(0, limit);
		}

		const dateFilter = this.getDateFilter(mode, snapshotTime);
		let counts: { regionCityId: number; count: bigint }[] = [];

		// Use userRegionStats for better performance
		if (mode === "all-time") {
			// For all-time, sum all pixelsPainted by regionCityId
			const stats = await prisma.userRegionStats.groupBy({
				by: ["regionCityId"],
				_sum: { pixelsPainted: true },
				where: {
					regionCityId: { gt: 0 },
					regionCountryId: countryId
				},
				orderBy: { _sum: { pixelsPainted: "desc" } },
				take: limit
			});

			counts = stats.map(stat => ({
				regionCityId: stat.regionCityId!,
				count: BigInt(stat._sum.pixelsPainted || 0)
			}));
		} else {
			// Time modes filter on the day bucket (audit P-14): timePeriod is
			// indexed, lastPaintedAt is not, and every row's lastPaintedAt lies
			// in its timePeriod day (0 exceptions on the production copy).
			const stats = await prisma.userRegionStats.groupBy({
				by: ["regionCityId"],
				_sum: { pixelsPainted: true },
				where: {
					regionCityId: { gt: 0 },
					regionCountryId: countryId,
					...(dateFilter.paintedAt && { timePeriod: dateFilter.paintedAt })
				},
				orderBy: { _sum: { pixelsPainted: "desc" } },
				take: limit
			});

			counts = stats.map(stat => ({
				regionCityId: stat.regionCityId!,
				count: BigInt(stat._sum.pixelsPainted || 0)
			}));
		}

		if (counts.length === 0) return [];

		const cityIds = counts.map(c => c.regionCityId)
			.filter(Boolean);
		const regions = await prisma.region.findMany({
			where: { cityId: { in: cityIds } },
			select: {
				id: true,
				name: true,
				cityId: true,
				number: true,
				countryId: true,
				latitude: true,
				longitude: true
			}
		});
		const regionMap = new Map(regions.map(r => [r.cityId, r]));

		const entries: LeaderboardEntry[] = [];
		for (const current of counts) {
			if (!current) continue;
			const cityIdVal = current.regionCityId;
			if (!cityIdVal) continue;
			const reg = regionMap.get(cityIdVal);
			if (!reg) continue;
			entries.push({
				id: reg.id,
				name: reg.name,
				pixelsPainted: Number(current.count),
				cityId: reg.cityId,
				number: reg.number,
				countryId: reg.countryId,
				lastLatitude: Number(reg.latitude),
				lastLongitude: Number(reg.longitude)
			});
			if (entries.length >= limit) break;
		}

		if (entries.length > 0) {
			this.memoryCache.set(cacheKey, { items: entries, ts: Date.now() });
		}

		return entries;
	}


	private shouldUpdate(type: LeaderboardType, mode: LeaderboardMode, entityId?: number): boolean {
		const cacheKey = this.getCacheKey(type, mode, entityId);
		return this.updateQueue.has(cacheKey);
	}

	/**
	 * Adds a rebuild to the queue. False, and nothing queued, for a key that is
	 * not a global board (REBUILD_KEYS) or when the queue is full.
	 */
	private enqueue(cacheKey: string): boolean {
		if (!REBUILD_KEYS.has(cacheKey)) {
			return false;
		}
		if (!this.updateQueue.has(cacheKey) && this.updateQueue.size >= this.maxQueueSize) {
			return false;
		}
		this.updateQueue.add(cacheKey);
		return true;
	}

	private queueUpdate(type: LeaderboardType, mode: LeaderboardMode, entityId?: number): void {
		if (!this.enqueue(this.getCacheKey(type, mode, entityId))) {
			return;
		}

		if (!this.isUpdating) {
			this.processUpdateQueue();
		}
	}

	/**
	 * Works the rebuild queue until it is empty and resolves then (audit
	 * P-14): batches of `batchSize` boards, 500 ms apart, as before. A caller
	 * that comes while a drain runs gets the running drain, so the warm-up
	 * waits for all 16 boards (it waited for the first 5 and then cleared
	 * the snapshot time under the other 11).
	 */
	private processUpdateQueue(): Promise<void> {
		// Claimed BEFORE the first await (audit BUG-34c): the check-then-set
		// used to let every caller during the connection probe start a drain.
		this.drainPromise ??= this.drainUpdateQueue()
			.finally(() => {
				this.drainPromise = null;
				// A board queued while the last batch finished.
				if (this.updateQueue.size > 0 && !this.drainRetryScheduled) {
					void this.processUpdateQueue();
				}
			});
		return this.drainPromise;
	}

	private async drainUpdateQueue(): Promise<void> {
		this.isUpdating = true;
		try {
			if (!(await this.ensureConnected())) {
				console.error("Database not connected, retrying in 1s");
				this.drainRetryScheduled = true;
				setTimeout(() => {
					this.drainRetryScheduled = false;
					void this.processUpdateQueue();
				}, 1000);
				return;
			}

			while (this.updateQueue.size > 0) {
				const batch: { type: LeaderboardType; mode: LeaderboardMode; entityId?: number }[] = [];
				while (this.updateQueue.size > 0 && batch.length < this.batchSize) {
					const cacheKey = this.updateQueue.values()
						.next().value;
					if (!cacheKey) break;

					this.updateQueue.delete(cacheKey);

					const [type, mode, entityIdStr] = cacheKey.split(":");
					const entityId = entityIdStr === "all" ? undefined : Number.parseInt(entityIdStr ?? "0");

					const item: { type: LeaderboardType; mode: LeaderboardMode; entityId?: number } = {
						type: type as LeaderboardType,
						mode: mode as LeaderboardMode
					};
					if (entityId !== undefined) {
						item.entityId = entityId;
					}
					batch.push(item);
				}

				// Read before the rebuilds, so a change during a rebuild counts as
				// a change at the next drain.
				const snapshotTime = this.warmupSnapshotTime ?? undefined;
				let signature: string | null = null;
				try {
					signature = await this.statsSignature();
				} catch (error) {
					console.error("[LeaderboardService] stats signature failed, rebuilding every board:", error);
				}

				for (const { type, mode, entityId } of batch) {
					try {
						await this.rebuildIfChanged(type, mode, entityId, snapshotTime, signature);
						this.processedCount++;
					} catch (error) {
						console.error(`Error updating leaderboard ${type}:${mode}:${entityId || "all"}:`, error);
					}
				}

				if (this.updateQueue.size > 0) {
					await new Promise(resolve => setTimeout(resolve, 500));
				}
			}
		} finally {
			this.isUpdating = false;
		}
	}

	/**
	 * A cheap fingerprint of everything the global boards are built from
	 * (audit P-14): today's and yesterday's stats rows through the timePeriod
	 * index (every paint writes today's row), the row count and highest id
	 * (alliance re-stamps and merges), the alliance counters, and the
	 * in-process count of wipe and restore chunks (they move rows of any day).
	 */
	private async statsSignature(): Promise<string> {
		const recentFrom = new Date(dayBucket()
			.getTime() - 24 * 60 * 60 * 1000);
		const [row] = await prisma.$queryRaw<Record<string, unknown>[]>`
			SELECT
				(SELECT COUNT(*) FROM UserRegionStats) AS n,
				(SELECT MAX(id) FROM UserRegionStats) AS maxId,
				(SELECT COUNT(*) FROM Alliance) AS alliances,
				(SELECT COALESCE(SUM(pixelsPainted), 0) FROM Alliance) AS alliancePixels,
				COUNT(*) AS recentRows,
				COALESCE(SUM(pixelsPainted), 0) AS recentPixels,
				MAX(lastPaintedAt) AS recentLast
			FROM UserRegionStats WHERE timePeriod >= ${recentFrom}
		`;
		const values = ["n", "maxId", "alliances", "alliancePixels", "recentRows", "recentPixels", "recentLast"].map((key) => {
			const value = row?.[key];
			return value instanceof Date ? String(value.getTime()) : String(value);
		});
		return [...values, String(moderationStatsVersion())].join(":");
	}

	/**
	 * Rebuilds one board unless the view already holds it (audit P-14): the
	 * stats signature and the window start are the same as at its last
	 * rebuild. A board is rebuilt at least every FORCED_REBUILD_MS, which
	 * covers writes the signature cannot see (another process, a hand edit).
	 */
	private async rebuildIfChanged(type: LeaderboardType, mode: LeaderboardMode, entityId: number | undefined, snapshotTime: Date | undefined, signature: string | null): Promise<boolean> {
		const key = this.getCacheKey(type, mode, entityId);
		const windowStart = (this.getDateFilter(mode, snapshotTime).paintedAt?.gte as Date | undefined)?.getTime() ?? 0;
		const last = this.lastBuilt.get(key);
		if (signature !== null && last && last.signature === signature && last.windowStart === windowStart &&
			Date.now() - last.at < LeaderboardService.FORCED_REBUILD_MS) {
			return false;
		}
		await this.updateLeaderboardView(type, mode, entityId, snapshotTime);
		await this.refreshCache(type, mode, entityId);
		if (signature === null) {
			this.lastBuilt.delete(key);
		} else {
			this.lastBuilt.set(key, { signature, windowStart, at: Date.now() });
		}
		return true;
	}

	private async updateLeaderboardView(
		type: LeaderboardType,
		mode: LeaderboardMode,
		_entityId?: number,
		snapshotTime?: Date
	): Promise<void> {
		const dateFilter = this.getDateFilter(mode, snapshotTime);

		switch (type) {
		case "player":
			await this.updatePlayerLeaderboard(mode, dateFilter);
			break;
		case "alliance":
			await this.updateAllianceLeaderboard(mode, dateFilter);
			break;
		case "country":
			await this.updateCountryLeaderboard(mode, dateFilter);
			break;
		case "region":
			await this.updateRegionLeaderboard(mode, dateFilter);
			break;
		case "regionPlayers":
		case "regionAlliances":
			// These now use real-time UserRegionStats data, no need to update LeaderboardView
			break;
		}
	}

	private async refreshCache(type: LeaderboardType, mode: LeaderboardMode, entityId?: number): Promise<void> {
		const key = this.getCacheKey(type, mode, entityId);
		const items = await this.getFromView(type, mode, entityId, 50);
		if (items.length > 0) {
			this.memoryCache.set(key, { items, ts: Date.now() });
		}
	}

	private getDateFilter(mode: LeaderboardMode, snapshotTime?: Date): any {
		const now = snapshotTime || new Date();

		switch (mode) {
		case "today":
			return { paintedAt: { gte: dayBucket(now) } };
		case "week":
			return { paintedAt: { gte: startOfUtcWeekWindow(now) } };
		case "month":
			return { paintedAt: { gte: startOfUtcMonth(now) } };
		case "all-time":
			return {};
		default:
			return {};
		}
	}

	private async updatePlayerLeaderboard(mode: LeaderboardMode, dateFilter: any): Promise<void> {
		if (mode === "all-time") {
			// For all-time, we don't need to store in leaderboardView since we query directly from user table
			return;
		}

		// Use userRegionStats for better performance; the window filters on
		// the indexed day bucket (audit P-14).
		const stats = await prisma.userRegionStats.groupBy({
			by: ["userId"],
			_sum: { pixelsPainted: true },
			where: {
				...(dateFilter.paintedAt && { timePeriod: dateFilter.paintedAt })
			},
			orderBy: { _sum: { pixelsPainted: "desc" } },
			take: 50
		});

		const entries = stats
			.filter(stat => stat.userId != null && (stat._sum.pixelsPainted || 0) > 0) // Filter out users with 0 pixels
			.map((stat, index) => ({
				type: "player" as const,
				mode,
				entityId: stat.userId!,
				rank: index + 1,
				pixelsPainted: stat._sum.pixelsPainted || 0
			}));

		// Use helper function to avoid deleteMany deadlocks
		await this.updateLeaderboardEntries("player", mode, entries);
	}

	private async updateAllianceLeaderboard(mode: LeaderboardMode, dateFilter: any): Promise<void> {
		if (mode === "all-time") {
			// For all-time, use alliance.pixelsPainted which is now correctly calculated
			const allianceStats = await prisma.alliance.findMany({
				where: { pixelsPainted: { gt: 0 } },
				orderBy: { pixelsPainted: "desc" },
				take: 50,
				select: { id: true, pixelsPainted: true }
			});

			const entries = allianceStats.map((alliance, index) => ({
				type: "alliance" as const,
				mode,
				entityId: alliance.id,
				rank: index + 1,
				pixelsPainted: alliance.pixelsPainted
			}));

			// Use helper function to avoid deleteMany deadlocks
			await this.updateLeaderboardEntries("alliance", mode, entries);
			return;
		}

		// One grouped query over the day-bucketed stats rows (audit D6/B3-10).
		// The old code took 50 arbitrary alliances and then counted every
		// member's pixels one by one, so a busy alliance outside those 50
		// never appeared and the board cost hundreds of queries per minute.
		const periodStart = dateFilter?.paintedAt?.gte as Date | undefined;
		const stats = await prisma.userRegionStats.groupBy({
			by: ["allianceId"],
			where: {
				allianceId: { gt: 0 },
				...(periodStart ? { timePeriod: { gte: periodStart } } : {})
			},
			_sum: { pixelsPainted: true },
			orderBy: { _sum: { pixelsPainted: "desc" } },
			take: 50
		});

		const entries = stats
			.filter(stat => (stat._sum.pixelsPainted ?? 0) > 0)
			.map((stat, index) => ({
				type: "alliance" as const,
				mode,
				entityId: stat.allianceId,
				rank: index + 1,
				pixelsPainted: stat._sum.pixelsPainted ?? 0
			}));

		// Use helper function to avoid deleteMany deadlocks
		await this.updateLeaderboardEntries("alliance", mode, entries);
	}

	private async updateCountryLeaderboard(mode: LeaderboardMode, dateFilter: any): Promise<void> {
		// Use userRegionStats for better performance
		let counts: { regionCountryId: number; count: bigint }[] = [];

		if (mode === "all-time") {
			// For all-time, sum all pixelsPainted by regionCountryId
			const stats = await prisma.userRegionStats.groupBy({
				by: ["regionCountryId"],
				_sum: { pixelsPainted: true },
				where: {
					regionCountryId: { gt: 0 }
				},
				orderBy: { _sum: { pixelsPainted: "desc" } },
				take: 50
			});

			counts = stats.map(stat => ({
				regionCountryId: stat.regionCountryId!,
				count: BigInt(stat._sum.pixelsPainted || 0)
			}));
		} else {
			// For time-based modes, filter on the indexed day bucket (audit P-14)
			const stats = await prisma.userRegionStats.groupBy({
				by: ["regionCountryId"],
				_sum: { pixelsPainted: true },
				where: {
					regionCountryId: { gt: 0 },
					...(dateFilter.paintedAt && { timePeriod: dateFilter.paintedAt })
				},
				orderBy: { _sum: { pixelsPainted: "desc" } },
				take: 50
			});

			counts = stats.map(stat => ({
				regionCountryId: stat.regionCountryId!,
				count: BigInt(stat._sum.pixelsPainted || 0)
			}));
		}

		const entries = counts
			.filter(c => c.regionCountryId != null && c.count > 0)
			.map((c, index) => ({
				type: "country" as const,
				mode,
				entityId: c.regionCountryId,
				rank: index + 1,
				pixelsPainted: Number(c.count)
			}));

		// Use helper function to avoid deleteMany deadlocks
		await this.updateLeaderboardEntries("country", mode, entries);
	}

	private async updateRegionLeaderboard(mode: LeaderboardMode, dateFilter: any): Promise<void> {
		// Use userRegionStats for better performance
		let counts: { regionCityId: number; count: bigint }[] = [];

		if (mode === "all-time") {
			// For all-time, sum all pixelsPainted by regionCityId
			const stats = await prisma.userRegionStats.groupBy({
				by: ["regionCityId"],
				_sum: { pixelsPainted: true },
				where: {
					regionCityId: { gt: 0 }
				},
				orderBy: { _sum: { pixelsPainted: "desc" } },
				take: 50
			});

			counts = stats.map(stat => ({
				regionCityId: stat.regionCityId!,
				count: BigInt(stat._sum.pixelsPainted || 0)
			}));
		} else {
			// For time-based modes, filter on the indexed day bucket (audit P-14)
			const stats = await prisma.userRegionStats.groupBy({
				by: ["regionCityId"],
				_sum: { pixelsPainted: true },
				where: {
					regionCityId: { gt: 0 },
					...(dateFilter.paintedAt && { timePeriod: dateFilter.paintedAt })
				},
				orderBy: { _sum: { pixelsPainted: "desc" } },
				take: 50
			});

			counts = stats.map(stat => ({
				regionCityId: stat.regionCityId!,
				count: BigInt(stat._sum.pixelsPainted || 0)
			}));
		}

		const entries = counts
			.filter(c => c.regionCityId != null && c.count > 0)
			.map((c, index) => ({
				type: "region" as const,
				mode,
				entityId: c.regionCityId,
				rank: index + 1,
				pixelsPainted: Number(c.count)
			}));

		// Use helper function to avoid deleteMany deadlocks
		await this.updateLeaderboardEntries("region", mode, entries);
	}


	async invalidateLeaderboard(type: LeaderboardType, mode?: LeaderboardMode, entityId?: number): Promise<void> {
		const cacheKey = this.getCacheKey(type, mode ?? "all-time", entityId);

		// Clear cache for region leaderboards since we have real-time data
		if (type === "regionPlayers" || type === "regionAlliances") {
			this.memoryCache.delete(cacheKey);
		}

		if (type === "region" && entityId) {
			this.memoryCache.delete(cacheKey);
		}

		// Only a global board is rebuilt (audit X-15); per-entity boards are
		// real-time or read from the global views.
		const isNew = !this.updateQueue.has(cacheKey);
		if (!this.enqueue(cacheKey)) {
			return;
		}

		if (isNew) {
			this.queuedCount++;
		}

		const now = Date.now();
		if (now - this.lastUpdate > this.updateInterval) {
			this.lastUpdate = now;
			if (!this.isUpdating) {
				this.processUpdateQueue();
			}
		}
	}

	getStats(): { queued: number; processed: number; queueSize: number; cacheSize: number } {
		return {
			queued: this.queuedCount,
			processed: this.processedCount,
			queueSize: this.updateQueue.size,
			cacheSize: this.memoryCache.size
		};
	}

	async warmupGlobalLeaderboards(): Promise<void> {
		if (this.isWarmingUp) {
			return;
		}

		this.isWarmingUp = true;
		const startTime = Date.now();
		const timeout = 5 * 60 * 1000;
		let timeoutId: NodeJS.Timeout | null = null;

		try {
			const warmupPromise = (async () => {
				const modes: LeaderboardMode[] = ["today", "week", "month", "all-time"];
				const types: LeaderboardType[] = ["player", "alliance", "country", "region"];

				this.warmupSnapshotTime = new Date();

				for (const type of types) {
					for (const mode of modes) {
						this.queueUpdate(type, mode);
					}
				}

				// The drain resolves when the queue is empty, so every board of
				// this warm-up is built with its snapshot time (audit P-14). A
				// drain that was just ending when the boards were queued is
				// followed by one more.
				await this.processUpdateQueue();
				if (this.updateQueue.size > 0) {
					await this.processUpdateQueue();
				}
			})();

			const timeoutPromise = new Promise<never>((_, reject) => {
				timeoutId = setTimeout(() => {
					reject(new Error(`Warmup timeout after ${timeout}ms`));
				}, timeout);
			});

			await Promise.race([warmupPromise, timeoutPromise]);

			// const duration = Date.now() - startTime;
			// console.log(`[LeaderboardService] Warmup completed in ${duration}ms`);
		} catch (error) {
			const duration = Date.now() - startTime;
			console.error(`[LeaderboardService] Warmup failed after ${duration}ms:`, error);
			throw error;
		} finally {
			if (timeoutId) {
				clearTimeout(timeoutId);
			}
			this.isWarmingUp = false;
			this.warmupSnapshotTime = null;
		}
	}


	async initializeAllLeaderboards(): Promise<void> {
		const types: LeaderboardType[] = ["player", "alliance", "country", "region"];

		// Create snapshot timestamp for consistent data across all modes
		const snapshotTime = new Date();

		// Initialize leaderboards
		// Players & Alliances: only today, week, month (all-time queries directly)
		// Countries & Regions: all modes including all-time (no direct field)
		for (const type of types) {
			if (type === "player" || type === "alliance") {
				// Only today, week, month for players/alliances
				const modes: LeaderboardMode[] = ["today", "week", "month"];
				for (const mode of modes) {
					await this.updateLeaderboardView(type, mode, undefined, snapshotTime);
					await this.refreshCache(type, mode);
				}
			} else {
				// All modes for countries/regions
				const modes: LeaderboardMode[] = ["today", "week", "month", "all-time"];
				for (const mode of modes) {
					await this.updateLeaderboardView(type, mode, undefined, snapshotTime);
					await this.refreshCache(type, mode);
				}
			}
		}
	}
}

export const leaderboardService = new LeaderboardService();

