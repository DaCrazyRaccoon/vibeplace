/**
 * Shape of tests/data/fixtures/preview-sample.json — the expected numbers of
 * the synthetic preview sample. fixtures/build-preview-sample.ts generates the
 * rows and computes these numbers from the same in-memory data; the tests in
 * this folder compute them again with SQL after the restore.
 */
import type { RowChecksum, TileChecksum, UserChecksumRow } from "./checksums.js";

export interface SidecarSource {
	/** Always "synthetic": every row is generated; nothing comes from a real database. */
	kind: "synthetic";
	/** The script that wrote the fixture. */
	generator: string;
	/** Seed of the generator: the same seed writes the same bytes. */
	seed: number;
	/** Every generated timestamp is before this instant (ISO 8601). */
	referenceTime: string;
}

export interface SidecarSample {
	tiles: { x: number; y: number }[];
	/** Raw SQL fragment that selects the sampled Pixel rows (all Pixel rows of the fixture). */
	pixelsWhere: string;
	pixelLimit: number;
	/** Region rows with id 1 … regionFiller are filler: far from the sample and referenced by nothing. */
	regionFiller: number;
}

export interface SidecarUserDetail {
	id: number;
	nickname: string | null;
	banned: boolean;
	verified: boolean;
	allianceId: number | null;
	allianceRole: string;
	favoriteLocations: number;
	currentCharges: number;
	maxCharges: number;
	emailVerified: boolean;
	hasEmail: boolean;
	pictureLength: number;
	equippedFlag: number;
	discord: string | null;
	discordUserId: string | null;
	extraColorsBitmap: number;
}

export interface SidecarRegion {
	id: number;
	cityId: number;
	name: string;
	number: number;
	countryId: number;
}

export interface SidecarSamplePixel {
	id: number;
	season: number;
	tileX: number;
	tileY: number;
	x: number;
	y: number;
	colorId: number;
	paintedBy: number;
	regionCityId: number | null;
	regionCountryId: number | null;
	paintedAt: string;
	painterName: string;
	painterNickname: string | null;
	painterBanned: boolean;
	painterVerified: boolean;
	painterEquippedFlag: number;
	painterDiscord: string | null;
	painterDiscordUserId: string | null;
	painterHasPicture: boolean;
	painterAllianceId: number | null;
	allianceName: string | null;
	regionId: number | null;
	regionName: string | null;
	regionNumber: number | null;
}

export interface SidecarLeaderboardRow {
	id: number;
	type: string;
	mode: string;
	entityId: number;
	rank: number;
	pixelsPainted: number;
}

/** Named facts of the generated data that the API tests look up. */
export interface SidecarFacts {
	/** Password of every fixture account (constants.ts FIXTURE_PASSWORD). */
	password: string;
	/** EMAIL_ENCRYPTION_KEY of the stored ciphertexts (constants.ts FIXTURE_EMAIL_KEY). */
	emailKey: string;
	/** Plaintext (normalised) of every stored email, by login name. The rows hold only enc:v1 ciphertext. */
	emails: Record<string, string>;
	/** Login name of the user whose stored charge count is below the maximum and fully recharged by now. */
	rechargeUser: string;
	/** The city where only player1 painted; one of player1's stats rows there names a deleted alliance. */
	soloCity: SidecarRegion;
	/** The country with the most cities in the sample. */
	busyCountryId: number;
	/** An unpainted pixel of the first sample tile and the region the app must report for it. */
	emptyPixel: { tileX: number; tileY: number; x: number; y: number; region: SidecarRegion };
	/** A tile without a Tile row (the blank-tile tests). */
	absentTile: { x: number; y: number };
}

export interface PreviewSampleSidecar {
	source: SidecarSource;
	sample: SidecarSample;
	/** Fixture table -> row count. */
	tables: Record<string, number>;
	pixels: RowChecksum;
	pixelsPerTile: { tileX: number; tileY: number; count: number; cities: number }[];
	tiles: TileChecksum[];
	users: UserChecksumRow[];
	userDetails: SidecarUserDetail[];
	alliances: { id: number; name: string; pixelsPainted: number }[];
	leaderboardView: SidecarLeaderboardRow[];
	/** Region rows for every city referenced by the pixels, the stats tables and the leaderboard view. */
	regions: SidecarRegion[];
	/** Distinct non-null regionCityId of the sampled pixels. */
	pixelRegionCityIds: number[];
	samplePixels: SidecarSamplePixel[];
	stats: {
		userRegionStats: number;
		userRegionStatsDaily: number;
		/** UserRegionStats rows whose allianceId points to no Alliance row. */
		orphanAllianceStatsRows: number;
		zeroCityStatsRows: number;
	};
	facts: SidecarFacts;
}
