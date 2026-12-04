import { PrismaClient, type Region as RegionRow } from "@prisma/client";
import { TILE_SIZE } from "../config/pixel.js";
import { brandName } from "../config/env.js";

export interface Region {
	id: number;
	cityId: number;
	name: string;
	number: number;
	countryId: number;
	flagId: number;
}

interface Point {
	latitude: number;
	longitude: number;
	id: number;
	cityId: number;
	name: string;
	number: number;
	countryId: number;
}

export class RegionService {
	constructor(private prisma: PrismaClient) {}

	private static indexLoaded = false;
	private static indexLoadingPromise: Promise<void> | null = null;
	private static kd: { nearest: (pt: { latitude: number; longitude: number }) => Point | null } | null = null;
	private static async ensureIndex(prisma: PrismaClient): Promise<void> {
		if (RegionService.indexLoaded) return;
		if (RegionService.indexLoadingPromise) {
			await RegionService.indexLoadingPromise;
			return;
		}
		RegionService.indexLoadingPromise = (async () => {
			const rows = await prisma.region.findMany({
				select: {
					id: true,
					cityId: true,
					name: true,
					number: true,
					countryId: true,
					latitude: true,
					longitude: true
				}
			});
			// Build a lightweight KD-Tree (2D) for fast nearest lookup (lazy version no lib)
			const pts: Point[] = rows.map(r => ({
				latitude: r.latitude as unknown as number,
				longitude: r.longitude as unknown as number,
				id: r.id,
				cityId: r.cityId,
				name: r.name,
				number: r.number,
				countryId: r.countryId
			}));

			interface Node { p: Point; axis: 0 | 1; left: Node | null; right: Node | null }

			function build(points: Point[], depth: number): Node | null {
				if (points.length === 0) return null;
				const axis: 0 | 1 = (depth % 2) as 0 | 1;
				points.sort((a, b) => (axis === 0 ? a.latitude - b.latitude : a.longitude - b.longitude));
				const mid = Math.floor(points.length / 2);
				const node: Node = {
					p: points[mid] as Point,
					axis,
					left: build(points.slice(0, mid), depth + 1),
					right: build(points.slice(mid + 1), depth + 1)
				};
				return node;
			}
			const root = build(pts, 0);
			function sq(a: number) { return a * a }
			function dist2(a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }) {
				return sq(a.latitude - b.latitude) + sq(a.longitude - b.longitude);
			}
			function nearest(pt: { latitude: number; longitude: number }): Point | null {
				let best: Point | null = null;
				let bestD = Number.POSITIVE_INFINITY;
				function search(node: Node | null) {
					if (!node) return;
					const np = node.p as Point;
					const d = dist2(pt, np);
					if (d < bestD) { bestD = d; best = np }
					const axis = node.axis;
					const delta = (axis === 0 ? pt.latitude - np.latitude : pt.longitude - np.longitude);
					const first = delta < 0 ? node.left : node.right;
					const second = delta < 0 ? node.right : node.left;
					search(first);
					if (delta * delta < bestD) search(second);
				}
				search(root);
				return best;
			}
			RegionService.kd = { nearest: (pt) => nearest(pt) };

			RegionService.indexLoaded = true;
		})()
			.finally(() => {
				RegionService.indexLoadingPromise = null;
			});
		await RegionService.indexLoadingPromise;
	}

	static pixelsToCoordinates(tile: [number, number], pixel: [number, number], { tileSize, canonicalZ }: { tileSize?: number; canonicalZ?: number } = {}): { latitude: number; longitude: number } {
		const [tileX, tileY] = tile;
		const [pixelX, pixelY] = pixel;

		tileSize ??= TILE_SIZE;
		canonicalZ ??= 11;
		const worldPixels = tileSize * Math.pow(2, canonicalZ);

		const [globalX, globalY] = [tileX * tileSize + pixelX + 0.5, tileY * tileSize + pixelY + 0.5];
		const [normX, normY] = [globalX / worldPixels, globalY / worldPixels];

		const longitude = normX * 360 - 180;
		const latitude = Math.atan(Math.sinh(Math.PI * (1 - 2 * normY))) * 180 / Math.PI;

		return { latitude, longitude };
	}

	async getRegionForCoordinates(tile: [number, number], pixel: [number, number]): Promise<Region> {
		// The KD-tree answers in microseconds once loaded; the per-cell result
		// cache that used to sit here grew without bound (audit P28).
		await RegionService.ensureIndex(this.prisma);
		return RegionService.regionAt(tile, pixel);
	}

	/**
	 * A synchronous lookup with the same answers as getRegionForCoordinates,
	 * for callers that resolve many pixels (audit P-43): the paint path awaits
	 * the index once instead of one promise per pixel.
	 */
	async regionLookup(): Promise<(tile: [number, number], pixel: [number, number]) => Region> {
		await RegionService.ensureIndex(this.prisma);
		return RegionService.regionAt;
	}

	/** Nearest region of one pixel; the index must be loaded. */
	private static regionAt(tile: [number, number], pixel: [number, number]): Region {
		const { latitude, longitude } = RegionService.pixelsToCoordinates(tile, pixel);
		// No fallback search (audit S14): the KD-tree holds every region once loaded.
		const nearest = RegionService.kd?.nearest({ latitude, longitude });
		if (nearest) {
			return {
				id: nearest.id,
				cityId: nearest.cityId,
				name: nearest.name,
				number: nearest.number,
				countryId: nearest.countryId,
				flagId: nearest.countryId
			};
		}

		return {
			id: 0,
			cityId: 0,
			name: brandName(),
			number: 1,
			countryId: 13,
			flagId: 13
		};
	}

	/**
	 * Regions whose name equals the query: an equality lookup on the B-tree
	 * index Region_name_btree_idx (audit P-45; 0.06 ms instead of 10.7 ms
	 * through FULLTEXT). The old FULLTEXT phrase filter also missed names
	 * made of digits, of short words or of stop words (its character class
	 * held the range "+-<", which removed digits and , . / : ;).
	 */
	private async findExactByName(query: string): Promise<RegionRow[]> {
		return await this.prisma.region.findMany({
			where: { name: query },
			orderBy: { population: "desc" },
			take: 5
		});
	}

	public async findRegionsByQuery(query: string): Promise<Point[]> {
		const queryLowercase = query.toLowerCase();
		// Exact-name matches are fetched on their own (audit P32): a small
		// town whose name IS the query used to be pushed out by 20 larger
		// places that merely contain it.
		const [exact, containing] = await Promise.all([
			this.findExactByName(query),
			this.prisma.region.findMany({
				where: {
					name: { contains: queryLowercase }
				},
				orderBy: {
					population: "desc"
				},
				take: 20
			})
		]);
		const seen = new Set(exact.map(r => r.id));
		const results = [...exact, ...containing.filter(r => !seen.has(r.id))];

		// Sort by relevance: exact match -> population -> starts with -> name length
		const sorted = results.sort((a, b) => {
			const aName = a.name.toLowerCase();
			const bName = b.name.toLowerCase();

			const aExact = aName === queryLowercase ? 0 : 1;
			const bExact = bName === queryLowercase ? 0 : 1;
			if (aExact !== bExact) {
				return aExact - bExact;
			}

			const aStarts = aName.startsWith(queryLowercase) ? 0 : 1;
			const bStarts = bName.startsWith(queryLowercase) ? 0 : 1;
			if (aStarts !== bStarts) {
				return aStarts - bStarts;
			}

			const aPopulation = a.population ?? 0;
			const bPopulation = b.population ?? 0;
			if (aPopulation !== bPopulation) {
				return bPopulation - aPopulation;
			}

			return aName.length - bName.length;
		})
			.slice(0, 10);

		return sorted.map(item => ({
			latitude: item.latitude,
			longitude: item.longitude,
			id: item.id,
			cityId: item.cityId,
			name: item.name,
			number: item.number,
			countryId: item.countryId,
			flagId: item.countryId
		}));
	}
}
