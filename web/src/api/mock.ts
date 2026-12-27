/**
 * In-browser mock adapter — the default backend for development/demo
 * (VITE_API_MODE !== "real"). Implements the full OpenplaceApi surface with
 * realistic seeded data and persists world/user mutations to localStorage so
 * a demo session stays coherent across reloads.
 *
 * Server quirks (string "true", …) are intentionally NOT reproduced here —
 * the mock returns clean data; the real client normalizes quirks at the
 * boundary in client.ts.
 *
 * Dev login (documented for the login-page switcher): seeded usernames are
 *   "demo"      — normal player (droplets, paid colors, flags, Owls alliance)
 *   "moderator" — moderation workspace access
 *   "admin"     — admin area access
 *   "owner"     — admin rights; only the owner changes the owner
 *   "griefer"   — banned (can log in and appeal, like the real server; paint → 451)
 *   "timeout"   — active 2-day timeout (can log in; paint → 451)
 * Any password is accepted for seeded users (mock only, obviously).
 *
 * The rules follow the backend routes (audit T-18); src/test/api/
 * adapter-contract.test.ts runs one assertion set on this adapter and on the
 * real client.
 */
import { clashTeamColors, clashTeamName, type ClashTeam } from "@/game/clash";
import {
  ApiError,
  AREA_PIXELS_CAP,
  AREA_PIXELS_MAX_USERS,
  BAN_REASON_MESSAGES,
  PRODUCT_FLAG,
  PRODUCT_MAX_CHARGES,
  PRODUCT_PAID_COLOR,
  PRODUCT_PAINT_CHARGES,
  STORE_PRODUCTS,
  type AdminAllianceFull,
  type AdminAllianceMember,
  type AdminActivity,
  type StatusSummary,
  type MaintenanceState,
  type AdminAllianceSummary,
  type AdminUserDetail,
  type Alliance,
  type Appeal,
  type AuditLogEntry,
  type BanReason,
  type BanWave,
  type CheckoutSession,
  type LeaderboardEntry,
  type LeaderboardMode,
  type MeProfile,
  type ModeratorTicket,
  type TicketMessage,
  type DiscordTicketThread,
  type PaintRequest,
  type PixelDeletionBatch,
  type PixelInfo,
  type PurchaseRecord,
  type RegionInfo,
  type ReportUserRequest,
  type ChatReportContext,
  type TicketReport,
  type TicketResolution,
  type TicketUserSummary,
  type UserRole,
  type UserTickets,
} from "./types";
import type { TemplateLimits, TemplateMeta, TemplateWriteRequest } from "./types";
import type { RestoreRequest, TemplateRestorePreview } from "./types";
import { MAX_RESTORE_REQUEST_AREA } from "./types";
import type { PaletteColorPatch, PaletteEntry } from "./types";
import type { ActivityHeatmap, BotFlag, HeatmapWindow } from "./types";
import type { OpenplaceApi } from "./interface";
import { createSocialMock, mockMeSocialFields, playerMessages, seedSocialState, type MockSocialState, type SocialWorld } from "./mock-social";
import { createLinkFormMock, lockSocialActions, mockFormLinked, mockLinkRequiredError, mockMeLinkFields, seedLinkState, type LinkWorld, type MockLinkState } from "./mock-link-form";
import {
  advanceMockEvents,
  initialMockState,
  isGameEventType,
  joinMockClash,
  mockClashRule,
  mockPublicView,
  mockNoticeHtml,
  mockStartLines,
  mockTreasurePaint,
  runningEvents,
  settleMockEvent,
  targetsCenter,
  tilesCenter as eventTilesCenter,
  usesTargets,
  validateMockEventConfig,
  type MockEventRecord,
  type MockEventTarget,
  type MockEventWorld,
} from "./mock-events";

/** Server routes/game-event.ts: the recharge of an event's boost. */
const MOCK_COOLDOWN_RANGE = "The event cooldown must be a whole number of seconds from 1 to 30";
const mockValidCooldown = (ms: unknown) => typeof ms === "number" && Number.isInteger(ms) && ms % 1000 === 0 && ms >= 1000 && ms <= 30_000;
const mockCooldownText = (ms = 2000) => `${ms / 1000} ${ms === 1000 ? "second" : "seconds"}`;
import { levelForPixels } from "@/game/levels";
import { DEFAULT_PALETTE, MAX_COLOR_INDEX, PAID_PALETTE_INDEX, PALETTE, TRANSPARENT_INDEX } from "@/game/palette";
import { encodeFlagsBitmap } from "@/game/flags";
import { lngLatToTilePixel } from "@/game/coords";
import {
  allianceExtras,
  allianceImageByHash,
  claimReward,
  donateToTreasury,
  headquartersMarkers,
  payHeadquartersMove,
  progressView,
  recordPaint,
  removeAllianceImage,
  seedPaintDay,
  setAllianceImage,
  hideHeadquarters,
  showHeadquarters,
  treasuryView,
  type AllianceClaim,
  type PerksAlliance,
  type PerksUser,
} from "./mock-alliance";
import { allianceSocialExtras, chatReportContext, createAllianceSocialMock, socialDissolved, socialJoined, socialLog, consumeMockInvite, type AllianceSocialState } from "./mock-alliance-social";
import { DATASET_KEY, MOCK_DATASET, MOCK_DATASETS, type MockDataset } from "./mock-dataset";
import { applyGalleryDataset, createGalleryMock, favoriteFolderFields } from "./mock-gallery";
import { createEventsExtraMock, stressGameEvents, type EventsExtraWorld, type MockEventsExtraState } from "./mock-events-extra";
import { COUNTRIES } from "@/game/countries";
import { cleanName } from "@/templates/model";
import { NAME_PATTERN } from "@/lib/names";

type MockGameEvent = MockEventRecord;

/** Template tiles uploaded before their event exists: uploadId to tiles (memory only). */
const eventUploads = new Map<string, MockEventTarget[]>();
/** A template above this many pixels stays in memory and is gone after a reload. */
const PERSISTED_TARGET_PIXELS = 30_000;
/** Most characters of run lengths one event may add to the saved mock data. */
const PACKED_TARGET_CHARS = 400_000;

/** A tile template as run lengths, row by row: "count.colour" in base 36. */
function packTargetPixels(pixels: Record<string, number>): string {
  const grid = new Uint8Array(1_000_000);
  for (const [key, colorId] of Object.entries(pixels)) {
    const [x, y] = key.split(",").map(Number);
    grid[y * 1000 + x] = colorId;
  }
  const runs: string[] = [];
  let start = 0;
  for (let i = 1; i <= grid.length; i++) {
    if (i < grid.length && grid[i] === grid[start]) continue;
    runs.push(`${(i - start).toString(36)}.${grid[start].toString(36)}`);
    start = i;
  }
  return runs.join(",");
}

function unpackTargetPixels(runs: string): Record<string, number> {
  const pixels: Record<string, number> = {};
  let index = 0;
  for (const run of runs.split(",")) {
    const [count, color] = run.split(".");
    const length = parseInt(count, 36);
    const colorId = parseInt(color, 36);
    if (colorId !== 0) {
      for (let i = index; i < index + length; i++) pixels[`${i % 1000},${Math.floor(i / 1000)}`] = colorId;
    }
    index += length;
  }
  return pixels;
}

/* ------------------------------------------------------------------ */
/* Mock DB shape                                                      */
/* ------------------------------------------------------------------ */


/**
 * How the mock server links Discord: "oauth" (the Link Discord button, the
 * default), "code" (link codes for the Discord bot, no OAuth) or "off".
 * In the dev server `?discord=code` in the URL picks one and is remembered.
 */
export type MockDiscordMode = "oauth" | "code" | "off";
const MOCK_DISCORD_MODES: readonly MockDiscordMode[] = ["oauth", "code", "off"];
const DISCORD_MODE_KEY = "openplace:mock:discord";
/** The mock "bot" links the account this long after a code was made. */
export const MOCK_LINK_AFTER_MS = 8000;
const LINK_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const LINK_CODE_TTL_MS = 10 * 60 * 1000;
const LINK_CODES_PER_HOUR = 5;
const LONG_URL =
  "https://cdn.discordapp.com/attachments/1184729304857219072/1310928374650192938/Screenshot_2026-11-30_at_23.41.17_evidence_of_griefing_final_v2.png?ex=6751a3f2&is=67505272&hm=9c1f0f5a7d3b";
const LONG_NOTE =
  "This account has been systematically destroying the Wiśniewska-Kowalczyk family memorial artwork near Świętokrzyskie for three weeks. " +
  LONG_URL +
  " — every night between 02:00 and 05:00 UTC the same 400×300 area is overwritten with black, then the alliance rebuilds it, then it is overwritten again. ";

/** Dev-only stress dataset (mock-dataset.ts; see applyDataset at the end of this file). */
const DATASET: MockDataset = MOCK_DATASET;
const DB_KEY = DATASET === "demo" ? "openplace:mock:db:v1" : `openplace:mock:db:v1:${DATASET}`;
/** Fake network latency; none under vitest, so the adapter tests stay fast. */
const MOCK_LATENCY_MS: [number, number] = import.meta.env.MODE === "test" ? [0, 0] : readLatency();

interface MockUser {
  id: number;
  /** login name */
  username: string;
  usernameChangedAt?: string | null;
  vpnAllowed?: boolean;
  nickname: string | null;
  country: string;
  discord: string | null;
  discordUserId: string | null;
  banned: boolean;
  verified: boolean;
  suspensionReason: BanReason | null;
  /** Plaintext account-recovery code (mock only; real server stores a hash). */
  recoveryCode?: string;
  timeoutUntil: string | null;
  needsPhoneVerification: boolean;
  isCustomer: boolean;
  role: UserRole;
  pixelsPainted: number;
  droplets: number;
  maxCharges: number;
  currentCharges: number;
  chargesCooldownMs: number;
  chargesLastUpdatedAt: number;
  extraColorsBitmap: number;
  /** Paid colours outside 32..63 (absent in older persisted DBs). */
  ownedColors?: number[];
  ownedFlags: number[];
  equippedFlag: number;
  showLastPixel: boolean;
  /** "Charges are full" Discord DM; absent in a stored world from before the switch = off. */
  chargesFullDm?: boolean;
  /** Auto buy choice; absent in a stored world from before it = off. */
  autoBuyProduct?: number | null;
  /** Map rail buttons kept in view; absent or null = the default set. */
  railButtons?: string[] | null;
  picture: string | null;
  profilePictures: { id: number; url: string }[];
  allianceId: number | null;
  allianceRole: "admin" | "member";
  /** When the user joined the current alliance (absent in older persisted DBs). */
  allianceJoinedAt?: string | null;
  /** Pixels painted per UTC day, for the alliance missions (mock-alliance.ts). */
  paintDays?: PerksUser["paintDays"];
  hqBonusRemainder?: number;
  favoriteLocations: { id: number; name: string; latitude: number; longitude: number }[];
  /** Account templates (absent in older persisted DBs: seeded on first read). */
  templates?: MockTemplate[];
  createdAt: string;
  /** Linked email, stored trimmed and lower-case (mock only; the server encrypts it). */
  email?: string | null;
  emailVerified?: boolean;
  /** The open email-verification token and when it was issued (epoch ms). */
  emailToken?: string;
  emailTokenAt?: number;
  /** POST /me/email attempts in the last hour (epoch ms), for the 429 limit. */
  emailLinkAttempts?: number[];
  /** Profile pictures a staff member soft-deleted. */
  deletedPictureIds?: number[];
}

interface MockAlliance {
  id: number;
  name: string;
  description: string;
  hqLatitude: number | null;
  hqLongitude: number | null;
  pixelsPainted: number;
  invites: string[];
  bannedUserIds: number[];
  /** When each alliance ban was made, by user id (absent in older persisted DBs). */
  bannedAt?: Record<string, string>;
  /** The alliance template (absent in older persisted DBs: seeded on first read; null: none). */
  template?: MockAllianceTemplate | null;
  /** Treasury, images and the public headquarters (mock-alliance.ts; absent in older persisted DBs). */
  treasury?: PerksAlliance["treasury"];
  treasuryLog?: PerksAlliance["treasuryLog"];
  hqPublic?: boolean;
  hqShown?: boolean;
  avatar?: PerksAlliance["avatar"];
  banner?: PerksAlliance["banner"];
  createdAt: string;
  updatedAt: string;
}

interface MockAllianceTemplate {
  name: string;
  image: string;
  imageHash: string;
  imageMime: string;
  naturalW: number;
  naturalH: number;
  gx: number;
  gy: number;
  w: number;
  h: number;
  setByUserId: number;
  setAt: string;
}

interface MockPixel {
  colorId: number;
  userId: number;
  paintedAt: string;
}

/** An account template: the list fields plus the image as a data URL. */
type MockTemplate = TemplateMeta & { image: string };

const MOCK_TEMPLATE_LIMITS: TemplateLimits = { maxTemplates: 30, maxImageBytes: 2 * 1024 * 1024, maxImagePixels: 4_000_000, maxSide: 4000 };

/** Two small seed templates beside the Berlin heart, for the demo account. */
const SEED_TEMPLATE_IMAGES = {
  heart:
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAA4AAAAMCAYAAABSgIzaAAAATklEQVR42mNgQID/SBgd4JT7/1ZGBY7RFOCUgwuCAJoCFE3omjE0EcIoGknBZGlMYJDA7k9SNBGlGZcmvJoJacKqmVhNKJpJ1YSezLACAC6r0VuGHK4mAAAAAElFTkSuQmCC",
  sun: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAA0AAAAMCAYAAAC5tzfZAAAASklEQVR42mNgwAH+16v/ZyAE0BUR4hOUIGjrz7vW/9ExyRqwagRZDbMeSQEKDdOErJZ0m9A1IZuOZisDQY0wTFADyUFOduQSqwgASYyQKnCtn1wAAAAASUVORK5CYII=",
} as const;

function seedTemplates(): MockTemplate[] {
  const { tileX, tileY, x, y } = lngLatToTilePixel(13.405, 52.52);
  const gx = tileX * 1000 + x;
  const gy = tileY * 1000 + y;
  const base = { opacity: 0.7, visible: true, locked: true, aspectLock: true, easyPaint: false, disabled: [] as number[], imageMime: "image/png" };
  return [
    { ...base, id: 1, name: "Little heart", image: SEED_TEMPLATE_IMAGES.heart, imageHash: "seed-heart", naturalW: 14, naturalH: 12, w: 14, h: 12, gx: gx + 18, gy: gy - 6, sortOrder: 0, updatedAt: iso(3, 0) },
    { ...base, id: 2, name: "Sun", image: SEED_TEMPLATE_IMAGES.sun, imageHash: "seed-sun", naturalW: 13, naturalH: 12, w: 13, h: 12, gx: gx + 40, gy: gy - 6, sortOrder: 1, updatedAt: iso(3, 1) },
  ];
}

/** Dev-only stress images: one pixel, and every palette colour once (9 × 7). */
const STRESS_TEMPLATE_IMAGES = {
  dot: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mN4K6PyHwAFVAItNqYmzQAAAABJRU5ErkJggg==",
  palette: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAkAAAAHCAYAAADam2dgAAABDklEQVR42gEDAfz+AAAAAP88PDz/eHh4/9LS0v//////YAAY/+0cJP//fyf/9qoJ/wH53Tv/Bh2BAA+/rAAFLRMAdBnjAIWCEAAELTgAAzMYABVv4AABQJPk/yBkDgALWQQALmEFAN9bngAyLCAANmdAAOthgQAhHwYAArP6xQAIT0IAKhg0AF8BfAAynhEA+9ZlABrheQAZXKAA6pYUAAGchDH/KSkAACMnLgBil9sAECkQACoxKQCLtCwArIFTAMLNDQABTTG4//0RzAAwL0AAOz0tACb2cgD23O4ALkVUAJyNpAA2Li8AA9SeSIDZ574AIhrgAIugkwDmBzsAFD9iAJSlhAAQMScAGz8tAAqcV9hFHJpzAAAAAElFTkSuQmCC",
} as const;

/**
 * Templates for the dev dataset switch ("Worst case", "Empty", "One", the
 * full list). Names go up to the server's 200 characters, sizes up to its
 * 4,000,000 pixels, and one template sits on the date line.
 */
function stressTemplates(): MockTemplate[] {
  const [heart, sun] = seedTemplates();
  if (DATASET === "empty") return [];
  if (DATASET === "one") return [{ ...heart!, name: "J", image: STRESS_TEMPLATE_IMAGES.dot, imageHash: "stress-dot", naturalW: 1, naturalH: 1, w: 1, h: 1 }];
  if (DATASET === "huge") {
    return Array.from({ length: MOCK_TEMPLATE_LIMITS.maxTemplates }, (_, i) => ({
      ...(i % 2 ? sun! : heart!),
      id: i + 1,
      name: `Mural section ${i + 1} of ${MOCK_TEMPLATE_LIMITS.maxTemplates}`,
      gx: heart!.gx + (i % 6) * 20,
      gy: heart!.gy + Math.floor(i / 6) * 18,
      sortOrder: i,
    }));
  }
  const at = (i: number) => ({ gx: heart!.gx + (i % 3) * 24, gy: heart!.gy + 20 + Math.floor(i / 3) * 20 });
  const list: Array<Partial<MockTemplate> & { name: string }> = [
    {
      name: "Wiśniewska-Kowalczyk alliance banner, final version 12 (do not move it, ask Bartholomew Fitzgerald of Northwind Industries Holdings first), left half with the crest, the motto and the founding year 2026".slice(0, 200),
    },
    { name: "J", image: STRESS_TEMPLATE_IMAGES.dot, imageHash: "stress-dot", naturalW: 1, naturalH: 1, w: 1, h: 1 },
    // The largest placed size the server takes: 4,000,000 pixels.
    { name: "東京都渋谷区のピクセルアート共同制作プロジェクト本部（第二会場）", w: 4000, h: 1000, locked: false },
    { name: "bartholomew.fitzgerald_northwind-industries-holdings_logo_v12_final_FINAL(2).png", visible: false },
    { name: "👩‍👩‍👧‍👦🏳️‍🌈 Zoë", image: STRESS_TEMPLATE_IMAGES.palette, imageHash: "stress-palette", naturalW: 9, naturalH: 7, w: 9, h: 7, easyPaint: true },
    { name: "<b>bold</b> &amp; O'Neil", opacity: 0.05, image: sun!.image, imageHash: sun!.imageHash, naturalW: 13, naturalH: 12, w: 13, h: 12 },
    { name: "محمد عبد الرحمن الفلاني", gx: 2_047_994, gy: 2_047_990, locked: false },
    { name: "Nguyễn Thị Ánh Tuyết", w: 1400, h: 1200, disabled: [1, 7] },
  ];
  return list.map((entry, i) => ({ ...heart!, ...at(i), ...entry, id: i + 1, sortOrder: i, updatedAt: iso(3, i) }));
}

/** A user's templates; the demo account starts with the seed ones. */
function templatesOf(user: MockUser): MockTemplate[] {
  user.templates ??= DATASET !== "demo" ? stressTemplates() : user.username === "demo" ? seedTemplates() : [];
  return user.templates;
}

/** An alliance's template; the Owls start with the seed heart (a long name in the stress datasets). */
function allianceTemplateOf(alliance: MockAlliance): MockAllianceTemplate | null {
  if (alliance.template === undefined) {
    const [heart] = seedTemplates();
    const { image, imageHash, imageMime, naturalW, naturalH, gx, gy, w, h } = heart!;
    alliance.template =
      alliance.id !== 1 || DATASET === "empty"
        ? null
        : {
            name:
              DATASET === "demo"
                ? "Owl heart"
                : "Wiśniewska-Kowalczyk alliance banner, final version 12 (do not move it, ask Bartholomew Fitzgerald of Northwind Industries Holdings first)",
            image,
            imageHash,
            imageMime,
            naturalW,
            naturalH,
            gx,
            gy,
            w,
            h,
            setByUserId: 1,
            setAt: iso(2, 3),
          };
  }
  return alliance.template;
}

/**
 * A believable board for the mock alliance template: eight members with
 * standing pixels (one very long name, and the signed-in player), and a few
 * pixels by players outside the alliance.
 */
function mockAllianceTemplateBoard(db: MockDB, user: MockUser, template: MockAllianceTemplate) {
  const total = DATASET === "worst" ? 3_999_999 : Math.max(8, Math.round(template.w * template.h * 0.6));
  const correct = DATASET === "one" ? 1 : Math.floor(total * 0.62);
  const name = (u: MockUser) => u.nickname || u.username;
  const mates = db.users.filter((u) => u.allianceId === user.allianceId && u.id !== user.id).slice(0, 2);
  const members: { userId: number; name: string; picture?: string }[] = [
    ...mates.map((u) => ({ userId: u.id, name: name(u), ...(u.picture ? { picture: u.picture } : {}) })),
    { userId: 9001, name: "Bartholomew Fitzgerald-Montgomery of the Northwind Night Owls Painting Collective" },
    { userId: user.id, name: name(user), ...(user.picture ? { picture: user.picture } : {}) },
    { userId: 9002, name: "Nguyễn Thị Ánh Tuyết" },
    { userId: 9003, name: "محمد عبد الرحمن" },
    { userId: 9004, name: "Zoë 🎨" },
    { userId: 9005, name: "J" },
    { userId: 9006, name: "Mika" },
  ].slice(0, 8);
  const weights = [30, 22, 14, 10, 8, 6, 4, 2];
  const board = members
    .map((member, i) => {
      const pixels = Math.floor((correct * weights[i]!) / 104);
      return { ...member, pixels, percent: Math.floor((pixels / total) * 1000) / 10 };
    })
    .filter((row) => row.pixels > 0);
  const byMembers = board.reduce((sum, row) => sum + row.pixels, 0);
  return {
    progress: { total, correct, percent: correct >= total ? 100 : Math.min(99, Math.floor((correct / total) * 100)) },
    board,
    others: correct - byMembers,
  };
}

function templateMeta(template: MockTemplate): TemplateMeta {
  const { image: _image, ...meta } = template;
  return { ...meta, disabled: [...meta.disabled] };
}

/** The checks of the server's template routes (services/user-templates.ts), on the fields given. */
function checkedTemplateFields(req: Partial<TemplateWriteRequest>): Partial<MockTemplate> {
  const bad = (message: string, status = 400) => new ApiError(status, message, { error: message, status });
  const out: Partial<MockTemplate> = {};
  const whole = (value: unknown) => typeof value === "number" && Number.isFinite(value);
  if (req.name !== undefined) {
    const name = cleanName(req.name, "", 200);
    if (!name) throw bad("A template needs a name");
    out.name = name;
  }
  if (req.image !== undefined) {
    const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+=*)$/.exec(String(req.image));
    if (!match) throw bad("The template image is not a PNG, JPEG, WebP or GIF");
    if (Math.floor((match[2]!.length * 3) / 4) > MOCK_TEMPLATE_LIMITS.maxImageBytes) throw bad("The template image is too large", 413);
    out.image = req.image;
    out.imageMime = match[1]!;
    // Not a real digest: only "changed or not" matters to the app.
    let hash = 0;
    for (let i = 0; i < req.image.length; i++) hash = (hash * 31 + req.image.charCodeAt(i)) | 0;
    out.imageHash = `mock-${(hash >>> 0).toString(16)}-${req.image.length}`;
  }
  for (const key of ["w", "h"] as const) {
    if (req[key] === undefined) continue;
    if (!whole(req[key]) || req[key] < 1 || req[key] > MOCK_TEMPLATE_LIMITS.maxSide) throw bad("The template size is not valid");
    out[key] = Math.round(req[key]);
  }
  if (req.gx !== undefined) {
    if (!whole(req.gx)) throw bad("The template position is not valid");
    out.gx = ((Math.round(req.gx) % 2_048_000) + 2_048_000) % 2_048_000;
  }
  if (req.gy !== undefined) {
    if (!whole(req.gy)) throw bad("The template position is not valid");
    out.gy = Math.min(2_048_000 - 1, Math.max(0, Math.round(req.gy)));
  }
  if (req.opacity !== undefined) {
    if (!whole(req.opacity)) throw bad("The template opacity is not valid");
    out.opacity = Math.min(1, Math.max(0, req.opacity));
  }
  for (const key of ["visible", "locked", "aspectLock", "easyPaint"] as const) {
    if (req[key] !== undefined) out[key] = req[key] === true;
  }
  if (req.disabled !== undefined) {
    out.disabled = [...new Set((Array.isArray(req.disabled) ? req.disabled : []).filter((n) => Number.isInteger(n) && n >= 1 && n <= mockPalette().length))].sort((a, b) => a - b);
  }
  if (req.sortOrder !== undefined && whole(req.sortOrder)) out.sortOrder = Math.round(req.sortOrder);
  return out;
}

/** The server's limit on the placed size (width x height), checked on create and on every change. */
function checkTemplatePixels(w: number, h: number): void {
  if (w * h > MOCK_TEMPLATE_LIMITS.maxImagePixels) {
    const error = `The template is too large (at most ${MOCK_TEMPLATE_LIMITS.maxImagePixels} pixels)`;
    throw new ApiError(400, error, { error, status: 400 });
  }
}

/** Recycle-bin entry: a pixel removed by a staff tool, restorable in place. */
interface MockBinnedPixel {
  tileKey: string;
  pixelKey: string;
  pixel: MockPixel;
}

interface MockDeletionBatch {
  batchId: string;
  cause: string;
  deletedBy: number;
  deletedAt: string;
  expiresAt: string;
  pixels: MockBinnedPixel[];
  /**
   * Global-pixel bounds recorded at wipe time, like the server's
   * DeletionBatch row (absent in older persisted DBs).
   */
  bbox?: { minX: number; minY: number; maxX: number; maxY: number } | null;
}

interface MockTicket {
  id: string;
  reporterId: number;
  reportedUserId: number;
  latitude: number;
  longitude: number;
  zoom: number;
  reason: BanReason;
  notes: string;
  image: string;
  /** The report of an alliance chat message (the server tells by the missing image; the mock keeps no image at all). */
  chatReport?: boolean;
  resolution: TicketResolution | null;
  assignedReason: string | null;
  resolvedById: number | null;
  /** When the ticket was resolved (absent in older persisted DBs and the seed). */
  resolvedAt?: string;
  severe: boolean;
  createdAt: string;
  /** The conversation (absent in older persisted DBs). */
  messages?: Array<{ id: number; kind: "staff" | "player" | "note" | "warning"; authorId: number; body: string; createdAt: string }>;
  claimedById?: number;
}

interface MockNotification {
  id: number;
  userId: number;
  read: boolean;
  createdAt: string;
  type: string;
  icon: string;
  title: string;
  message: string;
  sendingUser: { id: number; name: string };
  isSystem: boolean;
  /** Game-event broadcast attachment: a map location players can jump to. */
  location?: { lat: number; lng: number; zoom: number } | null;
  /** Game-event broadcast attachment: a template share code. */
  templateCode?: string | null;
  /** The game event this broadcast announces. */
  eventId?: number | null;
  /** User ids that deleted (hid) this broadcast for themselves. */
  hiddenFor?: number[];
}

/** Visible in this user's panel — broadcasts the user deleted drop out. */
function notificationVisibleTo(n: MockNotification, userId: number): boolean {
  if (!n.isSystem) return n.userId === userId;
  return !(n.hiddenFor ?? []).includes(userId);
}

interface MockUserNote {
  id: number;
  authorId: number;
  reportedUserId: number;
  note: string;
  createdAt: string;
}

interface MockCity {
  regionId: number;
  cityId: number;
  name: string;
  countryId: number;
  countryCode: string;
  lat: number;
  lng: number;
  population: number;
}

interface MockDB {
  version: 1;
  currentUserId: number | null;
  users: MockUser[];
  alliances: MockAlliance[];
  /** pixelsByTile["tileX,tileY"]["x,y"] */
  pixelsByTile: Record<string, Record<string, MockPixel>>;
  tickets: MockTicket[];
  notifications: MockNotification[];
  appeals: Appeal[];
  auditLogs: AuditLogEntry[];
  banWaves: BanWave[];
  purchases: PurchaseRecord[];
  notes: MockUserNote[];
  /** Staff pixel-deletion recycle bin (absent in older persisted DBs). */
  pixelBin?: MockDeletionBatch[];
  /** Site events (absent in older persisted DBs). */
  gameEvents?: MockGameEvent[];
  /** The maintenance banner (absent until an admin switches it). */
  maintenance?: MaintenanceState;
  knownIssues?: Array<{ id: number; title: string; createdAt: string }>;
  restoreRequests?: RestoreRequest[];
  discordTickets?: DiscordTicketThread[];
  /** The palette once the owner changed it; absent = the built-in colours. */
  palette?: PaletteEntry[];
  /** Alliance rewards paid to players (absent in older persisted DBs). */
  allianceClaims?: AllianceClaim[];
  /** Alliance chat, activity, join requests, invite limits (mock-alliance-social.ts; absent in older persisted DBs). */
  allianceSocial?: AllianceSocialState;
  /** Group D: friends, showcase, streak claims (absent in older persisted DBs; mock-social.ts). */
  social?: MockSocialState;
  /** Group F: link form requests and form links (absent in older persisted DBs; mock-link-form.ts). */
  linkForm?: MockLinkState;
  /** Group B: template polls, deleted past events (absent in older persisted DBs; mock-events-extra.ts). */
  eventsExtra?: MockEventsExtraState;
  nextIds: { appeal: number; audit: number; banWave: number; user: number; favorite: number; picture: number; note: number; notification: number };
}

/* ------------------------------------------------------------------ */
/* Seeded world data                                                  */
/* ------------------------------------------------------------------ */

/** A small set of real cities for region/autocomplete lookups. */
const CITIES: MockCity[] = [
  { regionId: 1, cityId: 2950159, name: "Berlin", countryId: 82, countryCode: "DE", lat: 52.52, lng: 13.405, population: 3644826 },
  { regionId: 2, cityId: 5128581, name: "New York City", countryId: 235, countryCode: "US", lat: 40.7143, lng: -74.006, population: 8804190 },
  { regionId: 3, cityId: 1850147, name: "Tokyo", countryId: 110, countryCode: "JP", lat: 35.6895, lng: 139.6917, population: 13960000 },
  { regionId: 4, cityId: 2643743, name: "London", countryId: 234, countryCode: "GB", lat: 51.5085, lng: -0.1257, population: 8982000 },
  { regionId: 5, cityId: 2988507, name: "Paris", countryId: 75, countryCode: "FR", lat: 48.8534, lng: 2.3488, population: 2140526 },
  { regionId: 6, cityId: 3448439, name: "São Paulo", countryId: 31, countryCode: "BR", lat: -23.5475, lng: -46.6361, population: 12325232 },
  { regionId: 7, cityId: 2147714, name: "Sydney", countryId: 13, countryCode: "AU", lat: -33.8679, lng: 151.2073, population: 5312000 },
  { regionId: 8, cityId: 1261481, name: "New Delhi", countryId: 101, countryCode: "IN", lat: 28.6358, lng: 77.2245, population: 16787941 },
  { regionId: 9, cityId: 524901, name: "Moscow", countryId: 181, countryCode: "RU", lat: 55.7522, lng: 37.6156, population: 12506468 },
  { regionId: 10, cityId: 360630, name: "Cairo", countryId: 66, countryCode: "EG", lat: 30.0626, lng: 31.2497, population: 10107125 },
  { regionId: 11, cityId: 1796236, name: "Shanghai", countryId: 45, countryCode: "CN", lat: 31.2222, lng: 121.4581, population: 24870895 },
  { regionId: 12, cityId: 6173331, name: "Vancouver", countryId: 39, countryCode: "CA", lat: 49.2497, lng: -123.1193, population: 675218 },
];

/**
 * Activity heatmap of the mock world: hot spots at the seeded art (Berlin,
 * Paris) and a few other cities, more of them and stronger the longer the
 * window. Deterministic per window.
 */
function mockHeatmap(window: HeatmapWindow): ActivityHeatmap {
  const cellSize = 100;
  // [city index, pixels at the centre for 7 days, cells around the centre]
  const spots: Array<[number, number, number]> = [[0, 5200, 3], [4, 3100, 2], [3, 1400, 2], [1, 900, 1], [2, 2400, 2], [5, 300, 1], [8, 120, 0]];
  const share = { "1h": 0.02, "24h": 0.3, "7d": 1 }[window];
  const shown = DATASET === "empty" ? 0 : { "1h": 3, "24h": 5, "7d": spots.length }[window];
  const random = mulberry32(shown * 7919);
  const cells = new Map<string, [number, number, number]>();
  for (const [cityIndex, peak, reach] of spots.slice(0, shown)) {
    const city = CITIES[cityIndex]!;
    const { tileX, tileY, x, y } = lngLatToTilePixel(city.lng, city.lat);
    const cx = Math.floor((tileX * 1000 + x) / cellSize);
    const cy = Math.floor((tileY * 1000 + y) / cellSize);
    for (let dy = -reach; dy <= reach; dy++) {
      for (let dx = -reach; dx <= reach; dx++) {
        // Fades with the distance from the centre; some cells stay quiet.
        const pixels = Math.round((peak * share * (0.4 + random() * 0.6)) / (1 + 2 * (dx * dx + dy * dy)));
        if (pixels > 0 && (dx === 0 && dy === 0 || random() < 0.8)) cells.set(`${cx + dx},${cy + dy}`, [cx + dx, cy + dy, pixels]);
      }
    }
  }
  const list = [...cells.values()].sort((a, b) => b[2] - a[2]);
  return {
    window,
    generatedAt: new Date().toISOString(),
    cellSize,
    max: list[0]?.[2] ?? 0,
    total: list.reduce((sum, cell) => sum + cell[2], 0),
    cells: list,
  };
}

const REGION_FALLBACK: RegionInfo = {
  id: 0,
  cityId: 0,
  name: "openplace",
  number: 1,
  countryId: 13,
  flagId: 13,
};

/** Nearest seeded city within ~0.75°, else the openplace fallback region. */
function regionForLngLat(lng: number, lat: number): RegionInfo {
  let best: MockCity | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const city of CITIES) {
    const dLng = Math.abs(city.lng - lng);
    const dLat = Math.abs(city.lat - lat);
    const dist = dLng * dLng + dLat * dLat;
    if (dist < bestDist) {
      bestDist = dist;
      best = city;
    }
  }
  if (!best || bestDist > 0.75 * 0.75 * 2) return { ...REGION_FALLBACK };
  return {
    id: best.regionId,
    cityId: best.cityId,
    name: best.name,
    number: 1,
    countryId: best.countryId,
    flagId: best.countryId,
  };
}

function iso(daysAgo: number, hours = 0): string {
  return new Date(Date.now() - daysAgo * 86_400_000 - hours * 3_600_000).toISOString();
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic seeded pixel art so the demo world isn't empty. */
function seedPixels(): MockDB["pixelsByTile"] {
  const pixelsByTile: MockDB["pixelsByTile"] = {};

  const put = (globalX: number, globalY: number, colorId: number, userId: number, paintedAt: string) => {
    const tileX = Math.floor(globalX / 1000);
    const tileY = Math.floor(globalY / 1000);
    const x = globalX % 1000;
    const y = globalY % 1000;
    const tileKey = `${tileX},${tileY}`;
    (pixelsByTile[tileKey] ??= {})[`${x},${y}`] = { colorId, userId, paintedAt };
  };

  const putAt = (lng: number, lat: number, dx: number, dy: number, colorId: number, userId: number, paintedAt: string) => {
    const { tileX, tileY, x, y } = lngLatToTilePixel(lng, lat);
    put(tileX * 1000 + x + dx, tileY * 1000 + y + dy, colorId, userId, paintedAt);
  };

  // A red heart with deep-red border just outside central Berlin.
  const heart: Array<[number, number, number]> = [];
  for (let hy = -10; hy <= 10; hy++) {
    for (let hx = -10; hx <= 10; hx++) {
      const v = (hx * hx + hy * hy - 70) ** 3 - hx * hx * hy ** 3;
      if (v <= 0) {
        const border = v > -9000;
        heart.push([hx, hy, border ? 6 : 7]);
      }
    }
  }
  heart.forEach(([dx, dy, color], i) =>
    putAt(13.405, 52.52, dx, dy, color, i % 3 === 0 ? 2 : 6, iso(2, i)),
  );

  // Blue square in NYC, green ring in Tokyo, gold diagonal in London.
  for (let dy = 0; dy < 24; dy++)
    for (let dx = 0; dx < 24; dx++)
      putAt(-74.006, 40.7143, dx, dy, dx === 0 || dy === 0 || dx === 23 || dy === 23 ? 18 : 19, 6, iso(1, dx + dy));
  for (let a = 0; a < 64; a++) {
    const dx = Math.round(Math.cos((a / 64) * Math.PI * 2) * 14);
    const dy = Math.round(Math.sin((a / 64) * Math.PI * 2) * 14);
    putAt(139.6917, 35.6895, dx, dy, a % 2 ? 12 : 13, 7, iso(0, a / 4));
  }
  for (let d = -12; d <= 12; d++) putAt(-0.1257, 51.5085, d, d, 9, 2, iso(3, d + 12));

  // A scattered "grief" scribble in Paris attributed to the banned griefer.
  const rng = mulberry32(1337);
  for (let i = 0; i < 120; i++) {
    putAt(2.3488, 48.8534, Math.floor(rng() * 40) - 20, Math.floor(rng() * 40) - 20, 1, 4, iso(0, i / 10));
  }

  // For the staff outline, east of the Paris scribble: a one-colour block by
  // three painters (whose part is whose cannot be seen), and transparent
  // pixels by one of them on empty map west of it.
  for (let dy = 0; dy < 20; dy++) {
    for (let dx = 0; dx < 30; dx++) {
      const cross = Math.abs(dx - 15) === Math.abs(dy - 10) || (dy === 10 && dx > 6 && dx < 24);
      putAt(2.3488, 48.8534, 40 + dx, -10 + dy, 7, cross ? 8 : dx < 15 ? 9 : 7, iso(1, dy));
    }
  }
  for (let i = 0; i < 16; i++) {
    const dx = Math.round(Math.cos((i / 16) * Math.PI * 2) * 6);
    const dy = Math.round(Math.sin((i / 16) * Math.PI * 2) * 6);
    putAt(2.3488, 48.8534, -40 + dx, dy, TRANSPARENT_INDEX, 8, iso(0, i));
  }

  return pixelsByTile;
}

function seedUser(partial: Partial<MockUser> & { id: number; username: string }): MockUser {
  return {
    nickname: null,
    country: "US",
    discord: null,
    discordUserId: null,
    banned: false,
    verified: false,
    suspensionReason: null,
    timeoutUntil: null,
    needsPhoneVerification: false,
    isCustomer: false,
    role: "user",
    pixelsPainted: 0,
    droplets: 1000,
    maxCharges: 20,
    currentCharges: 20,
    chargesCooldownMs: 30_000,
    chargesLastUpdatedAt: Date.now(),
    extraColorsBitmap: 0,
    ownedFlags: [],
    equippedFlag: 0,
    showLastPixel: true,
    picture: null,
    profilePictures: [],
    allianceId: null,
    allianceRole: "member",
    favoriteLocations: [],
    createdAt: iso(90),
    ...partial,
  };
}

/** The seeded avatar of the Owls (the mock shows any data URL; an upload must be PNG, JPEG or WebP). */
const OWLS_AVATAR = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#1f3a5f"/><circle cx="22" cy="28" r="10" fill="#f6d365"/><circle cx="42" cy="28" r="10" fill="#f6d365"/><circle cx="22" cy="28" r="4" fill="#1b1b1b"/><circle cx="42" cy="28" r="4" fill="#1b1b1b"/><path d="M32 34l-5 9h10z" fill="#f59e0b"/></svg>',
)}`;

function seedDB(): MockDB {
  const users: MockUser[] = [
    seedUser({
      id: 1,
      username: "admin",
      nickname: "Site Admin",
      role: "admin",
      verified: true,
      isCustomer: true,
      country: "DE",
      droplets: 99_999,
      pixelsPainted: 42_000,
      maxCharges: 60,
      currentCharges: 60,
      extraColorsBitmap: 0xffffffff,
      ownedFlags: [82, 235, 110],
      equippedFlag: 82,
      allianceId: 1,
      allianceRole: "admin",
      discord: "openplace_admin",
      discordUserId: "100000000000000001",
    }),
    seedUser({
      id: 2,
      username: "demo",
      nickname: "Demo Painter",
      verified: true,
      country: "US",
      droplets: 25_000,
      pixelsPainted: 800,
      maxCharges: 24,
      currentCharges: 18,
      // paid colors unlocked: 32 (Medium Gray), 33 (Dark Red), 45 (Light Blue)
      extraColorsBitmap: (1 << 0) | (1 << 1) | (1 << 13),
      ownedFlags: [235, 82],
      equippedFlag: 82,
      allianceId: 1,
      allianceRole: "member",
      favoriteLocations: [
        { id: 1, name: "Berlin heart", latitude: 52.52, longitude: 13.405 },
        { id: 2, name: "Home", latitude: 40.7143, longitude: -74.006 },
      ],
      discord: "demo_painter",
    }),
    seedUser({
      id: 3,
      username: "moderator",
      nickname: "Mod Raven",
      role: "moderator",
      verified: true,
      country: "GB",
      droplets: 5_000,
      pixelsPainted: 3_200,
      ownedFlags: [234],
      equippedFlag: 234,
    }),
    seedUser({
      id: 4,
      username: "griefer",
      nickname: "Suspended Griefer",
      banned: true,
      suspensionReason: "griefing",
      country: "US",
      pixelsPainted: 1_200,
      droplets: 120,
    }),
    seedUser({
      id: 5,
      username: "timeout",
      nickname: "Timed Out",
      suspensionReason: "multi-accounting",
      timeoutUntil: new Date(Date.now() + 2 * 86_400_000).toISOString(),
      country: "FR",
      pixelsPainted: 300,
      droplets: 450,
    }),
    seedUser({ id: 6, username: "pixelpro", nickname: "Pixel Pro", country: "JP", pixelsPainted: 15_000, droplets: 8_800, allianceId: 2, allianceRole: "admin", equippedFlag: 110, ownedFlags: [110], verified: true }),
    seedUser({ id: 7, username: "artfan", nickname: "Art Fan", country: "BR", pixelsPainted: 9_000, droplets: 4_100, allianceId: 2 }),
    seedUser({ id: 8, username: "botfarm1", nickname: "Bot Farm 1", country: "US", pixelsPainted: 30_000, droplets: 10 }),
    seedUser({ id: 9, username: "botfarm2", nickname: "Bot Farm 2", country: "US", pixelsPainted: 28_500, droplets: 10 }),
    seedUser({ id: 10, username: "newbie", nickname: "Newbie", country: "IN", pixelsPainted: 5, droplets: 1_000 }),
    seedUser({ id: 11, username: "owner", nickname: "Site Owner", role: "owner", verified: true, email: "owner@example.com", emailVerified: true, country: "CA", pixelsPainted: 7_000, droplets: 50_000 }),
  ];

  // The Owls reached today's mission (demo painted its share) and are part
  // way through the week's; demo already claimed the first pixel goal.
  const painter = (id: number) => users.find((u) => u.id === id)!;
  seedPaintDay(painter(1), 0, 1_900);
  seedPaintDay(painter(1), 1, 2_500);
  seedPaintDay(painter(1), 2, 2_000);
  seedPaintDay(painter(2), 0, 180);
  seedPaintDay(painter(2), 1, 150);

  const alliances: MockAlliance[] = [
    {
      id: 1,
      name: "Owls",
      description: "Night-shift painters. We finish what we start.",
      hqLatitude: 52.52,
      hqLongitude: 13.405,
      pixelsPainted: 124_000,
      invites: ["9f1c2ab4-0000-4000-8000-owlsinvite01"],
      bannedUserIds: [],
      treasury: 12_500,
      treasuryLog: [
        { id: 3, userId: 2, name: "Demo Painter", kind: "donate", amount: 2_500, createdAt: iso(1) },
        { id: 2, userId: 1, name: "Site Admin", kind: "avatar", amount: -5_000, createdAt: iso(6) },
        { id: 1, userId: 1, name: "Site Admin", kind: "donate", amount: 15_000, createdAt: iso(7) },
      ],
      avatar: { hash: "seedowlsavatar", image: OWLS_AVATAR },
      createdAt: iso(80),
      updatedAt: iso(2),
    },
    {
      id: 2,
      name: "Foxes",
      description: "",
      hqLatitude: 35.6812,
      hqLongitude: 139.7671,
      hqPublic: true,
      pixelsPainted: 12_000,
      invites: ["7ad39ce1-0000-4000-8000-foxesinvite1"],
      bannedUserIds: [],
      createdAt: iso(40),
      updatedAt: iso(5),
    },
  ];

  const tickets: MockTicket[] = [
    {
      id: "tkt-0001-0000-4000-8000-000000000001",
      reporterId: 2,
      reportedUserId: 4,
      latitude: 48.8534,
      longitude: 2.3488,
      zoom: 14.5,
      reason: "griefing",
      notes: "Scribbled black pixels over the Paris flag artwork, ~40px destroyed.",
      image: "",
      resolution: null,
      assignedReason: null,
      resolvedById: null,
      severe: false,
      createdAt: iso(0, 3),
    },
    {
      id: "tkt-0002-0000-4000-8000-000000000002",
      reporterId: 6,
      reportedUserId: 4,
      latitude: 48.8535,
      longitude: 2.349,
      zoom: 15,
      reason: "griefing",
      notes: "Same user, second spot. Pattern looks coordinated.",
      image: "",
      resolution: null,
      assignedReason: null,
      resolvedById: null,
      severe: false,
      createdAt: iso(0, 2),
    },
    {
      id: "tkt-0003-0000-4000-8000-000000000003",
      reporterId: 7,
      reportedUserId: 8,
      latitude: -23.5475,
      longitude: -46.6361,
      zoom: 13,
      reason: "bot",
      notes: "Perfect 200px line in 4 seconds, no human moves like that.",
      image: "",
      resolution: null,
      assignedReason: null,
      resolvedById: null,
      severe: false,
      createdAt: iso(0, 6),
    },
    {
      id: "tkt-0005-0000-4000-8000-000000000005",
      reporterId: 7,
      reportedUserId: 9,
      latitude: 48.8536,
      longitude: 2.3491,
      zoom: 15,
      reason: "griefing",
      notes: "Helped scribble over the same flag.",
      image: "",
      resolution: null,
      assignedReason: null,
      resolvedById: null,
      severe: false,
      createdAt: iso(0, 5),
    },
    {
      id: "tkt-0004-0000-4000-8000-000000000004",
      reporterId: 3,
      reportedUserId: 9,
      latitude: 51.5085,
      longitude: -0.1257,
      zoom: 14,
      reason: "multi-accounting",
      notes: "Matches botfarm1 paint timing exactly.",
      image: "",
      resolution: "timeout",
      assignedReason: null,
      resolvedById: 3,
      severe: false,
      createdAt: iso(1, 4),
    },
  ];

  const notifications: MockNotification[] = [
    {
      id: -1,
      userId: 0,
      read: false,
      createdAt: iso(1),
      type: "system",
      icon: "info",
      title: "Welcome to openplace",
      message: "<p>A massive real-time pixel art canvas on the world map. Paint something!</p>",
      sendingUser: { id: -1, name: "System" },
      isSystem: true,
    },
    {
      id: 1,
      userId: 2,
      read: false,
      createdAt: iso(0, 1),
      type: "report_feedback",
      icon: "report",
      title: "Update on your report",
      message: "<p>Thank you for reporting. A moderator has started reviewing the case.</p>",
      sendingUser: { id: -1, name: "System" },
      isSystem: false,
    },
    {
      id: 2,
      userId: 2,
      read: true,
      createdAt: iso(4),
      type: "report_feedback",
      icon: "report",
      title: "Update on your report",
      message: "<p>Your report was resolved: the user received a timeout.</p>",
      sendingUser: { id: -1, name: "System" },
      isSystem: false,
    },
  ];

  const appeals: Appeal[] = [
    {
      id: "apl-0001",
      userId: 4,
      userName: "Suspended Griefer",
      suspension: "ban",
      suspensionReason: "griefing",
      message: "I understand why I was banned. The scribble in Paris was mine and I have removed similar markings elsewhere. I would like a second chance.",
      status: "pending",
      createdAt: iso(0, 8),
    },
  ];

  const auditLogs: AuditLogEntry[] = [
    { id: 1, actorId: 3, actorName: "Mod Raven", actorRole: "moderator", action: "ticket.timeout", targetType: "user", targetId: 9, notes: "Multi-accounting with botfarm1", createdAt: iso(1, 4) },
    { id: 2, actorId: 1, actorName: "Site Admin", actorRole: "admin", action: "user.ban", targetType: "user", targetId: 4, notes: "Griefing Paris artwork (2 tickets)", createdAt: iso(0, 2) },
    { id: 3, actorId: 1, actorName: "Site Admin", actorRole: "admin", action: "user.set-droplets", targetType: "user", targetId: 2, notes: "+1000 community event reward", createdAt: iso(3) },
  ];

  const banWaves: BanWave[] = [
    {
      id: 1,
      userIds: [8, 9],
      reason: "bot",
      status: "queued",
      createdById: 1,
      createdByName: "Site Admin",
      createdAt: iso(0, 5),
    },
    {
      id: 2,
      userIds: [],
      reason: "ip-list",
      status: "executed",
      createdById: 1,
      createdByName: "Site Admin",
      createdAt: iso(7),
      executedAt: iso(7),
      executedCount: 0,
    },
  ];

  return {
    version: 1,
    currentUserId: null,
    users,
    alliances,
    pixelsByTile: seedPixels(),
    tickets,
    notifications,
    appeals,
    auditLogs,
    banWaves,
    purchases: [],
    notes: [
      { id: 1, authorId: 1, reportedUserId: 4, note: "Repeat offender — watch alts.", createdAt: iso(0, 2) },
    ],
    allianceClaims: [{ userId: 2, key: "pixels-100k", period: "" }],
    nextIds: { appeal: 2, audit: 4, banWave: 3, user: 12, favorite: 3, picture: 1, note: 2, notification: 3 },
  };
}

/* ------------------------------------------------------------------ */
/* Persistence + helpers                                              */
/* ------------------------------------------------------------------ */

function loadDB(): MockDB {
  try {
    const raw = window.localStorage.getItem(DB_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as MockDB;
      if (parsed && parsed.version === 1 && Array.isArray(parsed.users)) {
        // Sticky notification events are gone (audit R-71): drop the pinned
        // broadcasts an older mock world may still hold.
        parsed.notifications = (parsed.notifications ?? []).filter((n) => !(n as { pinned?: boolean }).pinned);
        for (const event of parsed.gameEvents ?? []) {
          const packed = (event as { targetsPacked?: Array<Omit<MockEventTarget, "pixels"> & { runs: string }> }).targetsPacked;
          if (!packed || event.targets) continue;
          const targets = packed.map(({ runs, ...rest }) => ({ ...rest, pixels: unpackTargetPixels(runs) }));
          Object.defineProperty(event, "targets", { value: targets, enumerable: false, writable: true, configurable: true });
        }
        return parsed;
      }
    }
  } catch {
    /* corrupted → reseed */
  }
  const fresh = applyDataset(seedDB());
  try {
    window.localStorage.setItem(DB_KEY, JSON.stringify(fresh));
  } catch {
    /* storage full/blocked — run in-memory */
  }
  return fresh;
}

let db: MockDB = loadDB();
let pixelsVersion = 0;
const pixelListeners = new Set<() => void>();

/** Coalescing window of saveDB() (audit P-51). */
const SAVE_DELAY_MS = 500;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

/** Set by "Reset mock data": the page that goes away must not write the old world back. */
let dbDiscarded = false;

/** Write the mock world to localStorage now (and cancel a pending write). */
function flushDB() {
  if (saveTimer !== null) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (dbDiscarded) return;
  try {
    window.localStorage.setItem(DB_KEY, JSON.stringify(db));
  } catch {
    /* ignore quota errors — the demo keeps running in-memory */
  }
}

/**
 * Persist the mock world (dev only). Every mutation calls this, a paint
 * stroke many times: the whole world is serialised at most once per
 * SAVE_DELAY_MS, with the state at that moment (audit P-51). A page that
 * goes away writes at once.
 */
function saveDB() {
  if (saveTimer !== null) return;
  saveTimer = setTimeout(flushDB, SAVE_DELAY_MS);
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushDB);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && saveTimer !== null) flushDB();
  });
}

function bumpPixelsVersion() {
  pixelsVersion += 1;
  for (const listener of pixelListeners) listener();
}

/** Map-module hook: painted pixels inside one tile (for mock tile rendering). */
export function getMockTilePixels(tileX: number, tileY: number): Array<{ x: number; y: number; colorId: number }> {
  const tile = db.pixelsByTile[`${tileX},${tileY}`];
  if (!tile) return [];
  const out: Array<{ x: number; y: number; colorId: number }> = [];
  for (const [key, pixel] of Object.entries(tile)) {
    const [x, y] = key.split(",").map(Number);
    out.push({ x, y, colorId: pixel.colorId });
  }
  return out;
}

export function getMockPixelsVersion(): number {
  return pixelsVersion;
}

export function subscribeMockPixelChanges(listener: () => void): () => void {
  pixelListeners.add(listener);
  return () => pixelListeners.delete(listener);
}

/** ?discord=code in the URL wins and is remembered; otherwise the stored choice (dev server only). */
function readDiscordMode(): MockDiscordMode {
  if (!import.meta.env.DEV || import.meta.env.MODE === "test") return "oauth";
  try {
    const fromUrl = new URLSearchParams(window.location.search).get("discord") as MockDiscordMode | null;
    if (fromUrl && MOCK_DISCORD_MODES.includes(fromUrl)) {
      window.localStorage.setItem(DISCORD_MODE_KEY, fromUrl);
      return fromUrl;
    }
    const stored = window.localStorage.getItem(DISCORD_MODE_KEY) as MockDiscordMode | null;
    if (stored && MOCK_DISCORD_MODES.includes(stored)) return stored;
  } catch {
    /* storage blocked */
  }
  return "oauth";
}

let discordMode: MockDiscordMode = readDiscordMode();
/** Account id -> times (epoch ms) of its link codes in the last hour. Not persisted, like the server's. */
const linkCodeTimes = new Map<number, number[]>();
/** When each alliance was last renamed in this preview (POST /alliance/rename). */
const mockRenamedAt = new Map<number, number>();
/** Account id -> the pending "bot links the account" timer. */
const linkCodeTimers = new Map<number, ReturnType<typeof setTimeout>>();

/** Tests: choose how the mock server links Discord. */
export function setMockDiscordMode(mode: MockDiscordMode): void {
  discordMode = mode;
}

/** Dev/reset helper: wipe the persisted mock world and reseed. */
export function resetMockDB() {
  for (const timer of linkCodeTimers.values()) clearTimeout(timer);
  linkCodeTimers.clear();
  linkCodeTimes.clear();
  db = applyDataset(seedDB());
  flushDB();
  bumpPixelsVersion();
}

function delay(): Promise<void> {
  const [min, max] = MOCK_LATENCY_MS;
  return new Promise((resolve) => setTimeout(resolve, min + Math.random() * (max - min)));
}

function uuid(): string {
  return crypto.randomUUID();
}

function currentUser(): MockUser {
  if (db.currentUserId == null) {
    throw new ApiError(401, "Unauthorized", { error: "Unauthorized", status: 401 });
  }
  const user = db.users.find((u) => u.id === db.currentUserId);
  if (!user || user.role === "deleted") {
    throw new ApiError(401, "refresh", { error: "refresh", status: 401 });
  }
  return user;
}

/** The signed-in player and their alliance; 403 for a player in none. */
function myAlliance(): { user: MockUser; alliance: MockAlliance } {
  const user = currentUser();
  const alliance = db.alliances.find((a) => a.id === user.allianceId);
  if (!alliance) throw new ApiError(403, "Forbidden", { error: "Forbidden", status: 403 });
  return { user, alliance };
}

/** The staff roles (server utils/roles.ts STAFF_ROLES). */
function isStaffRole(role: string): boolean {
  return role === "moderator" || role === "admin" || role === "owner";
}

/** The built-in colours as GET /palette lists them. */
function defaultPalette(): PaletteEntry[] {
  return DEFAULT_PALETTE.slice(1).map((color) => ({
    id: color.index,
    name: color.name,
    hex: color.hex,
    paid: color.access === "paid",
    price: color.price ?? 0,
    enabled: true,
    custom: false,
  }));
}

/** The palette of the mock world (index = id - 1). */
function mockPalette(): PaletteEntry[] {
  return db.palette ?? defaultPalette();
}

/** The server's ownership rule (utils/colors.ts checkColorUnlocked). */
function mockOwnsColor(user: MockUser, id: number): boolean {
  if (id === TRANSPARENT_INDEX) return true;
  const color = mockPalette()[id - 1];
  if (!color || !color.enabled) return false;
  if (!color.paid) return true;
  if (id >= PAID_PALETTE_INDEX && id < 64) return (user.extraColorsBitmap & (1 << (id - PAID_PALETTE_INDEX))) !== 0;
  return (user.ownedColors ?? []).includes(id);
}

function paletteError(status: number, text: string): ApiError {
  return new ApiError(status, text, { error: text, status });
}

/** Checks the owner's input; returns the clean values (server routes/palette.ts). */
function cleanPaletteInput(input: PaletteColorPatch, current: PaletteEntry | null): PaletteColorPatch {
  const out: PaletteColorPatch = {};
  if (input.name !== undefined) {
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (name.length < 1 || name.length > 32) throw paletteError(400, "The name must be 1 to 32 characters");
    out.name = name;
  }
  if (input.hex !== undefined) {
    if (typeof input.hex !== "string" || !/^#[0-9a-fA-F]{6}$/.test(input.hex)) throw paletteError(400, "The colour must be a hex value like #1A2B3C");
    out.hex = input.hex.toUpperCase();
  }
  if (input.paid !== undefined) out.paid = input.paid === true;
  if (input.price !== undefined) {
    if (!Number.isInteger(input.price) || input.price < 0 || input.price > 1_000_000) throw paletteError(400, "The price must be a whole number from 0 to 1,000,000");
    out.price = input.price;
  }
  if (input.enabled !== undefined) out.enabled = input.enabled === true;
  const paid = out.paid ?? current?.paid ?? false;
  const price = out.price ?? current?.price ?? 0;
  if (paid && price < 1) throw paletteError(400, "A premium colour needs a price of at least 1 droplet");
  return out;
}

function mockColorInUse(id: number): boolean {
  return Object.values(db.pixelsByTile).some((tile) => Object.values(tile).some((pixel) => pixel.colorId === id));
}

/** Admin rights: admins and the owner (server utils/roles.ts isAdminRole). */
function isAdminRole(role: string): boolean {
  return role === "admin" || role === "owner";
}

/** Server utils/roles.ts OWNER_PROTECTED. */
const DISPLAY_NAME_RULE = "The display name must be 3 to 16 letters, digits, _ or -";
const OWNER_PROTECTED = "The owner cannot be changed by other staff";

/** The owner rule of the admin routes: 403 unless the actor may act on the target. */
function refuseOwnerTarget(actor: MockUser, target: MockUser): void {
  if (target.role === "owner" && actor.role !== "owner") {
    throw new ApiError(403, OWNER_PROTECTED, { error: OWNER_PROTECTED, status: 403 });
  }
}

/**
 * The server's staff-target rule (utils/roles.ts mayActOn): moderators act
 * on players; a staff target needs an admin; the owner needs the owner.
 */
function mayActOn(actor: MockUser, target: MockUser): boolean {
  if (target.role === "owner") return actor.role === "owner";
  return isAdminRole(actor.role) || !isStaffRole(target.role);
}

/**
 * Server middleware/auth.ts requireRole: 403 unless the role passes and the
 * account is not suspended (banned or timed-out staff lose the tools).
 */
function requireRole(allowed: (role: string) => boolean): MockUser {
  const user = currentUser();
  if (!allowed(user.role) || user.banned || isTimedOut(user)) {
    throw new ApiError(403, "Forbidden", { error: "Forbidden", status: 403 });
  }
  return user;
}

function requireStaff(): MockUser {
  return requireRole(isStaffRole);
}

/** The mock world as the event rules see it (mock-events.ts). */
function eventWorld(): MockEventWorld {
  return {
    pixelsByTile: db.pixelsByTile,
    credit: (userId, droplets) => {
      const user = db.users.find((u) => u.id === userId);
      if (user) user.droplets += droplets;
    },
    nameOf: (userId) => nameOf(userId) ?? `#${userId}`,
    notify: (userId, title, message, attach) => {
      const html = escapeHtml(message).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
      db.notifications.push({
        id: db.nextIds.notification++,
        userId,
        read: false,
        createdAt: new Date().toISOString(),
        type: "report_feedback",
        icon: "event",
        title,
        message: html.split("\n\n").map((block) => `<p>${block}</p>`).join(""),
        sendingUser: userId === -1 ? { id: -1, name: "System" } : { id: 0, name: "Admin team" },
        isSystem: userId === -1,
        ...(attach?.location ? { location: attach.location } : {}),
        ...(attach?.templateCode ? { templateCode: attach.templateCode } : {}),
        ...(attach?.eventId ? { eventId: attach.eventId } : {}),
      });
    },
    moveStartNotice: (eventId, stop, stops, attach) => {
      const notice = db.notifications.find((n) => n.eventId === eventId && n.title.startsWith("Event started: "));
      if (!notice) return;
      const line = `<p><strong>Open now</strong> Tile ${stop + 1} of ${stops}</p>`;
      notice.message = notice.message.replace(/<p>(?:Tile \d+ of \d+ is open now\.|<strong>Open now<\/strong> Tile \d+ of \d+)<\/p>$/, "") + line;
      notice.location = attach.location;
      notice.templateCode = attach.templateCode;
      notice.read = false;
    },
    clearNotices: (eventId) => {
      db.notifications = db.notifications.filter((n) => n.eventId !== eventId);
    },
  };
}

/** The mock world as the Group B rules see it (mock-events-extra.ts). */
function eventsExtraWorld(): EventsExtraWorld {
  const asUser = (u: MockUser) => ({ id: u.id, createdAt: u.createdAt, pixelsPainted: u.pixelsPainted, suspended: u.banned || isTimedOut(u) });
  return {
    delay,
    save: saveDB,
    state: (init) => (db.eventsExtra ??= init()),
    seeded: DATASET !== "empty",
    events: () => db.gameEvents ?? [],
    removeEvent: (id) => {
      db.gameEvents = (db.gameEvents ?? []).filter((e) => e.id !== id);
      db.notifications = db.notifications.filter((n) => n.eventId !== id);
    },
    pixelsByTile: () => db.pixelsByTile,
    viewer: () => {
      const user = db.users.find((u) => u.id === db.currentUserId && u.role !== "deleted");
      return user ? asUser(user) : null;
    },
    requireAdmin: () => void requireAdmin(),
    requireUser: () => asUser(currentUser()),
    nameOf,
    notify: (userId, title, html) => {
      db.notifications.push({
        id: db.nextIds.notification++,
        userId,
        read: false,
        createdAt: new Date().toISOString(),
        type: "report_feedback",
        icon: "event",
        title,
        message: html,
        sendingUser: userId === -1 ? { id: -1, name: "System" } : { id: 0, name: "Admin team" },
        isSystem: userId === -1,
      });
    },
    audit: (action, id, notes) => addAudit(currentUser(), action, "system", id, notes),
  };
}

/** The mock world as the Group D rules see it (mock-social.ts). */
function socialWorld(): SocialWorld {
  return {
    state: () => (db.social ??= seedSocialState(DATASET === "demo")),
    users: () => db.users,
    me: () => currentUser(),
    viewer: () => db.users.find((u) => u.id === db.currentUserId && u.role !== "deleted") ?? null,
    allianceName: (id) => db.alliances.find((a) => a.id === id)?.name ?? null,
    pixelsByTile: () => db.pixelsByTile,
    tickets: () => db.tickets,
    badges: (user) => mockBadges(db, user),
    notify: (userId, icon, title, message, senderId) => {
      db.notifications.push({
        id: db.nextIds.notification++,
        userId,
        read: false,
        createdAt: new Date().toISOString(),
        type: "report_feedback",
        icon,
        title,
        message: `<p>${escapeHtml(message)}</p>`,
        // Like the server: only a friend request names its sender; the rest are from the team.
        sendingUser:
          icon === "friend" && title === "Friend request"
            ? { id: senderId, name: nameOf(senderId) ?? `#${senderId}` }
            : { id: 0, name: "Admin team" },
        isSystem: false,
      });
    },
    save: () => saveDB(),
    delay: () => delay(),
  };
}

/** The mock world as the Group F rules see it (mock-link-form.ts). */
function linkWorld(): LinkWorld {
  return {
    state: () => (db.linkForm ??= seedLinkState(DATASET === "demo")),
    users: () => db.users,
    me: () => currentUser(),
    admin: () => requireAdmin(),
    notify: (userId, title, message) => {
      db.notifications.push({
        id: db.nextIds.notification++,
        userId,
        read: false,
        createdAt: new Date().toISOString(),
        type: "report_feedback",
        icon: "info",
        title,
        message: `<p>${escapeHtml(message)}</p>`,
        sendingUser: { id: 0, name: "Admin team" },
        isSystem: false,
      });
    },
    audit: (action, userId, notes) => addAudit(currentUser(), action, "user", userId, notes),
    save: () => saveDB(),
    delay: () => delay(),
  };
}

/** Runs the event sweep (progress, payouts, ends) on the mock world. */
function sweepEvents(): void {
  if (!db.gameEvents?.some((e) => !e.endedAt && (e.type ?? "classic") !== "classic")) return;
  advanceMockEvents(eventWorld(), db.gameEvents);
  saveDB();
}

function requireAdmin(): MockUser {
  return requireRole(isAdminRole);
}

/** Server services/pixel-moderation.ts MAX_CLEAR_AREA and MAX_CLEAR_TILE_SPAN (audit P-40, owner decision Q8t). */
const MAX_CLEAR_AREA = 1_000_000;
const MAX_CLEAR_TILE_SPAN = 4;

/**
 * The size limits of the staff area tools, in the order of the server's
 * validateClearArea: at most MAX_CLEAR_AREA pixels, then at most
 * MAX_CLEAR_TILE_SPAN tiles each way (the tiles that the rectangle touches).
 * Both answer 400 with the server's text. Global pixel corners, x0 <= x1.
 */
function refuseOversizedArea(x0: number, y0: number, x1: number, y1: number): void {
  const area = (x1 - x0 + 1) * (y1 - y0 + 1);
  if (area > MAX_CLEAR_AREA) {
    const error = `Area too large (max ${MAX_CLEAR_AREA} pixels)`;
    throw new ApiError(400, error, { error, status: 400 });
  }
  const tilesAcross = Math.floor(x1 / 1000) - Math.floor(x0 / 1000) + 1;
  const tilesDown = Math.floor(y1 / 1000) - Math.floor(y0 / 1000) + 1;
  if (tilesAcross > MAX_CLEAR_TILE_SPAN || tilesDown > MAX_CLEAR_TILE_SPAN) {
    const error = `Area spans too many tiles (${tilesAcross} × ${tilesDown}; max ${MAX_CLEAR_TILE_SPAN} × ${MAX_CLEAR_TILE_SPAN} tiles)`;
    throw new ApiError(400, error, { error, status: 400 });
  }
}

/** Server services/user.ts ban(): administrators are never banned (silent no-op). */
function applyBan(target: MockUser, reason: BanReason) {
  if (isAdminRole(target.role)) return;
  target.banned = true;
  target.suspensionReason = reason;
}

/** Server services/user.ts timeout(): 3 days; administrators are never timed out. */
function applyTimeout(target: MockUser, reason?: BanReason) {
  if (isAdminRole(target.role)) return;
  target.timeoutUntil = new Date(Date.now() + 3 * 86_400_000).toISOString();
  if (reason) target.suspensionReason = reason;
}

/** A known ban reason (server types BanReason; only these are persisted). */
function isBanReason(value: unknown): value is BanReason {
  return typeof value === "string" && Object.hasOwn(BAN_REASON_MESSAGES, value);
}

function displayName(user: MockUser): string {
  return user.nickname || user.username;
}

function restoreRefusal(status: number, error: string): never {
  throw new ApiError(status, error, { error, status });
}

function openRestoreRequest(id: number): RestoreRequest {
  const request = (db.restoreRequests ?? []).find((r) => r.id === id);
  if (!request) return restoreRefusal(400, "Restore request not found");
  if (request.status !== "open") return restoreRefusal(400, "This restore request was already handled");
  return request;
}

function closeRestoreRequest(request: RestoreRequest, staff: MockUser, patch: Partial<RestoreRequest>): void {
  Object.assign(request, { resolvedBy: staff.id, resolvedByName: displayName(staff), resolvedAt: new Date().toISOString(), ...patch });
  saveDB();
}

function nameOf(id: number): string | null {
  const user = db.users.find((u) => u.id === id);
  return user ? displayName(user) : null;
}

/* ---------------- Pixel recycle bin (staff deletion tools) ---------------- */

const MOCK_APPEAL_DAYS = 90;

function pixelBin(): MockDeletionBatch[] {
  return (db.pixelBin ??= []);
}

function pushBinBatch(deletedBy: number, cause: string, pixels: MockBinnedPixel[]): string {
  const batchId = crypto.randomUUID();
  if (pixels.length > 0) {
    pixelBin().push({
      batchId,
      cause,
      deletedBy,
      deletedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + MOCK_APPEAL_DAYS * 86_400_000).toISOString(),
      pixels,
      bbox: binnedBounds(pixels),
    });
  }
  return batchId;
}

/** Global-pixel bounds of binned pixels (server pixel-moderation.ts recordDeletionBatch). */
function binnedBounds(pixels: MockBinnedPixel[]): MockDeletionBatch["bbox"] {
  if (pixels.length === 0) return null;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const { tileKey, pixelKey } of pixels) {
    const [tileX, tileY] = tileKey.split(",").map(Number);
    const [x, y] = pixelKey.split(",").map(Number);
    const globalX = tileX * 1000 + x;
    const globalY = tileY * 1000 + y;
    minX = Math.min(minX, globalX);
    minY = Math.min(minY, globalY);
    maxX = Math.max(maxX, globalX);
    maxY = Math.max(maxY, globalY);
  }
  return { minX, minY, maxX, maxY };
}

/** Put binned pixels back unless the coordinate was painted over since. */
function restoreBinned(pixels: MockBinnedPixel[]): { restored: number; skipped: number; tiles: number } {
  let restored = 0;
  let skipped = 0;
  const tiles = new Set<string>();
  for (const { tileKey, pixelKey, pixel } of pixels) {
    const tile = (db.pixelsByTile[tileKey] ??= {});
    if (tile[pixelKey]) {
      skipped++;
      continue;
    }
    tile[pixelKey] = pixel;
    tiles.add(tileKey);
    restored++;
  }
  return { restored, skipped, tiles: tiles.size };
}

/** Float charge accrual, mirroring server utils/charges.ts. */
function recharge(user: MockUser) {
  const elapsed = Date.now() - user.chargesLastUpdatedAt;
  if (elapsed <= 0) return;
  const gained = elapsed / user.chargesCooldownMs;
  const next = Math.min(user.maxCharges, user.currentCharges + gained);
  if (next !== user.currentCharges) {
    user.currentCharges = next;
    user.chargesLastUpdatedAt = Date.now();
  }
}

function toMeProfile(user: MockUser): MeProfile {
  recharge(user);
  return {
    ...favoriteFolderFields(user),
    maxFavoriteLocations: 10 +Math.floor(Math.floor(levelForPixels(user.pixelsPainted)) / 10),
    experiments: {
      "2025-09_pawtect": { variant: "disabled" },
      "2025-09_discord_linking": { enabled: false },
    },
    id: user.id,
    email: user.email ?? null,
    emailVerified: user.emailVerified ?? false,
    name: user.nickname || user.username,
    username: user.username,
    usernameChangedAt: user.usernameChangedAt ?? null,
    discord: user.discord ?? "",
    discordUserId: user.discordUserId,
    country: user.country,
    banned: user.banned,
    verified: user.verified,
    suspensionReason: user.suspensionReason,
    timeoutUntil: user.timeoutUntil,
    charges: {
      // Preview of the recharge boosts: localStorage "mock-boost" = "1".
      ...(mockBoost()
        ? {
            boosts: { baseMs: user.chargesCooldownMs, quietPercent: 50, streakPercent: 20, streakDays: 4, streakStepPercent: 5, streakMaxDays: 6 },
          }
        : {}),
      cooldownMs: mockBoost() ? Math.round(user.chargesCooldownMs * 0.4) : user.chargesCooldownMs,
      count: Math.floor(user.currentCharges * 100) / 100,
      max: user.maxCharges,
      boost:
        user.chargesCooldownMs <= 5000
          ? "special"
          : user.chargesCooldownMs <= 10_000
            ? "booster"
            : user.chargesCooldownMs <= 15_000
              ? "active"
              : null,
    },
    droplets: user.droplets,
    equippedFlag: user.equippedFlag,
    extraColorsBitmap: user.extraColorsBitmap,
    ownedColors: [...(user.ownedColors ?? [])].sort((a, b) => a - b),
    favoriteLocations: user.favoriteLocations.map((f) => ({ ...f })),
    flagsBitmap: encodeFlagsBitmap(user.ownedFlags),
    role: user.role,
    isCustomer: user.isCustomer,
    level: levelForPixels(user.pixelsPainted),
    needsPhoneVerification: user.needsPhoneVerification,
    picture: user.picture ?? "",
    pixelsPainted: user.pixelsPainted,
    showLastPixel: user.showLastPixel,
    chargesFullDm: user.chargesFullDm ?? false,
    autoBuyProduct: user.autoBuyProduct ?? null,
    railButtons: user.railButtons ?? null,
    allianceId: user.allianceId,
    allianceRole: user.allianceRole,
    ...mockMeSocialFields(socialWorld(), user),
    ...mockMeLinkFields(linkWorld(), user),
  };
}

/** Timeouts a user received through resolved tickets (server moderator.ts timeoutCountMap). */
function timeoutCountFor(userId: number): number {
  return db.tickets.filter((t) => t.reportedUserId === userId && t.resolution === "timeout").length;
}

/** A user as GET /moderator/users/tickets shows them (server moderator.ts: discord || ""). */
function ticketParty(id: number): UserTickets["tickets"][number]["author"] {
  const user = db.users.find((u) => u.id === id);
  if (!user) return null;
  return { id: user.id, name: displayName(user), discord: user.discord || "", country: user.country, banned: user.banned };
}

/** Pixels each user has on the canvas now (the server counts Pixel rows). */
function livePixelCounts(): Map<number, number> {
  const counts = new Map<number, number>();
  for (const tile of Object.values(db.pixelsByTile)) {
    for (const pixel of Object.values(tile)) {
      counts.set(pixel.userId, (counts.get(pixel.userId) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * GET /moderator/tickets rows: ONE row per open ticket, newest first, in the
 * server's shape (backend src/routes/moderator.ts, audit T-18).
 */
/** A message with text only. */
const plain = { files: [], embeds: [], replyTo: null, forwarded: false, editedAt: null, deletedAt: null };

/** Demo tickets of the Discord server (the real ones are copied by the bot). */
function discordTickets(): DiscordTicketThread[] {
  if (db.discordTickets) return db.discordTickets;
  const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
  const base = { site: "vibeplace.art", claimedBy: null, closedBy: null, closeReason: null, closedAt: null };
  const player = db.users.find((u) => u.id === 2);
  const file = { size: 48_000, state: "ok" as const };
  db.discordTickets = [
    {
      ticket: { ...base, id: 12, category: "Bug", openerId: "111111111111111111", openerName: "pixelfan", player: player ? { userId: player.id, name: displayName(player) } : null, status: "open", createdAt: at(5) },
      answers: [
        { label: "What went wrong?", value: "The map stays grey after I zoom out." },
        { label: "Device and browser", value: "iPhone, Safari" },
      ],
      messages: [
        { id: 1, kind: "bot", author: "vibeplace", body: "@pixelfan thanks, staff will answer here.", ...plain, state: "sent", createdAt: at(5) },
        { id: 2, kind: "staff", author: "Anna", body: "Does it happen in a **private tab** too? <:thinking:444444444444444441>", ...plain, editedAt: at(3.9), state: "sent", createdAt: at(4) },
        { id: 4, kind: "note", author: "Anna", body: "Seen this twice this week, looks like a Safari bug.", ...plain, state: "sent", createdAt: at(3.5) },
        { id: 3, kind: "opener", author: "pixelfan", body: "Yes, same thing. Here is a picture.", ...plain, replyTo: { author: "Anna", body: "Does it happen in a private tab too?" }, files: [{ ...file, key: "a-333333333333333331", name: "grey-map.png", type: "image/png" }, { ...file, key: "a-333333333333333332", name: "console-log.txt", type: "text/plain" }, { ...file, key: "a-333333333333333333", name: "screen-recording.mov", type: "video/quicktime", state: "large" }], state: "sent", createdAt: at(3) },
        { id: 4, kind: "opener", author: "pixelfan", body: "<:thinking:444444444444444441> <:thinking:444444444444444441>", ...plain, state: "sent", createdAt: at(2.9) },
        { id: 5, kind: "opener", author: "pixelfan", body: "> It says `WebGL context lost`\nsee https://vibeplace.art/status", ...plain, deletedAt: at(2.7), state: "sent", createdAt: at(2.8) },
      ],
    },
    {
      ticket: { ...base, id: 11, category: "Other", openerId: "222222222222222222", openerName: "a-name-as-long-as-discord-allows-", player: null, status: "closed", closedBy: "Anna", closeReason: "Answered", createdAt: at(80), closedAt: at(70) },
      answers: [{ label: "How can we help?", value: "How do I link my account?" }],
      messages: [{ id: 1, kind: "staff", author: "Anna", body: "Use /link here.", ...plain, state: "sent", createdAt: at(79) }],
    },
  ];
  return db.discordTickets;
}

function discordTicketOr404(id: number): DiscordTicketThread {
  const ticket = discordTickets().find((tk) => tk.ticket.id === id);
  if (!ticket) throw new ApiError(404, "Ticket not found", { error: "Ticket not found", status: 404 });
  return ticket;
}

/** The conversation part of a ticket in the staff lists. */
function conversationFields(ticket: MockTicket) {
  const messages = ticket.messages ?? [];
  const claimer = db.users.find((u) => u.id === ticket.claimedById);
  return {
    messageCount: messages.length,
    waiting: messages.filter((m) => m.kind === "staff" || m.kind === "player").at(-1)?.kind === "player",
    claimedBy: claimer ? { userId: claimer.id, name: displayName(claimer) } : null,
  };
}

function ticketMessages(ticket: MockTicket): TicketMessage[] {
  return (ticket.messages ?? []).map((m) => {
    const author = db.users.find((u) => u.id === m.authorId);
    return { id: m.id, kind: m.kind, author: { userId: m.authorId, name: author ? displayName(author) : `#${m.authorId}` }, body: m.body, createdAt: m.createdAt };
  });
}

function addTicketMessage(ticket: MockTicket, kind: TicketMessage["kind"], authorId: number, raw: unknown) {
  const body = typeof raw === "string" ? raw.trim() : "";
  if (body === "") throw new ApiError(400, "Write a message", { error: "Write a message", status: 400 });
  ticket.messages = [...(ticket.messages ?? []), { id: (ticket.messages?.at(-1)?.id ?? 0) + 1, kind, authorId, body, createdAt: new Date().toISOString() }];
  return body;
}

function ticketOr404(ticketId: string): MockTicket {
  const ticket = db.tickets.find((t) => t.id === ticketId);
  if (!ticket) throw new ApiError(404, "Ticket not found", { error: "Ticket not found", status: 404 });
  return ticket;
}

function notifyReporter(ticket: MockTicket, title: string, text: string) {
  const safe = text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll("\n", "<br>");
  db.notifications.unshift({
    id: db.nextIds.notification++,
    userId: ticket.reporterId,
    read: false,
    createdAt: new Date().toISOString(),
    type: "report_feedback",
    icon: "report",
    title,
    message: `<p>${safe}</p>`,
    sendingUser: { id: 0, name: "Admin team" },
    isSystem: false,
  });
}

/** Closed reports a player filed, and how many led to a timeout or a ban. */
function reporterRecord(userId: number) {
  const closed = db.tickets.filter((tk) => tk.reporterId === userId && tk.resolution !== null);
  return { right: closed.filter((tk) => tk.resolution !== "ignore").length, closed: closed.length };
}

const ticketAuthor = (tk: MockTicket) => {
  const user = db.users.find((u) => u.id === tk.reporterId);
  return { userId: tk.reporterId, name: user ? displayName(user) : `#${tk.reporterId}` };
};

const relatedRow = (tk: MockTicket) => {
  const user = db.users.find((u) => u.id === tk.reportedUserId);
  return { id: tk.id, reason: tk.reason, createdAt: tk.createdAt, author: ticketAuthor(tk), reportedUser: { userId: tk.reportedUserId, name: user ? displayName(user) : `#${tk.reportedUserId}` } };
};

/** Other open reports: same player, and others at the same place (about 250 pixels). */
function relatedTickets(ticket: MockTicket) {
  const near = 0.045;
  const others = db.tickets.filter((tk) => tk.resolution === null && tk.id !== ticket.id);
  return {
    player: others.filter((tk) => tk.reportedUserId === ticket.reportedUserId),
    place: others.filter((tk) => tk.reportedUserId !== ticket.reportedUserId && Math.abs(tk.latitude - ticket.latitude) < near && Math.abs(tk.longitude - ticket.longitude) < near),
  };
}

function moderatorTicketRows(tickets: MockTicket[]): ModeratorTicket[] {
  const pixels = livePixelCounts();
  return tickets.map((t) => {
    const author = db.users.find((u) => u.id === t.reporterId);
    const reported = db.users.find((u) => u.id === t.reportedUserId);
    const reportedCount = db.tickets.filter((x) => x.reportedUserId === t.reportedUserId).length;
    const timeoutCount = timeoutCountFor(t.reportedUserId);
    const pixelsPainted = pixels.get(t.reportedUserId) ?? 0;
    const alliance = reported?.allianceId != null ? db.alliances.find((a) => a.id === reported.allianceId) : undefined;
    const report: TicketReport = {
      id: t.id,
      reportedLatitude: t.latitude,
      reportedLongitude: t.longitude,
      zoom: t.zoom,
      reason: t.reason,
      notes: t.notes,
      ...chatField(t),
      imageUrl: t.image,
      author: { ...ticketAuthor(t), record: reporterRecord(t.reporterId) },
      ...conversationFields(t),
      createdAt: t.createdAt,
      userId: t.reportedUserId,
      reportedByName: author ? displayName(author) : "Unknown",
      reportedByPicture: author?.picture ?? null,
      reportedBy: t.reporterId,
      reportedCount,
      timeoutCount,
      lastTimeoutReason: null,
      sameIpAccounts: 0,
      pixelsPainted,
      allianceId: reported?.allianceId ?? 0,
      allianceName: alliance?.name ?? "",
    };
    const authorSummary: TicketUserSummary | null = author
      ? {
          userId: author.id,
          name: displayName(author),
          discord: author.discord,
          country: author.country,
          banned: author.banned,
          role: author.role,
          // The server counts the reports this author FILED here.
          reportedCount: db.tickets.filter((x) => x.reporterId === author.id).length,
          pixelsPainted: pixels.get(author.id) ?? 0,
        }
      : null;
    const reportedSummary: TicketUserSummary | null = reported
      ? {
          userId: reported.id,
          id: reported.id,
          name: displayName(reported),
          discord: reported.discord,
          country: reported.country,
          banned: reported.banned,
          role: reported.role,
          picture: reported.picture,
          reportedCount,
          timeoutCount,
          pixelsPainted,
          lastTimeoutReason: null,
        }
      : null;
    return {
      id: t.id,
      author: authorSummary,
      reportedUser: reportedSummary,
      createdAt: t.createdAt,
      nearby: relatedTickets(t).place.length,
      reports: [report],
      ...conversationFields(t),
    } satisfies ModeratorTicket;
  });
}

function addAudit(actor: MockUser, action: string, targetType: AuditLogEntry["targetType"], targetId: string | number | undefined, notes?: string) {
  db.auditLogs.unshift({
    id: db.nextIds.audit++,
    actorId: actor.id,
    actorName: actor.nickname || actor.username,
    actorRole: actor.role,
    action,
    targetType,
    targetId,
    notes,
    createdAt: new Date().toISOString(),
  });
}

function isTimedOut(user: MockUser): boolean {
  return !!user.timeoutUntil && new Date(user.timeoutUntil).getTime() > Date.now();
}

function suspensionError(user: MockUser): ApiError | null {
  if (user.banned) {
    return new ApiError(451, "banned", {
      err: user.suspensionReason ?? "other",
      suspension: "ban",
    });
  }
  if (isTimedOut(user)) {
    return new ApiError(451, "timeout", {
      err: user.suspensionReason ?? "other",
      suspension: "timeout",
    });
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* The mock adapter                                                   */
/* ------------------------------------------------------------------ */

export function createMockClient(): OpenplaceApi {
  return lockSocialActions(createUnlockedClient(), linkWorld());
}

function createUnlockedClient(): OpenplaceApi {
  return {
    /* ---------------- Auth ---------------- */
    login: async ({ username, password }) => {
      await delay();
      if (!username || !password) {
        throw new ApiError(400, "Username and password required", { error: "Username and password required" });
      }
      const user =
        username.length > 32 ? undefined : db.users.find((u) => u.username.toLowerCase() === username.toLowerCase());
      // Mock convenience: any password works for seeded users (documented above).
      if (!user) {
        throw new ApiError(401, "Invalid username or password", { error: "Invalid username or password" });
      }
      // Server routes/auth.ts: only deleted and operator-disabled accounts
      // are refused. Banned users MAY sign in: they see their suspension and
      // can appeal (paint answers 451).
      if (user.role === "deleted" || (user.role as string) === "disabled") {
        const message = `Your account has been ${user.role === "deleted" ? "deleted" : "disabled"}. If you believe this is a mistake, please contact the admin for assistance.`;
        throw new ApiError(403, message, { error: message });
      }
      db.currentUserId = user.id;
      saveDB();
      return { success: true };
    },

    register: async ({ username, password, email, rulesAccepted, ageConfirmed }) => {
      await delay();
      // Same checks and order as server routes/auth.ts POST /register (the
      // disposable-address list and the IP ban are server-only).
      if (!username || !password) {
        throw new ApiError(400, "Username and password required", { error: "Username and password required" });
      }
      if (password.length < 8) {
        throw new ApiError(400, "Password must be at least 8 characters long", {
          error: "Password must be at least 8 characters long",
        });
      }
      if (rulesAccepted !== true) {
        throw new ApiError(400, "You must agree to the community rules to create an account", {
          error: "You must agree to the community rules to create an account",
        });
      }
      if (ageConfirmed !== true) {
        throw new ApiError(400, "You must be 13 or older to create an account", {
          error: "You must be 13 or older to create an account",
        });
      }
      const address = (email ?? "").trim();
      if (!isValidEmail(address)) {
        throw new ApiError(400, "A valid email address is required", { error: "A valid email address is required" });
      }
      if (!NAME_PATTERN.test(username)) {
        throw new ApiError(400, "Username must be between 3 and 16 characters and cannot contain special characters.", {
          error: "Username must be between 3 and 16 characters and cannot contain special characters.",
        });
      }
      if (db.users.some((u) => u.username.toLowerCase() === username.toLowerCase())) {
        throw new ApiError(400, "Username already exists", { error: "Username already exists" });
      }
      if (emailOwner(address)) {
        throw new ApiError(409, "This email address is already linked to another account", {
          error: "This email address is already linked to another account",
        });
      }
      const user = seedUser({ id: db.nextIds.user++, username, nickname: username });
      user.email = normalizeEmail(address);
      user.emailVerified = false;
      // The server mails a verification link at signup (this starts the
      // one-minute resend cooldown).
      user.emailToken = `mock-verify-${Date.now()}`;
      user.emailTokenAt = Date.now();
      db.users.push(user);
      db.currentUserId = user.id;
      // Mock recovery code: random-looking, stored plaintext (mock only).
      const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
      let raw = "";
      for (let i = 0; i < 16; i++) raw += alphabet[Math.floor(Math.random() * alphabet.length)];
      const recoveryCode = `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`;
      user.recoveryCode = recoveryCode;
      saveDB();
      return { success: true, recoveryCode };
    },

    verifyRecoveryCode: async (userId, code) => {
      await delay();
      const admin = requireAdmin();
      const user = db.users.find((u) => u.id === userId);
      if (!user) throw new ApiError(404, "User not found", { error: "User not found" });
      refuseOwnerTarget(admin, user);
      const normalize = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
      const hasCode = !!user.recoveryCode;
      return { hasCode, match: hasCode && normalize(user.recoveryCode!) === normalize(code) };
    },

    logout: async () => {
      await delay();
      db.currentUserId = null;
      saveDB();
      return { success: true };
    },

    /* ---------------- Palette ---------------- */
    getPalette: async () => {
      await delay();
      const colors = mockPalette().map((color) => ({ ...color }));
      return { version: colors.length + colors.filter((c) => c.paid).length, colors };
    },

    addPaletteColor: async (input) => {
      await delay();
      requireRole((role) => role === "owner");
      const clean = cleanPaletteInput({ name: input?.name ?? "", hex: input?.hex ?? "", paid: input?.paid === true, price: input?.price ?? 0 }, null);
      const palette = mockPalette().map((color) => ({ ...color }));
      if (palette.some((color) => color.hex.toUpperCase() === clean.hex)) throw paletteError(409, "This colour is in the palette already");
      if (palette.length >= MAX_COLOR_INDEX) throw paletteError(409, "The palette is full");
      const color: PaletteEntry = { id: palette.length + 1, name: clean.name!, hex: clean.hex!, paid: clean.paid!, price: clean.price!, enabled: true, custom: true };
      db.palette = [...palette, color];
      saveDB();
      return { color: { ...color } };
    },

    updatePaletteColor: async (id, patch) => {
      await delay();
      requireRole((role) => role === "owner");
      const palette = mockPalette().map((color) => ({ ...color }));
      const current = palette[id - 1];
      if (!Number.isInteger(id) || !current) throw paletteError(404, "Colour not found");
      if (!current.custom && (patch?.hex !== undefined || patch?.enabled !== undefined)) {
        throw paletteError(400, "A built-in colour keeps its colour value and cannot be retired");
      }
      const clean = cleanPaletteInput(patch ?? {}, current);
      if (clean.hex !== undefined && clean.hex !== current.hex.toUpperCase()) {
        if (palette.some((color) => color.id !== id && color.hex.toUpperCase() === clean.hex)) throw paletteError(409, "This colour is in the palette already");
        if (mockColorInUse(id)) throw paletteError(409, "This colour is on the canvas already, its value can no longer change");
      }
      Object.assign(current, clean);
      db.palette = palette;
      saveDB();
      return { color: { ...current } };
    },

    /* ---------------- Anti-bot ---------------- */
    // The mock has no human check: no site key, no step-up, no ticket.
    getSiteConfig: async () => ({ signupEmail: true, email: true, paintArea: null }),
    getAntibotConfig: async () => ({ turnstileSiteKey: null, stepUp: false, paintTicket: false }),
    getPaintTicket: async () => {
      await delay();
      currentUser();
      return { ticket: "mock-ticket", expiresAt: Date.now() + 10 * 60_000 };
    },
    verifyHuman: async () => {
      await delay();
      currentUser();
      return { ok: true as const, verifiedUntil: Date.now() + 30 * 60_000 };
    },
    getBotFlags: async (_status, page = 1) => {
      await delay();
      requireStaff();
      // A ring of two accounts with a second flag on one of them, and a lone account: the grouped view.
      const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
      const base = { status: "open" as const, resolvedBy: null, resolvedAt: null, note: null };
      const here = { tileX: 1023, tileY: 681, x: 430, y: 512, latitude: 51.5072, longitude: -0.1276 };
      const flags: BotFlag[] = [
        { ...base, id: 1, kind: "ring", hits: 3, details: { handoffs: 12, sharedDeviceHandoffs: 4, hours: 24 }, partners: [{ id: 9102, name: "rowscanner_alt" }], createdAt: at(50), updatedAt: at(12), location: here, user: { id: 9101, name: "rowscanner", pixelsPainted: 5210, createdAt: at(4000) } },
        { ...base, id: 2, kind: "cadence", hits: 1, details: { requests: 90, windowSeconds: 120, medianGapMs: 1100, sameSizeShare: 0.95, commonSize: 20 }, partners: [], createdAt: at(40), updatedAt: at(40), location: null, user: { id: 9200, name: "metronome", pixelsPainted: 880, createdAt: at(900) } },
        { ...base, id: 3, kind: "probe", hits: 2, details: { probesToday: 7 }, partners: [], createdAt: at(30), updatedAt: at(30), location: here, user: { id: 9102, name: "rowscanner_alt", pixelsPainted: 310, createdAt: at(300), timedOut: true } },
      ];
      return { total: flags.length, page, limit: 50, flags: page === 1 ? flags : [] };
    },
    getBotFlagCount: async () => {
      await delay();
      requireStaff();
      return { open: 3, enabled: true };
    },
    resolveBotFlag: async () => {
      await delay();
      requireStaff();
      throw new ApiError(404, "Not Found", { error: "Not Found", status: 404 });
    },

    requestPasswordReset: async ({ email }) => {
      await delay();
      if (!email) throw new ApiError(400, "Email required", { error: "Email required" });
      // Always success (no enumeration) — mock never actually sends anything.
      return { success: true };
    },

    resetPassword: async ({ token, password }) => {
      await delay();
      if (!token || !password) {
        throw new ApiError(400, "Token and password required", { error: "Token and password required" });
      }
      if (password.length < 8) {
        throw new ApiError(400, "Password must be at least 8 characters long", {
          error: "Password must be at least 8 characters long",
        });
      }
      // Mock accepts any token starting with "mock-" (documented in the UI).
      if (!token.startsWith("mock-")) {
        throw new ApiError(400, "Invalid or expired reset token", { error: "Invalid or expired reset token" });
      }
      return { success: true };
    },

    /* ---------------- /me ---------------- */
    getMe: async () => {
      await delay();
      return { ...toMeProfile(currentUser()), ...mockBadges(db, currentUser()) };
    },

    updateMe: async (req) => {
      await delay();
      const user = currentUser();
      if (req.name !== undefined) {
        // Server services/user.ts updateUser: trimmed; only a changed name is
        // checked, so a name stored before the rule can be sent back as it is.
        const name = req.name.trim();
        if (name !== displayName(user)) {
          // Banned accounts keep their name.
          if (user.banned) {
            throw new ApiError(403, "Suspended accounts cannot change their name", {
              error: "Suspended accounts cannot change their name",
              status: 403,
            });
          }
          if (!NAME_PATTERN.test(name)) throw new ApiError(400, DISPLAY_NAME_RULE, { error: DISPLAY_NAME_RULE, status: 400 });
          user.nickname = name;
        }
      }
      if (req.showLastPixel !== undefined) user.showLastPixel = req.showLastPixel;
      if (req.discord !== undefined) {
        if (user.discordUserId && req.discord !== user.discord) {
          throw new ApiError(400, "Can’t change Discord username while account is linked.", {
            error: "Can’t change Discord username while account is linked.",
            status: 400,
          });
        }
        if (req.discord.length > 32) throw new ApiError(400, "The discord has more than 32 characters", { error: "The discord has more than 32 characters", status: 400 });
        if (req.discord && !/^[\w.]+$/.test(req.discord)) {
          throw new ApiError(400, "Invalid discord username format", { error: "Invalid discord username format", status: 400 });
        }
        user.discord = req.discord || null;
      }
      saveDB();
      return { success: true };
    },

    getProfilePictures: async () => {
      await delay();
      return currentUser().profilePictures.map((p) => ({ ...p }));
    },

    uploadProfilePicture: async (image) => {
      await delay();
      const user = currentUser();
      assertMayChangePicture(user);
      if (user.droplets < 20_000) {
        throw new ApiError(400, "You do not have enough droplets.", { error: "You do not have enough droplets.", status: 400 });
      }
      // Same limit as the server (Batch 4, B-33): the largest file whose data URL fits 100,000 characters.
      if (image.size > 74_982) {
        throw new ApiError(413, "Image file too large (max 73 KB)", { error: "Image file too large (max 73 KB)", status: 413 });
      }
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new ApiError(400, "Invalid file data", { error: "Invalid file data", status: 400 }));
        reader.readAsDataURL(image);
      });
      if (dataUrl.length > 100_000) {
        throw new ApiError(400, "Picture URL too long", { error: "Picture URL too long", status: 400 });
      }
      user.droplets -= 20_000;
      const entry = { id: db.nextIds.picture++, url: dataUrl };
      user.profilePictures.unshift(entry);
      user.picture = dataUrl;
      saveDB();
      return { success: true as const, pictureId: entry.id, pictureUrl: dataUrl };
    },

    changeProfilePicture: async (pictureId) => {
      await delay();
      const user = currentUser();
      assertMayChangePicture(user);
      if (pictureId == null) {
        user.picture = null;
      } else {
        const entry = user.profilePictures.find((p) => p.id === pictureId);
        if (!entry) {
          throw new ApiError(400, "Profile picture not found or access denied", {
            error: "Profile picture not found or access denied",
            status: 400,
          });
        }
        user.picture = entry.url;
      }
      saveDB();
      return { success: true };
    },

    deleteAllSessions: async () => {
      await delay();
      currentUser();
      db.currentUserId = null;
      saveDB();
      return { success: true };
    },

    changeUsername: async (username, password) => {
      await delay();
      const user = currentUser();
      const fail = (status: number, error: string, extra: Record<string, unknown> = {}) => new ApiError(status, error, { error, status, ...extra });
      // The mock accepts any password except this one (see login).
      if (!password) throw fail(400, "Your current password is required");
      if (password === "wrong") throw fail(403, "Your current password is not correct");
      if (!user.emailVerified && !user.discordUserId) throw fail(403, "Verify your email or link Discord first");
      if (!NAME_PATTERN.test(username)) throw fail(400, "Username must be between 3 and 16 characters and cannot contain special characters.");
      if (username === user.username) throw fail(400, "That is already your username");
      const last = user.usernameChangedAt ? Date.parse(user.usernameChangedAt) : 0;
      const next = last + 30 * 24 * 60 * 60 * 1000;
      if (last && next > Date.now()) throw fail(429, "You changed your username recently", { nextChangeAt: new Date(next).toISOString() });
      if (db.users.some((u) => u.id !== user.id && u.username.toLowerCase() === username.toLowerCase())) throw fail(409, "Username already exists");
      user.username = username;
      user.usernameChangedAt = new Date().toISOString();
      saveDB();
      return { success: true, username };
    },

    changePassword: async (currentPassword, newPassword) => {
      await delay();
      const user = currentUser();
      const fail = (status: number, error: string) => new ApiError(status, error, { error, status });
      if (newPassword.length < 8) throw fail(400, "Password must be at least 8 characters long");
      if (!currentPassword) throw fail(400, "Your current password is required");
      if (currentPassword === "wrong") throw fail(403, "Your current password is not correct");
      if (!user.emailVerified && !user.discordUserId) throw fail(403, "Verify your email or link Discord first");
      if (newPassword === currentPassword) throw fail(400, "The new password is the same as the current one");
      return { success: true };
    },

    exportMyData: async (password) => {
      await delay();
      if (!password) throw new ApiError(400, "Your current password is required", { error: "Your current password is required", status: 400 });
      if (password === "wrong") throw new ApiError(403, "Your current password is not correct", { error: "Your current password is not correct", status: 403 });
      const user = currentUser();
      return { exportedAt: new Date().toISOString(), account: { id: user.id, username: user.username, displayName: user.nickname } };
    },

    deleteMe: async (confirmText, password) => {
      await delay();
      const user = currentUser();
      if (!password) throw new ApiError(400, "Your current password is required", { error: "Your current password is required", status: 400 });
      if (password === "wrong") throw new ApiError(403, "Your current password is not correct", { error: "Your current password is not correct", status: 403 });
      if (confirmText !== (user.nickname || user.username)) {
        throw new ApiError(400, "Invalid confirm text", { error: "Invalid confirm text", status: 400 });
      }
      // Like the server's default: a 7-day grace period, signed out now.
      db.currentUserId = null;
      saveDB();
      return { success: true, deletesAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString() };
    },

    /* ---------------- Pixel / map ---------------- */
    getRandomTile: async () => {
      await delay();
      const tileKeys = Object.keys(db.pixelsByTile);
      if (tileKeys.length === 0) return { pixel: { x: 500, y: 500 }, tile: { x: 1024, y: 1024 } };
      const tileKey = tileKeys[Math.floor(Math.random() * tileKeys.length)];
      const pixelKeys = Object.keys(db.pixelsByTile[tileKey]);
      const pixelKey = pixelKeys[Math.floor(Math.random() * pixelKeys.length)];
      const [tileX, tileY] = tileKey.split(",").map(Number);
      const [x, y] = pixelKey.split(",").map(Number);
      return { pixel: { x, y }, tile: { x: tileX, y: tileY } };
    },

    batchPreviewUrl: () =>
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    getRegionAt: async (_season, tileX, tileY, x, y) => {
      await delay();
      if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x > 999 || y < 0 || y > 999) {
        throw new ApiError(400, "Bad Request", { error: "Bad Request", status: 400 });
      }
      const center = tilePixelCenterLngLat(tileX, tileY, x, y);
      return { region: regionForLngLat(center.lng, center.lat) };
    },
    getPixelInfo: async (_season, tileX, tileY, x, y) => {
      await delay();
      if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x > 999 || y < 0 || y > 999) {
        throw new ApiError(400, "Bad Request", { error: "Bad Request", status: 400 });
      }
      const center = tilePixelCenterLngLat(tileX, tileY, x, y);
      const region = regionForLngLat(center.lng, center.lat);
      const pixel = db.pixelsByTile[`${tileX},${tileY}`]?.[`${x},${y}`];
      if (!pixel) return { region, paintedBy: { id: 0 } } satisfies PixelInfo;
      const painter = db.users.find((u) => u.id === pixel.userId);
      if (!painter || painter.banned) {
        return {
          region,
          paintedBy: { id: -1, name: "Banned", paintedAt: pixel.paintedAt },
        } satisfies PixelInfo;
      }
      const alliance = painter.allianceId != null ? db.alliances.find((a) => a.id === painter.allianceId) : undefined;
      return {
        region,
        paintedBy: {
          id: painter.id,
          name: painter.nickname || painter.username,
          allianceId: painter.allianceId ?? 0,
          allianceName: alliance?.name ?? "",
          equippedFlag: painter.equippedFlag,
          picture: painter.picture,
          discord: painter.discord,
          discordUserId: painter.discordUserId,
          verified: painter.verified,
          paintedAt: pixel.paintedAt,
          ...mockBadges(db, painter),
        },
      } satisfies PixelInfo;
    },

    paint: async (_season, tileX, tileY, req: PaintRequest) => {
      await delay();
      const user = currentUser();

      const { colors, coords } = req;
      if (
        !Array.isArray(colors) ||
        !Array.isArray(coords) ||
        colors.some((c) => !Number.isInteger(c) || c < 0 || c > mockPalette().length) ||
        coords.length !== colors.length * 2
      ) {
        throw new ApiError(400, "Bad Request", { error: "Bad Request", status: 400 });
      }

      // Server routes/pixel.ts: after the body check, a banned or timed-out
      // painter gets 451 { err: <reason>, suspension: "ban" | "timeout" }.
      const suspension = suspensionError(user);
      if (suspension) throw suspension;
      // REQUIRE_LINKED_TO_PAINT (mock-link-form.ts): 403 with the code "link_required".
      const linkRequired = mockLinkRequiredError(linkWorld(), user);
      if (linkRequired) throw linkRequired;

      // Colour clash (server pixel.ts): inside its area a player paints only
      // their team colour, owned or not. Admins are not bound.
      const clashRule = isAdminRole(user.role) ? null : mockClashRule(db.gameEvents ?? [], user.id, tileX, tileY);
      if (clashRule) {
        const text =
          clashRule.colors === null
            ? "Join the colour clash to paint in its area."
            : colors.some((c) => !clashRule.colors!.includes(c))
              ? "Only your team colours can be painted in the colour clash area."
              : null;
        if (text) throw new ApiError(400, text, { error: text, status: 400 });
      }

      // Paid-color gating (32..63 need the extraColorsBitmap bit; 0 eraser free).
      for (const color of colors) {
        if (clashRule?.colors?.includes(color)) continue;
        {
          if (!mockOwnsColor(user, color)) {
            throw new ApiError(403, "attempted to paint with a colour that was not purchased.", {
              error: "attempted to paint with a colour that was not purchased.",
              status: 403,
            });
          }
        }
      }

      // Admin eraser: all-zero colors → delete without charge/reward accounting.
      const isAdminEraser = isAdminRole(user.role) && colors.every((c) => c === TRANSPARENT_INDEX);
      if (isAdminEraser) {
        let removed = 0;
        const tileKey = `${tileX},${tileY}`;
        for (let i = 0; i < colors.length; i++) {
          const x = coords[i * 2];
          const y = coords[i * 2 + 1];
          if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x > 999 || y < 0 || y > 999) continue;
          if (db.pixelsByTile[tileKey]?.[`${x},${y}`]) {
            delete db.pixelsByTile[tileKey][`${x},${y}`];
            removed++;
          }
        }
        saveDB();
        bumpPixelsVersion();
        return { painted: removed };
      }

      // Charge cost: 1/px, 0.9/px when the pixel's region flag is owned.
      recharge(user);
      let totalCost = 0;
      const ops: Array<{ x: number; y: number; color: number }> = [];
      for (let i = 0; i < colors.length; i++) {
        const x = coords[i * 2];
        const y = coords[i * 2 + 1];
        if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x > 999 || y < 0 || y > 999) continue;
        ops.push({ x, y, color: colors[i] });
        const center = tilePixelCenterLngLat(tileX, tileY, x, y);
        const region = regionForLngLat(center.lng, center.lat);
        totalCost += user.ownedFlags.includes(region.flagId) ? 0.9 : 1;
      }
      if (user.currentCharges < totalCost) {
        throw new ApiError(403, "attempted to paint more pixels than there was charges.", {
          error: "attempted to paint more pixels than there was charges.",
          status: 403,
        });
      }

      user.currentCharges -= totalCost;
      user.chargesLastUpdatedAt = Date.now();

      const levelBefore = Math.floor(levelForPixels(user.pixelsPainted));
      let painted = 0;
      const placed: Array<{ globalX: number; globalY: number }> = [];
      const tileKey = `${tileX},${tileY}`;
      for (const op of ops) {
        if (op.color === TRANSPARENT_INDEX) {
          if (db.pixelsByTile[tileKey]?.[`${op.x},${op.y}`]) {
            delete db.pixelsByTile[tileKey][`${op.x},${op.y}`];
          }
          painted++;
          continue;
        }
        (db.pixelsByTile[tileKey] ??= {})[`${op.x},${op.y}`] = {
          colorId: op.color,
          userId: user.id,
          paintedAt: new Date().toISOString(),
        };
        painted++;
        user.pixelsPainted += 1;
        user.droplets += 1; // +1 droplet per painted pixel
        placed.push({ globalX: tileX * 1000 + op.x, globalY: tileY * 1000 + op.y });
      }
      // Alliance missions count these pixels; near the headquarters they pay cashback.
      recordPaint(user, db.alliances.find((a) => a.id === user.allianceId), placed);

      // Level-up rewards: +500 droplets, +2 maxCharges per integer level crossed.
      const levelAfter = Math.floor(levelForPixels(user.pixelsPainted));
      for (let level = levelBefore + 1; level <= levelAfter; level++) {
        void level;
        user.droplets += 500;
        user.maxCharges += 2;
      }

      if (user.allianceId != null) {
        const alliance = db.alliances.find((a) => a.id === user.allianceId);
        if (alliance) alliance.pixelsPainted += painted;
      }

      // Typed events: treasure spots, then progress and payouts.
      if (db.gameEvents?.length) {
        mockTreasurePaint(eventWorld(), db.gameEvents, user.id, isAdminRole(user.role), tileX, tileY, ops);
        sweepEvents();
      }

      saveDB();
      bumpPixelsVersion();
      return { painted };
    },

    /* ---------------- Store & flags ---------------- */
    purchase: async (req) => {
      await delay();
      const user = currentUser();
      const { id, amount = 1, variant } = req.product;
      const product = STORE_PRODUCTS.find((p) => p.id === id);
      if (!product) {
        throw new ApiError(400, "Invalid item", { error: "Invalid item", status: 400 });
      }
      if (!Number.isInteger(amount) || amount < 1) {
        throw new ApiError(400, "Bad Request", { error: "Bad Request", status: 400 });
      }
      if ((id === PRODUCT_PAID_COLOR || id === PRODUCT_FLAG) && variant === undefined) {
        throw new ApiError(400, "Bad Request", { error: "Bad Request", status: 400 });
      }
      const colour = id === PRODUCT_PAID_COLOR ? mockPalette()[variant! - 1] : undefined;
      if (id === PRODUCT_PAID_COLOR && (!Number.isInteger(variant) || !colour || !colour.enabled || !colour.paid)) {
        throw new ApiError(400, "Bad Request", { error: "Bad Request", status: 400 });
      }
      if (colour && mockOwnsColor(user, colour.id)) {
        throw new ApiError(409, "Already owned", { error: "Already owned", status: 409 });
      }
      if (id === PRODUCT_FLAG && (variant! < 1 || variant! > 251)) {
        throw new ApiError(400, "Bad Request", { error: "Bad Request", status: 400 });
      }
      const cost = colour ? colour.price : product.price * amount;
      if (user.droplets < cost) {
        throw new ApiError(403, "Forbidden", { error: "Forbidden", status: 403 });
      }
      user.droplets -= cost;
      switch (id) {
        case PRODUCT_MAX_CHARGES:
          user.maxCharges += 5 * amount;
          break;
        case PRODUCT_PAINT_CHARGES:
          recharge(user);
          user.currentCharges += 30 * amount; // may exceed max
          break;
        case PRODUCT_PAID_COLOR:
          if (variant! >= PAID_PALETTE_INDEX && variant! < 64) user.extraColorsBitmap |= 1 << (variant! - PAID_PALETTE_INDEX);
          else user.ownedColors = [...(user.ownedColors ?? []), variant!];
          break;
        case PRODUCT_FLAG:
          if (!user.ownedFlags.includes(variant!)) user.ownedFlags.push(variant!);
          break;
      }
      // Server routes/store.ts records no purchase row and leaves isCustomer
      // alone (a droplet purchase is not a payment).
      saveDB();
      return { success: true };
    },

    equipFlag: async (id) => {
      await delay();
      const user = currentUser();
      if (!Number.isInteger(id) || id < 0 || id > 251) {
        throw new ApiError(400, "Bad Request", { error: "Bad Request", status: 400 });
      }
      if (id === 0) {
        if (user.equippedFlag === 0) throw new ApiError(403, "Forbidden", { error: "Forbidden", status: 403 });
        user.equippedFlag = 0;
      } else {
        if (!user.ownedFlags.includes(id)) throw new ApiError(403, "Forbidden", { error: "Forbidden", status: 403 });
        user.equippedFlag = id;
      }
      saveDB();
      return { success: true };
    },

    // FRONTEND EXTENSION — the real backend 404s here; mock completes instantly.
    createCheckoutSession: async (droplets) => {
      await delay();
      const user = currentUser();
      const session: CheckoutSession = {
        id: `mock_cs_${Date.now()}`,
        url: `/payment/success?session=mock_cs_${Date.now()}`,
        droplets,
        status: "completed",
      };
      user.droplets += droplets;
      user.isCustomer = true;
      saveDB();
      return session;
    },

    getMyPurchases: async () => {
      await delay();
      const user = currentUser();
      return db.purchases.filter((p) => p.userId === user.id).map((p) => ({ ...p }));
    },

    /* ---------------- Alliance ---------------- */
    getMyAlliance: async () => {
      await delay();
      const user = currentUser();
      const alliance = db.alliances.find((a) => a.id === user.allianceId);
      if (!alliance) throw new ApiError(404, "No Alliance", { error: "No Alliance", status: 404 });
      const template = allianceTemplateOf(alliance);
      return {
        id: alliance.id,
        name: alliance.name,
        description: alliance.description,
        hq:
          alliance.hqLatitude != null && alliance.hqLongitude != null
            ? { latitude: alliance.hqLatitude, longitude: alliance.hqLongitude }
            : null,
        members: db.users.filter((u) => u.allianceId === alliance.id).length,
        pixelsPainted: alliance.pixelsPainted,
        role: user.allianceRole,
        ...(user.allianceRole === "admin" && {
          renameFrom: (() => {
            const at = mockRenamedAt.get(alliance.id);
            return at && Date.now() - at < 7 * 24 * 60 * 60 * 1000 ? new Date(at + 7 * 24 * 60 * 60 * 1000).toISOString() : null;
          })(),
        }),
        createdAt: alliance.createdAt,
        updatedAt: alliance.updatedAt,
        ...allianceExtras(alliance),
        ...allianceSocialExtras(db, user, alliance),
        ...(template ? { template: { name: template.name, imageHash: template.imageHash, setAt: template.setAt } } : {}),
      } satisfies Alliance;
    },

    getAllianceTemplate: async () => {
      await delay();
      const user = currentUser();
      const alliance = db.alliances.find((a) => a.id === user.allianceId);
      if (!alliance) throw new ApiError(403, "Forbidden", { error: "Forbidden", status: 403 });
      const template = allianceTemplateOf(alliance);
      if (!template) return { template: null };
      const { image: _image, setByUserId, ...info } = template;
      const setter = db.users.find((u) => u.id === setByUserId);
      return {
        template: { ...info, setBy: { id: setByUserId, name: setter ? setter.nickname || setter.username : "Unknown" } },
        ...mockAllianceTemplateBoard(db, user, template),
      };
    },

    getAllianceTemplateImage: async () => {
      await delay();
      const user = currentUser();
      const alliance = db.alliances.find((a) => a.id === user.allianceId);
      if (!alliance) throw new ApiError(403, "Forbidden", { error: "Forbidden", status: 403 });
      const template = allianceTemplateOf(alliance);
      if (!template) throw new ApiError(404, "Not Found", { error: "Not Found", status: 404 });
      return template.image;
    },

    setAllianceTemplate: async (templateId) => {
      await delay();
      const user = currentUser();
      const alliance = db.alliances.find((a) => a.id === user.allianceId);
      if (!alliance || user.allianceRole !== "admin") throw new ApiError(403, "Forbidden", { error: "Forbidden", status: 403 });
      const source = templatesOf(user).find((entry) => entry.id === templateId);
      if (!source) throw new ApiError(404, "Template not found", { error: "Template not found", status: 404 });
      const { name, image, imageHash, imageMime, naturalW, naturalH, gx, gy, w, h } = source;
      alliance.template = { name, image, imageHash, imageMime, naturalW, naturalH, gx, gy, w, h, setByUserId: user.id, setAt: new Date().toISOString() };
      socialLog(db, alliance.id, "template-set", user.id, undefined, { name });
      saveDB();
      return { success: true };
    },

    removeAllianceTemplate: async () => {
      await delay();
      const user = currentUser();
      const alliance = db.alliances.find((a) => a.id === user.allianceId);
      if (!alliance || user.allianceRole !== "admin") throw new ApiError(403, "Forbidden", { error: "Forbidden", status: 403 });
      alliance.template = null;
      socialLog(db, alliance.id, "template-removed", user.id);
      saveDB();
      return { success: true };
    },

    donateToAllianceTreasury: async (amount) => {
      await delay();
      const { user, alliance } = myAlliance();
      const result = donateToTreasury(user, alliance, amount);
      saveDB();
      return result;
    },

    getAllianceTreasury: async () => {
      await delay();
      return treasuryView(myAlliance().alliance);
    },

    getAllianceProgress: async () => {
      await delay();
      const { user, alliance } = myAlliance();
      return progressView(db.users, alliance, user, db.allianceClaims ?? []);
    },

    claimAllianceReward: async (key) => {
      await delay();
      const { user, alliance } = myAlliance();
      const result = claimReward(db.users, alliance, user, (db.allianceClaims ??= []), key);
      saveDB();
      return result;
    },

    setAllianceImage: async (kind, image) => {
      await delay();
      const { user, alliance } = myAlliance();
      const result = setAllianceImage(user, alliance, kind, image);
      saveDB();
      return result;
    },

    removeAllianceImage: async (kind) => {
      await delay();
      const { user, alliance } = myAlliance();
      const result = removeAllianceImage(user, alliance, kind);
      saveDB();
      return result;
    },

    allianceImageUrl: (hash) => allianceImageByHash(db.alliances, hash),

    showAllianceHeadquarters: async () => {
      await delay();
      const { user, alliance } = myAlliance();
      const result = showHeadquarters(user, alliance);
      saveDB();
      return result;
    },
    hideAllianceHeadquarters: async () => {
      await delay();
      const { user, alliance } = myAlliance();
      const result = hideHeadquarters(user, alliance);
      saveDB();
      return result;
    },
    // Alliance social (group A): chat, activity, requests, invite limits, public page.
    ...createAllianceSocialMock({
      db: () => db,
      currentUser,
      delay,
      save: saveDB,
      uuid,
      templateOf: (alliance) => allianceTemplateOf(alliance as MockAlliance),
      fileChatReport: (report) => {
        // The server files it without an image; the mock's check wants one.
        createTicketFromReport({ ...report, zoom: 11, image: new Blob(["chat"]) }, null, { playerLimits: true }).chatReport = true;
        saveDB();
      },
      chatReportNotesOf: (userId) => db.tickets.filter((ticket) => ticket.chatReport && ticket.reporterId === userId).map((ticket) => ticket.notes),
    }),

    getAllianceHqs: async () => {
      await delay();
      return headquartersMarkers(db.alliances);
    },

    createAlliance: async (name) => {
      await delay();
      const user = currentUser();
      if (typeof name !== "string") throw new ApiError(400, "Alliance name is required", { error: "Alliance name is required", status: 400 });
      if (name.trim().length === 0) throw new ApiError(400, "empty_name", { error: "empty_name", status: 400 });
      if (name.length > 16) throw new ApiError(400, "max_characters", { error: "max_characters", status: 400 });
      if (user.allianceId != null) throw new ApiError(400, "Already in alliance", { error: "Already in alliance", status: 400 });
      if (db.alliances.some((a) => a.name.toLowerCase() === name.toLowerCase())) {
        throw new ApiError(400, "name_taken", { error: "name_taken", status: 400 });
      }
      const id = Math.max(0, ...db.alliances.map((a) => a.id)) + 1;
      db.alliances.push({
        id,
        name,
        description: "",
        hqLatitude: null,
        hqLongitude: null,
        pixelsPainted: 0,
        invites: [uuid()],
        bannedUserIds: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      user.allianceId = id;
      user.allianceRole = "admin";
      user.allianceJoinedAt = new Date().toISOString();
      saveDB();
      return { id };
    },

    renameMyAlliance: async (raw) => {
      await delay();
      const user = currentUser();
      const alliance = db.alliances.find((a) => a.id === user.allianceId);
      if (!alliance || user.allianceRole !== "admin") throw new ApiError(403, "Forbidden", { error: "Forbidden", status: 403 });
      const name = raw.trim();
      const refuse = (error: string) => new ApiError(400, error, { error, status: 400 });
      if (!name) throw refuse("empty_name");
      if (name.length > 16) throw refuse("max_characters");
      if (db.alliances.some((a) => a.id !== alliance.id && a.name.toLowerCase() === name.toLowerCase())) throw refuse("name_taken");
      const at = mockRenamedAt.get(alliance.id);
      if (at && Date.now() - at < 7 * 24 * 60 * 60 * 1000) throw refuse("rename_wait");
      alliance.name = name;
      mockRenamedAt.set(alliance.id, Date.now());
      saveDB();
      return { success: true, name };
    },

    updateAllianceDescription: async (description) => {
      await delay();
      const user = currentUser();
      const alliance = db.alliances.find((a) => a.id === user.allianceId);
      if (!alliance || user.allianceRole !== "admin") throw new ApiError(403, "Forbidden", { error: "Forbidden", status: 403 });
      if (description.length > 500) {
        throw new ApiError(400, "Description too long (max 500 characters)", { error: "Description too long (max 500 characters)", status: 400 });
      }
      alliance.description = description;
      alliance.updatedAt = new Date().toISOString();
      saveDB();
      return { success: true };
    },

    getAllianceInvites: async () => {
      await delay();
      const user = currentUser();
      const alliance = db.alliances.find((a) => a.id === user.allianceId);
      if (!alliance || user.allianceRole !== "admin") throw new ApiError(403, "Forbidden", { error: "Forbidden", status: 403 });
      if (alliance.invites.length === 0) alliance.invites.push(uuid());
      saveDB();
      return [...alliance.invites];
    },

    joinAlliance: async (invite) => {
      await delay();
      const user = currentUser();
      if (!invite) throw new ApiError(400, "Invalid invite", { error: "Invalid invite", status: 400 });
      const alliance = db.alliances.find((a) => a.invites.includes(invite));
      if (!alliance) throw new ApiError(404, "Not Found", { error: "Not Found", status: 404 });
      if (user.allianceId === alliance.id) return { success: true };
      if (user.allianceId != null) {
        // Server quirk: 400 "Already Reported" — mirrored for fidelity.
        throw new ApiError(400, "Already Reported", { error: "Already Reported", status: 400 });
      }
      if (alliance.bannedUserIds.includes(user.id)) throw new ApiError(403, "Forbidden", { error: "Forbidden", status: 403 });
      consumeMockInvite(db, invite);
      socialJoined(db, alliance.id, user.id);
      user.allianceId = alliance.id;
      user.allianceRole = "member";
      user.allianceJoinedAt = new Date().toISOString();
      saveDB();
      return { success: true };
    },

    updateAllianceHeadquarters: async (latitude, longitude) => {
      await delay();
      const user = currentUser();
      const alliance = db.alliances.find((a) => a.id === user.allianceId);
      if (!alliance || user.allianceRole !== "admin") throw new ApiError(403, "Forbidden", { error: "Forbidden", status: 403 });
      payHeadquartersMove(user, alliance);
      alliance.hqLatitude = latitude;
      alliance.hqLongitude = longitude;
      alliance.updatedAt = new Date().toISOString();
      saveDB();
      return { success: true, treasury: alliance.treasury ?? 0 };
    },

    getAllianceMembers: async (page) => {
      await delay();
      const user = currentUser();
      const alliance = db.alliances.find((a) => a.id === user.allianceId);
      if (!alliance || user.allianceRole !== "admin") throw new ApiError(403, "Forbidden", { error: "Forbidden", status: 403 });
      const pageSize = 50;
      const all = db.users
        .filter((u) => u.allianceId === alliance.id)
        .map((u) => ({ id: u.id, name: u.nickname || u.username, role: u.allianceRole, ...(u.picture ? { picture: u.picture } : {}) }));
      const start = page * pageSize;
      return { data: all.slice(start, start + pageSize), hasNext: all.length > start + pageSize };
    },

    getAllianceBannedMembers: async (page) => {
      await delay();
      const user = currentUser();
      const alliance = db.alliances.find((a) => a.id === user.allianceId);
      if (!alliance || user.allianceRole !== "admin") throw new ApiError(403, "Forbidden", { error: "Forbidden", status: 403 });
      const pageSize = 50;
      const all = alliance.bannedUserIds.map((id) => {
        const u = db.users.find((x) => x.id === id);
        return { id, name: u ? u.nickname || u.username : `#${id}`, picture: u?.picture ?? null };
      });
      const start = page * pageSize;
      return { data: all.slice(start, start + pageSize), hasNext: all.length > start + pageSize };
    },

    leaveAlliance: async () => {
      await delay();
      const user = currentUser();
      if (user.allianceId == null) throw new ApiError(403, "Forbidden", { error: "Forbidden", status: 403 });
      const alliance = db.alliances.find((a) => a.id === user.allianceId);
      user.allianceId = null;
      user.allianceRole = "member";
      user.allianceJoinedAt = null;
      if (alliance) {
        const members = db.users.filter((u) => u.allianceId === alliance.id);
        if (members.length === 0) {
          db.alliances = db.alliances.filter((a) => a.id !== alliance.id);
          socialDissolved(db, alliance.id);
        } else if (!members.some((m) => m.allianceRole === "admin")) {
          members[0].allianceRole = "admin"; // promote a random member
        }
      }
      saveDB();
      return { success: true };
    },

    giveAllianceAdmin: async (promotedUserId) => {
      await delay();
      const user = currentUser();
      const target = db.users.find((u) => u.id === promotedUserId);
      if (user.allianceRole !== "admin" || user.allianceId == null || !target || target.allianceId !== user.allianceId) {
        throw new ApiError(403, "Forbidden", { error: "Forbidden", status: 403 });
      }
      target.allianceRole = "admin";
      socialLog(db, user.allianceId, "promoted", target.id, user.id);
      saveDB();
      return {};
    },

    banAllianceMember: async (bannedUserId) => {
      await delay();
      const user = currentUser();
      const alliance = db.alliances.find((a) => a.id === user.allianceId);
      const target = db.users.find((u) => u.id === bannedUserId);
      if (!alliance || user.allianceRole !== "admin" || !target || target.allianceId !== alliance.id) {
        throw new ApiError(403, "Forbidden", { error: "Forbidden", status: 403 });
      }
      target.allianceId = null;
      target.allianceRole = "member";
      target.allianceJoinedAt = null;
      alliance.bannedUserIds.push(bannedUserId);
      socialLog(db, alliance.id, "removed", bannedUserId, user.id);
      alliance.bannedAt = { ...alliance.bannedAt, [bannedUserId]: new Date().toISOString() };
      saveDB();
      return { success: true };
    },

    unbanAllianceMember: async (unbannedUserId) => {
      await delay();
      const user = currentUser();
      const alliance = db.alliances.find((a) => a.id === user.allianceId);
      if (!alliance || user.allianceRole !== "admin") throw new ApiError(403, "Forbidden", { error: "Forbidden", status: 403 });
      alliance.bannedUserIds = alliance.bannedUserIds.filter((id) => id !== unbannedUserId);
      socialLog(db, alliance.id, "restored", unbannedUserId, user.id);
      saveDB();
      return { success: true };
    },

    getAllianceLeaderboard: async (_mode: LeaderboardMode) => {
      await delay();
      const user = currentUser();
      if (user.allianceId == null) throw new ApiError(403, "Forbidden", { error: "Forbidden", status: 403 });
      return db.users
        .filter((u) => u.allianceId === user.allianceId && u.pixelsPainted > 0)
        .sort((a, b) => b.pixelsPainted - a.pixelsPainted)
        .slice(0, 50)
        .map((u) => ({
          userId: u.id,
          name: u.nickname || u.username,
          ...(u.picture ? { picture: u.picture } : {}),
          equippedFlag: u.equippedFlag,
          pixelsPainted: u.pixelsPainted,
          ...mockBadges(db, u),
        }));
    },

    /* ---------------- Favorite locations ---------------- */
    addFavoriteLocation: async (req) => {
      await delay();
      const user = currentUser();
      if (typeof req.latitude !== "number" || typeof req.longitude !== "number") {
        throw new ApiError(400, "Invalid coordinates", { error: "Invalid coordinates", status: 400 });
      }
      if (user.favoriteLocations.length >= 10 + Math.floor(Math.floor(levelForPixels(user.pixelsPainted)) / 10)) {
        throw new ApiError(403, "Maximum favorite locations reached", { error: "Maximum favorite locations reached", status: 403 });
      }
      const entry = { id: db.nextIds.favorite++, name: req.name ?? "", latitude: req.latitude, longitude: req.longitude };
      user.favoriteLocations.push(entry);
      saveDB();
      return { id: entry.id, success: true as const };
    },

    deleteFavoriteLocation: async (id) => {
      await delay();
      const user = currentUser();
      const before = user.favoriteLocations.length;
      user.favoriteLocations = user.favoriteLocations.filter((f) => f.id !== id);
      if (user.favoriteLocations.length === before) {
        throw new ApiError(404, "Favorite location not found", { error: "Favorite location not found", status: 404 });
      }
      saveDB();
      return { success: true };
    },

    renameFavoriteLocation: async (id, name) => {
      await delay();
      const fav = currentUser().favoriteLocations.find((f) => f.id === id);
      if (!fav) {
        throw new ApiError(404, "Favorite location not found", { error: "Favorite location not found", status: 404 });
      }
      fav.name = name.trim().slice(0, 64);
      saveDB();
      return { success: true };
    },

    /* ---------------- Account templates ---------------- */
    getTemplates: async () => {
      await delay();
      return { templates: templatesOf(currentUser()).map(templateMeta), limits: { ...MOCK_TEMPLATE_LIMITS } };
    },

    getTemplateImage: async ({ id }) => {
      await delay();
      const template = templatesOf(currentUser()).find((entry) => entry.id === id);
      if (!template) throw new ApiError(404, "Template not found", { error: "Template not found", status: 404 });
      return template.image;
    },

    createTemplate: async (req) => {
      await delay();
      const user = currentUser();
      const list = templatesOf(user);
      if (list.length >= MOCK_TEMPLATE_LIMITS.maxTemplates) {
        const error = `You can save up to ${MOCK_TEMPLATE_LIMITS.maxTemplates} templates`;
        throw new ApiError(409, error, { error, status: 409 });
      }
      const fields = checkedTemplateFields(req);
      if (!fields.image || !fields.name || fields.w == null || fields.h == null) {
        throw new ApiError(400, "The template is incomplete", { error: "The template is incomplete", status: 400 });
      }
      checkTemplatePixels(fields.w, fields.h);
      const all = db.users.flatMap((entry) => entry.templates ?? []);
      const template: MockTemplate = {
        id: all.reduce((max, entry) => Math.max(max, entry.id), 0) + 1,
        name: fields.name,
        image: fields.image,
        imageHash: fields.imageHash!,
        imageMime: fields.imageMime!,
        // The mock cannot decode the image: the placed size stands in.
        naturalW: fields.w,
        naturalH: fields.h,
        gx: fields.gx ?? 0,
        gy: Math.min(fields.gy ?? 0, 2_048_000 - fields.h),
        w: fields.w,
        h: fields.h,
        opacity: fields.opacity ?? 0.7,
        visible: fields.visible ?? true,
        locked: fields.locked ?? false,
        aspectLock: fields.aspectLock ?? true,
        easyPaint: fields.easyPaint ?? false,
        disabled: fields.disabled ?? [],
        sortOrder: fields.sortOrder ?? list.length,
        updatedAt: new Date().toISOString(),
      };
      list.push(template);
      saveDB();
      return { template: templateMeta(template) };
    },

    updateTemplate: async (id, req) => {
      await delay();
      const template = templatesOf(currentUser()).find((entry) => entry.id === id);
      if (!template) throw new ApiError(404, "Template not found", { error: "Template not found", status: 404 });
      const fields = checkedTemplateFields(req);
      // The placed size is checked whole: a new width against the height it keeps.
      const h = fields.h ?? template.h;
      checkTemplatePixels(fields.w ?? template.w, h);
      Object.assign(template, fields, { updatedAt: new Date().toISOString() });
      template.gy = Math.min(template.gy, 2_048_000 - h);
      saveDB();
      return { template: templateMeta(template) };
    },

    deleteTemplate: async (id) => {
      await delay();
      const user = currentUser();
      const list = templatesOf(user);
      if (!list.some((entry) => entry.id === id)) {
        throw new ApiError(404, "Template not found", { error: "Template not found", status: 404 });
      }
      user.templates = list.filter((entry) => entry.id !== id);
      saveDB();
      return { success: true };
    },

    /* ---------------- Template gallery and favourite folders (mock-gallery.ts) ---------------- */
    ...createGalleryMock({
      me: currentUser,
      users: () => db.users,
      templates: (user) => templatesOf(user as MockUser),
      store: () => db,
      save: saveDB,
      delay,
    }),

    /* ---------------- Leaderboards ---------------- */
    getRegionLeaderboard: async (_mode, _country = 0, limit = 50) => {
      await delay();
      // Mock: attribute seeded pixels to regions deterministically.
      const entries: LeaderboardEntry[] = CITIES.map((city, i) => ({
        id: city.regionId,
        name: city.name,
        pixelsPainted: 120_000 - i * 9_731,
        cityId: city.cityId,
        number: 1,
        countryId: city.countryId,
        lastLatitude: city.lat,
        lastLongitude: city.lng,
      })).sort((a, b) => b.pixelsPainted - a.pixelsPainted);
      return entries.slice(0, Math.min(50, Math.max(1, limit)));
    },

    getCountryLeaderboard: async (_mode) => {
      await delay();
      const byCountry = new Map<number, number>();
      for (const u of db.users) {
        const id = countryCodeToId(u.country);
        byCountry.set(id, (byCountry.get(id) ?? 0) + u.pixelsPainted);
      }
      return [...byCountry.entries()]
        .map(([id, pixelsPainted]) => ({ id, pixelsPainted }))
        .sort((a, b) => b.pixelsPainted - a.pixelsPainted)
        .slice(0, 50);
    },

    getPlayerLeaderboard: async (_mode) => {
      await delay();
      return db.users
        .filter((u) => u.role === "user" && u.pixelsPainted > 0)
        .sort((a, b) => b.pixelsPainted - a.pixelsPainted)
        .slice(0, 50)
        .map((u) => {
          const alliance = u.allianceId != null ? db.alliances.find((a) => a.id === u.allianceId) : undefined;
          return {
            id: u.id,
            name: u.nickname || u.username,
            ...(u.picture ? { picture: u.picture } : {}),
            allianceId: u.allianceId ?? undefined,
            allianceName: alliance?.name ?? undefined,
            ...(u.equippedFlag ? { equippedFlag: u.equippedFlag } : {}),
            ...(u.discord ? { discord: u.discord } : {}),
            pixelsPainted: u.pixelsPainted,
            ...mockBadges(db, u),
          } satisfies LeaderboardEntry;
        });
    },

    getAllianceLeaderboardTop: async (_mode) => {
      await delay();
      return db.alliances
        .filter((a) => a.pixelsPainted > 0)
        .sort((a, b) => b.pixelsPainted - a.pixelsPainted)
        .slice(0, 50)
        .map((a) => ({ id: a.id, name: a.name, pixelsPainted: a.pixelsPainted }));
    },

    getRegionPlayersLeaderboard: async (_city, _mode) => {
      await delay();
      return db.users
        .filter((u) => u.role === "user" && u.pixelsPainted > 0)
        .sort((a, b) => b.pixelsPainted - a.pixelsPainted)
        .slice(0, 50)
        .map((u) => {
          const alliance = u.allianceId != null ? db.alliances.find((a) => a.id === u.allianceId) : undefined;
          return {
            id: u.id,
            name: u.nickname || u.username,
            allianceId: u.allianceId ?? 0,
            allianceName: alliance?.name ?? "",
            pixelsPainted: u.pixelsPainted,
          } satisfies LeaderboardEntry;
        });
    },

    // The mock: alliances with 25M lifetime pixels or more.
    getTopAlliances: async () => {
      await delay();
      return { alliances: db.alliances.filter((a) => a.pixelsPainted >= 25_000_000).map((a) => ({ id: a.id, name: a.name })) };
    },

    // The mock: the alliance with the most pixels holds every city.
    getRegionClaim: async (city) => {
      await delay();
      const top = [...db.alliances].filter((a) => a.pixelsPainted >= 2000).sort((a, b) => b.pixelsPainted - a.pixelsPainted)[0];
      return {
        cityId: city,
        holder: top ? { id: top.id, name: top.name, since: new Date(Date.now() - 5 * 86_400_000).toISOString(), share: 41 } : null,
      };
    },

    getRegionAlliancesLeaderboard: async (_city, _mode) => {
      await delay();
      return db.alliances
        .filter((a) => a.pixelsPainted > 0)
        .sort((a, b) => b.pixelsPainted - a.pixelsPainted)
        .slice(0, 50)
        .map((a) => ({ id: a.id, name: a.name, pixelsPainted: a.pixelsPainted, allianceId: a.id, allianceName: a.name, picture: "" }));
    },

    getArchiveSnapshots: async () => {
      await delay();
      const { mockArchiveSnapshots } = await import("@/map/archive-mock");
      return { snapshots: mockArchiveSnapshots() };
    },

    getStatusSummary: async () => {
      await delay();
      return { ...mockStatusSummary(), knownIssues: db.knownIssues ?? [] };
    },

    addKnownIssue: async (title) => {
      await delay();
      requireAdmin();
      const text = title.trim();
      if (text.length < 3 || text.length > 200) throw new ApiError(400, "A known issue is 3 to 200 characters", { error: "A known issue is 3 to 200 characters", status: 400 });
      const list = db.knownIssues ?? [];
      const id = list.reduce((max, issue) => Math.max(max, issue.id), 0) + 1;
      db.knownIssues = [{ id, title: text, createdAt: new Date().toISOString() }, ...list];
      saveDB();
      return { knownIssues: db.knownIssues };
    },

    removeKnownIssue: async (id) => {
      await delay();
      requireAdmin();
      db.knownIssues = (db.knownIssues ?? []).filter((issue) => issue.id !== id);
      saveDB();
      return { knownIssues: db.knownIssues };
    },

    getMaintenance: async () => {
      await delay();
      return db.maintenance ?? { on: false, message: null, endsAt: null, updatedAt: null };
    },

    // Server services/maintenance.ts readMaintenanceInput: the same checks and texts.
    setMaintenance: async (req) => {
      await delay();
      const admin = requireAdmin();
      const bad = (error: string) => new ApiError(400, error, { error, status: 400 });
      if (typeof req.on !== "boolean") throw bad("on must be true or false");
      let message: string | null = null;
      let endsAt: string | null = null;
      if (req.on) {
        if (req.message !== undefined && req.message !== null) {
          if (typeof req.message !== "string") throw bad("message must be text");
          const text = req.message.replace(/\s+/gu, " ").trim();
          if ([...text].length > 160) throw bad("message must be at most 160 characters on one line");
          message = text === "" ? null : text;
        }
        if (req.endsAt !== undefined && req.endsAt !== null) {
          const at = typeof req.endsAt === "string" ? Date.parse(req.endsAt) : Number.NaN;
          if (Number.isNaN(at)) throw bad("endsAt must be an ISO-8601 time");
          if (at <= Date.now()) throw bad("endsAt must be in the future");
          if (at - Date.now() > 30 * 24 * 60 * 60 * 1000) throw bad("endsAt must be within 30 days");
          endsAt = new Date(at).toISOString();
        }
      }
      db.maintenance = { on: req.on, message, endsAt, updatedAt: new Date().toISOString() };
      addAudit(admin, "maintenance", "system", undefined, req.on ? (message ?? "on") : "off");
      saveDB();
      return db.maintenance;
    },

    getActivityHeatmap: async (window) => {
      await delay();
      return mockHeatmap(window);
    },

    getGriefHeatmap: async () => {
      await delay();
      requireStaff();
      // A few tiles with reports around the busiest painting spots.
      const paint = mockHeatmap("7d");
      const tiles = new Map<string, [number, number, number]>();
      for (const [cellX, cellY] of paint.cells.slice(0, 12)) {
        const key = `${Math.floor(cellX / 10)},${Math.floor(cellY / 10)}`;
        const cell = tiles.get(key) ?? [Math.floor(cellX / 10), Math.floor(cellY / 10), 0];
        cell[2] += 1 + (cell[0] % 3);
        tiles.set(key, cell);
      }
      const cells = [...tiles.values()].sort((a, b) => b[2] - a[2]);
      return { window: "grief", generatedAt: new Date().toISOString(), cellSize: 1000, max: cells[0]?.[2] ?? 0, total: cells.length * 2, cells };
    },

    getRegionPoints: async () => {
      await delay();
      // Deterministic jittered grid — enough structure to draw plausible cells.
      const points: [number, number][] = [];
      for (let lat = -60; lat <= 70; lat += 5) {
        for (let lng = -180; lng < 180; lng += 5) {
          const jLat = ((lat * 7919 + lng * 104729) % 200) / 100 - 1;
          const jLng = ((lat * 104729 + lng * 7919) % 200) / 100 - 1;
          points.push([lat + jLat * 1.8, lng + jLng * 1.8]);
        }
      }
      return { points };
    },

    /* ---------------- Notifications ---------------- */
    getNotificationCount: async () => {
      await delay();
      const user = currentUser();
      const unread = db.notifications.filter((n) => notificationVisibleTo(n, user.id) && !n.read).length;
      return { count: unread };
    },

    getNotificationPage: async () => {
      await delay();
      const user = currentUser();
      const list = db.notifications
        .filter((n) => notificationVisibleTo(n, user.id))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 10)
        .map((n) => ({ ...n }));
      return { notifications: list };
    },

    markNotificationsRead: async (notificationIds) => {
      await delay();
      const user = currentUser();
      if (!Array.isArray(notificationIds)) {
        throw new ApiError(400, "notificationIds must be an array", { error: "notificationIds must be an array", status: 400 });
      }
      for (const n of db.notifications) {
        if (notificationIds.includes(n.id) && (n.isSystem || n.userId === user.id)) n.read = true;
      }
      saveDB();
      return { success: true };
    },

    markAllNotificationsRead: async () => {
      await delay();
      const user = currentUser();
      for (const n of db.notifications) {
        if (n.isSystem || n.userId === user.id) n.read = true;
      }
      saveDB();
      return { success: true };
    },

    deleteAllNotifications: async () => {
      await delay();
      const user = currentUser();
      db.notifications = db.notifications.filter((n) => n.isSystem || n.userId !== user.id);
      for (const n of db.notifications) {
        if (n.eventId == null) n.hiddenFor = [...new Set([...(n.hiddenFor ?? []), user.id])];
      }
      saveDB();
      return { success: true };
    },

    deleteNotifications: async (notificationIds) => {
      await delay();
      const user = currentUser();
      if (!Array.isArray(notificationIds)) {
        throw new ApiError(400, "notificationIds must be an array", { error: "notificationIds must be an array", status: 400 });
      }
      // Personal rows go away; broadcasts hide per-user.
      db.notifications = db.notifications.filter(
        (n) => !(notificationIds.includes(n.id) && !n.isSystem && n.userId === user.id),
      );
      for (const n of db.notifications) {
        if (n.isSystem && notificationIds.includes(n.id)) {
          n.hiddenFor = [...new Set([...(n.hiddenFor ?? []), user.id])];
        }
      }
      saveDB();
      return { success: true };
    },

    /* ---------------- Reports ---------------- */
    reportUser: async (req: ReportUserRequest) => {
      await delay();
      const reporter = currentUser();
      // Server routes/report-user.ts refuseBanned (runs before the upload).
      if (reporter.banned) {
        throw new ApiError(403, "Banned accounts cannot report players", {
          error: "Banned accounts cannot report players",
          status: 403,
        });
      }
      createTicketFromReport(req, null, { playerLimits: true });
      return {};
    },

    adminBanUser: async (req: ReportUserRequest) => {
      await delay();
      const admin = requireAdmin();
      const ticket = createTicketFromReport(req, "ban");
      ticket.resolvedById = admin.id;
      ticket.resolvedAt = ticket.createdAt;
      const target = db.users.find((u) => u.id === req.reportedUserId);
      if (target) applyBan(target, req.reason);
      addAudit(admin, "user.ban", "user", req.reportedUserId, req.notes);
      saveDB();
      return {};
    },

    moderatorTimeoutUser: async (req: ReportUserRequest) => {
      await delay();
      // Server quirk: this /moderator path requires ADMIN (adminMiddleware).
      const admin = requireAdmin();
      const ticket = createTicketFromReport(req, "timeout");
      ticket.resolvedById = admin.id;
      ticket.resolvedAt = ticket.createdAt;
      const target = db.users.find((u) => u.id === req.reportedUserId);
      if (target) applyTimeout(target, req.reason);
      addAudit(admin, "user.timeout", "user", req.reportedUserId, req.notes);
      saveDB();
      return {};
    },

    /* ---------------- Moderator ---------------- */
    getModeratorTickets: async (page = 1, limit = 20) => {
      await delay();
      requireStaff();
      if (!Number.isInteger(page) || page < 1 || page > 10_000 || !Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new ApiError(400, "Bad Request", { error: "Bad Request", status: 400 });
      }
      // One row per reported player, newest report first (server routes/moderator.ts).
      const open = db.tickets
        .filter((t) => t.resolution === null)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const players: ModeratorTicket[] = [];
      for (const row of moderatorTicketRows(open)) {
        const same = players.find((entry) => entry.reports[0].userId === row.reports[0].userId);
        if (same) same.reports.push(...row.reports);
        else players.push(row);
      }
      const total = players.length;
      const start = (page - 1) * limit;
      return {
        tickets: players.slice(start, start + limit),
        pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
        status: 200 as const,
      };
    },

    getModeratorUsers: async (userIds) => {
      await delay();
      requireStaff();
      const users = (userIds ?? [])
        .filter((id) => Number.isInteger(id) && id > 0)
        .map((id) => db.users.find((u) => u.id === id))
        .filter((u): u is MockUser => !!u)
        .map((u) => ({ userId: u.id, id: u.id, name: u.nickname || u.username, banned: u.banned, picture: u.picture }));
      return { users };
    },

    getModeratorUserTickets: async (userId) => {
      await delay();
      requireStaff();
      if (!Number.isInteger(userId) || userId <= 0) throw new ApiError(400, "Bad Request", { error: "Bad Request", status: 400 });
      if (!db.users.some((u) => u.id === userId)) {
        throw new ApiError(404, "User not found", { error: "User not found", status: 404 });
      }
      const list = db.tickets
        .filter((t) => t.reportedUserId === userId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return {
        tickets: [
          {
            id: userId,
            author: ticketParty(list[0]?.reporterId ?? 0),
            reportedUser: ticketParty(userId),
            createdAt: list[0]?.createdAt ?? new Date().toISOString(),
            reports: list.map((t) => ({
              id: t.id,
              latitude: t.latitude,
              longitude: t.longitude,
              zoom: t.zoom,
              reason: t.reason,
              notes: t.notes,
              image: t.image,
              createdAt: t.createdAt,
            })),
          },
        ],
        status: 200 as const,
      };
    },

    getModeratorOpenTicketsCount: async () => {
      await delay();
      requireStaff();
      return { tickets: db.tickets.filter((t) => t.resolution === null).length };
    },

    getModeratorSevereOpenTicketsCount: async () => {
      await delay();
      requireStaff();
      return { tickets: db.tickets.filter((t) => t.resolution === null && t.severe).length };
    },

    assignNewModeratorTickets: async () => {
      await delay();
      requireStaff();
      return { newTicketsIds: [] as string[] };
    },

    setTicketStatus: async ({ ticketId, status, assignedReason, message, alsoClose }) => {
      await delay();
      const staff = requireStaff();
      // Checks and texts of server routes/moderator.ts /moderator/set-ticket-status.
      if (typeof ticketId !== "string" || ticketId.length === 0) {
        throw new ApiError(400, "Bad Request", { error: "Bad Request", status: 400 });
      }
      if (!["ignore", "timeout", "ban"].includes(status)) {
        throw new ApiError(400, "Invalid status", { error: "Invalid status", status: 400 });
      }
      const ticket = db.tickets.find((t) => t.id === ticketId);
      if (!ticket) throw new ApiError(404, "Ticket not found", { error: "Ticket not found", status: 404 });
      if (ticket.resolution !== null) {
        throw new ApiError(409, "Ticket already resolved", { error: "Ticket already resolved", status: 409 });
      }
      const target = db.users.find((u) => u.id === ticket.reportedUserId);
      if (status !== "ignore" && target && isAdminRole(target.role)) {
        throw new ApiError(403, "Administrators cannot be banned or timed out", {
          error: "Administrators cannot be banned or timed out",
          status: 403,
        });
      }
      if (status !== "ignore" && target && !mayActOn(staff, target)) {
        throw new ApiError(403, "Only admins can punish staff", { error: "Only admins can punish staff", status: 403 });
      }
      if (assignedReason !== undefined && assignedReason !== null && !isBanReason(assignedReason)) {
        throw new ApiError(400, "Invalid ban reason", { error: "Invalid ban reason", status: 400 });
      }
      // The server writes the assigned reason onto the ticket (ban only).
      if (status === "ban" && assignedReason) {
        ticket.reason = assignedReason;
        ticket.assignedReason = assignedReason;
      }
      ticket.resolution = status;
      ticket.resolvedById = staff.id;
      ticket.resolvedAt = new Date().toISOString();
      if (target && status === "timeout") applyTimeout(target, ticket.reason);
      if (target && status === "ban") applyBan(target, ticket.reason);
      for (const other of db.tickets) {
        if (!alsoClose?.includes(other.id) || other.resolution !== null) continue;
        other.resolution = status;
        other.resolvedById = staff.id;
        other.resolvedAt = ticket.resolvedAt;
        if (message) addTicketMessage(other, "staff", staff.id, message);
      }
      if (message) addTicketMessage(ticket, "staff", staff.id, message);
      if (message && ticket.reporterId !== staff.id) {
        notifyReporter(ticket, "Update on your report", message);
      } else if (status !== "ignore" && ticket.reporterId !== staff.id) {
        db.notifications.unshift({
          id: db.nextIds.notification++,
          userId: ticket.reporterId,
          read: false,
          createdAt: new Date().toISOString(),
          type: "report_feedback",
          icon: "report",
          title: "Update on your report",
          message:
            "<p>Thank you for reporting a violation of the rules. The moderators have reviewed your report and taken appropriate action.</p>",
          sendingUser: { id: 0, name: "Admin team" },
          isSystem: false,
        });
      }
      addAudit(staff, `ticket.${status}`, "ticket", ticketId, assignedReason);
      saveDB();
      return {};
    },

    countMyModeratorTickets: async () => {
      await delay();
      const staff = requireStaff();
      return db.tickets.filter((t) => t.resolution === null && t.claimedById === staff.id).length;
    },

    getTicketThread: async (ticketId) => {
      await delay();
      requireStaff();
      const ticket = ticketOr404(ticketId);
      return { messages: ticketMessages(ticket), claimedBy: conversationFields(ticket).claimedBy, imageUrl: ticket.image };
    },

    sendTicketMessage: async (ticketId, { body, note, to }) => {
      await delay();
      const staff = requireStaff();
      const ticket = ticketOr404(ticketId);
      const text = addTicketMessage(ticket, note ? "note" : to === "reported" ? "warning" : "staff", staff.id, body);
      if (!note && to !== "reported" && ticket.reporterId !== staff.id) notifyReporter(ticket, "Staff replied to your report", text);
      saveDB();
      return { messages: ticketMessages(ticket) };
    },

    claimTicket: async (ticketId, claimed) => {
      await delay();
      const staff = requireStaff();
      const ticket = ticketOr404(ticketId);
      for (const tk of [ticket, ...relatedTickets(ticket).player]) {
        if (claimed) tk.claimedById ??= staff.id;
        else delete tk.claimedById;
      }
      saveDB();
      return { claimedBy: conversationFields(ticket).claimedBy };
    },

    reopenTicket: async (ticketId) => {
      await delay();
      const staff = requireStaff();
      const ticket = ticketOr404(ticketId);
      if (ticket.resolution === null) throw new ApiError(409, "Ticket is already open", { error: "Ticket is already open", status: 409 });
      ticket.resolution = null;
      ticket.resolvedById = null;
      if (ticket.reporterId !== staff.id) notifyReporter(ticket, "Your report was reopened", "Staff are looking at your report again. You can add a message under My reports.");
      saveDB();
      return { success: true };
    },

    getTicketTranscript: async (ticketId) => {
      await delay();
      requireStaff();
      const ticket = ticketOr404(ticketId);
      const lines = ticketMessages(ticket).map((m) => `[${m.createdAt}] ${m.author.name} (${m.kind}): ${m.body}`);
      return { name: `ticket-${ticketId.slice(0, 8)}.txt`, text: [`Ticket ${ticketId}`, ticket.notes, "", ...lines, ""].join("\n") };
    },

    getUserReports: async (userId) => {
      await delay();
      requireStaff();
      const side = (key: "reportedUserId" | "reporterId", other: "reportedUserId" | "reporterId") => {
        const rows = db.tickets.filter((tk) => tk[key] === userId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        return {
          total: rows.length,
          reports: rows.slice(0, 10).map((tk) => {
            const user = db.users.find((u) => u.id === tk[other]);
            return { id: tk.id, reason: tk.reason, resolution: tk.resolution, createdAt: tk.createdAt, other: { userId: tk[other], name: user ? displayName(user) : `#${tk[other]}` } };
          }),
        };
      };
      return { about: side("reportedUserId", "reporterId"), filed: { ...side("reporterId", "reportedUserId"), record: reporterRecord(userId) } };
    },

    getDiscordTicketCount: async () => {
      await delay();
      requireStaff();
      return { enabled: true, open: discordTickets().filter((tk) => tk.ticket.status === "open").length };
    },

    getRelatedReports: async (ticketId) => {
      await delay();
      requireStaff();
      const { player, place } = relatedTickets(ticketOr404(ticketId));
      return { player: player.map(relatedRow), place: place.map(relatedRow) };
    },

    searchTickets: async (q) => {
      await delay();
      requireStaff();
      const needle = q.trim().toLowerCase();
      if (needle.length < 2 && !/^\d$/.test(needle)) throw new ApiError(400, "Write at least 2 characters", { error: "Write at least 2 characters", status: 400 });
      const has = (value: unknown) => String(value).toLowerCase().includes(needle);
      const site = db.tickets
        .map((tk) => ({ tk, row: relatedRow(tk), snippet: [tk.notes, ...(tk.messages ?? []).map((m) => m.body)].find(has) ?? null }))
        .filter(({ row, snippet }) => snippet || [row.id, row.author.name, row.author.userId, row.reportedUser.name, row.reportedUser.userId].some(has))
        .map(({ tk, row, snippet }) => ({ ...row, resolution: tk.resolution, snippet }));
      const discord = discordTickets()
        .map(({ ticket, answers, messages }) => ({ ticket, snippet: [...answers.map((a) => a.value), ...messages.map((m) => m.body)].find(has) ?? null }))
        .filter(({ ticket, snippet }) => snippet || [ticket.id, ticket.openerName, ticket.openerId].some(has))
        .map(({ ticket, snippet }) => ({ id: ticket.id, category: ticket.category, openerName: ticket.openerName, status: ticket.status, createdAt: ticket.createdAt, snippet }));
      return { site: site.slice(0, 50), discord: discord.slice(0, 50), more: site.length > 50 || discord.length > 50 };
    },

    getDiscordTickets: async (status, page = 1, only) => {
      await delay();
      requireStaff();
      const rows = discordTickets().filter((tk) => (only ? tk.ticket.id === only : tk.ticket.status === status));
      return {
        tickets: rows.map((tk) => {
          const written = tk.messages.filter((m) => m.kind !== "bot" && m.kind !== "note" && m.kind !== "webnote");
          return { ...tk.ticket, messageCount: written.length, waiting: tk.ticket.status === "open" && written.at(-1)?.kind === "opener" };
        }),
        page,
        pageSize: 20,
        total: rows.length,
      };
    },

    getDiscordTicket: async (id) => {
      await delay();
      requireStaff();
      return structuredClone(discordTicketOr404(id));
    },

    replyToDiscordTicket: async (id, { body, note, pictures = [] }) => {
      await delay();
      const staff = requireStaff();
      const ticket = discordTicketOr404(id);
      ticket.messages.push({ id: ticket.messages.length + 1, kind: note ? "webnote" : "web", author: displayName(staff), body: body.trim(), ...plain, files: pictures.map((picture, i) => ({ key: `w-${Date.now()}-${i}`, name: picture.name, type: picture.type, size: picture.size, state: "ok" as const })), state: "sent", createdAt: new Date().toISOString() });
      saveDB();
      return structuredClone(ticket);
    },

    discordFileUrl: (key) => {
      const label = key.startsWith("e-") ? "" : "<text x='12' y='30' font-size='14' fill='white'>grey map</text>";
      return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='${key.startsWith("e-") ? 64 : 360}' height='${key.startsWith("e-") ? 64 : 200}'><rect width='100%' height='100%' rx='8' fill='${key.startsWith("e-") ? "#f5b301" : "#64748b"}'/>${label}</svg>`)}`;
    },

    getDiscordTranscript: async (id) => {
      await delay();
      requireStaff();
      const { messages } = discordTicketOr404(id);
      return { name: `discord-ticket-${String(id).padStart(4, "0")}.txt`, text: `${messages.map((m) => `[${m.createdAt}] ${m.author}: ${m.body}`).join("\n")}\n` };
    },

    answerReport: async (ticketId, body) => {
      await delay();
      const me = currentUser();
      const ticket = db.tickets.find((t) => t.id === ticketId && t.reporterId === me.id);
      if (!ticket) throw new ApiError(404, "Report not found", { error: "Report not found", status: 404 });
      if (ticket.resolution !== null) throw new ApiError(409, "This report is closed", { error: "This report is closed", status: 409 });
      addTicketMessage(ticket, "player", me.id, body);
      saveDB();
      return { messages: playerMessages(ticket.messages) };
    },

    getPixelArea: async (_season, tileX, tileY, x0, y0, x1, y1) => {
      await delay();
      // Server: authMiddleware (401) + the staff gate (403) come first.
      requireStaff();
      if (x1 < x0 || y1 < y0 || x0 < 0 || y0 < 0 || x1 > 999 || y1 > 999) {
        throw new ApiError(400, "Bad Request", { error: "Bad Request", status: 400 });
      }
      const tile = db.pixelsByTile[`${tileX},${tileY}`] ?? {};
      const out = new Uint32Array((x1 - x0 + 1) * (y1 - y0 + 1));
      let i = 0;
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          out[i++] = tile[`${x},${y}`]?.userId ?? 0;
        }
      }
      return out;
    },

    /* ---------------- Admin ---------------- */
    getAdminUser: async (id) => {
      await delay();
      requireAdmin();
      const user = db.users.find((u) => u.id === id);
      if (!user) throw new ApiError(404, "User not found", { error: "User not found", status: 404 });
      return toAdminUserDetail(user);
    },

    searchAdminUsers: async (q) => {
      await delay();
      requireAdmin();
      const text = q.trim().toLowerCase();
      if (text.length < 2 || text.length > 32) {
        throw new ApiError(400, "Search with 2 to 32 characters", { error: "Search with 2 to 32 characters", status: 400 });
      }
      const names = (u: MockUser) => [u.username.toLowerCase(), (u.nickname ?? "").toLowerCase()];
      const rank = (u: MockUser) =>
        names(u).includes(text) ? 0 : names(u).some((n) => n.startsWith(text)) ? 1 : names(u).some((n) => n.includes(text)) ? 2 : 3;
      return {
        results: db.users
          .filter((u) => rank(u) < 3)
          .sort((a, b) => rank(a) - rank(b) || b.pixelsPainted - a.pixelsPainted || a.id - b.id)
          .slice(0, 20)
          .map((u) => ({
            id: u.id,
            name: u.nickname || u.username,
            login_name: u.username,
            role: u.role,
            banned: u.banned,
            timeout_until: u.timeoutUntil,
            pixels_painted: u.pixelsPainted,
          })),
      };
    },

    getSameIpAccounts: async (userId) => {
      await delay();
      requireAdmin();
      const user = db.users.find((u) => u.id === userId);
      if (!user) throw new ApiError(404, "User not found", { error: "User not found", status: 404 });
      const others = mockSameIp(user);
      return {
        total: others.length,
        accounts: others.slice(0, 100).map((other, index) => ({
          id: other.id,
          name: other.nickname || other.username,
          login_name: other.username,
          role: other.role,
          banned: other.banned,
          ban_reason: other.banned ? other.suspensionReason : null,
          timeout_until: other.timeoutUntil,
          pixels_painted: other.pixelsPainted,
          match: index === 0 ? "both" : "last",
        })),
      };
    },

    getAdminUserNotes: async (userId) => {
      await delay();
      requireAdmin();
      if (!db.users.some((u) => u.id === userId)) {
        throw new ApiError(404, "User not found", { error: "User not found", status: 404 });
      }
      const notes = db.notes
        .filter((n) => n.reportedUserId === userId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((n) => {
          const author = db.users.find((u) => u.id === n.authorId);
          return {
            id: n.id,
            author: { role: author?.role ?? ("admin" as const), id: n.authorId, name: author ? author.nickname || author.username : "Unknown" },
            note: n.note,
            createdAt: n.createdAt,
          };
        });
      return { notes };
    },

    addAdminUserNote: async (userId, note) => {
      await delay();
      const admin = requireAdmin();
      if (!db.users.some((u) => u.id === userId)) {
        throw new ApiError(404, "User not found", { error: "User not found", status: 404 });
      }
      db.notes.unshift({ id: db.nextIds.note++, authorId: admin.id, reportedUserId: userId, note, createdAt: new Date().toISOString() });
      saveDB();
      return {};
    },

    getAdminUserTickets: async (id) => {
      await delay();
      requireAdmin();
      const closed = db.tickets.filter((t) => t.resolution !== null);
      const mine = closed.filter((t) => t.reportedUserId === id);
      const count = (list: MockTicket[], res: TicketResolution) => list.filter((t) => t.resolution === res).length;
      return {
        closedTotal: closed.length,
        ignored: count(closed, "ignore"),
        timeouts: count(closed, "timeout"),
        bans: count(closed, "ban"),
        rclosedTotal: mine.length,
        rignored: count(mine, "ignore"),
        rtimeouts: count(mine, "timeout"),
        rbans: count(mine, "ban"),
      };
    },

    getAdminUserPurchases: async (userId) => {
      await delay();
      requireAdmin();
      if (!db.users.some((u) => u.id === userId)) {
        throw new ApiError(404, "User not found", { error: "User not found", status: 404 });
      }
      return { purchases: db.purchases.filter((p) => p.userId === userId) };
    },

    setAdminUserDroplets: async (userId, droplets) => {
      await delay();
      const admin = requireAdmin();
      const user = db.users.find((u) => u.id === userId);
      if (!user) throw new ApiError(404, "User not found", { error: "User not found", status: 404 });
      refuseOwnerTarget(admin, user);
      user.droplets += droplets; // delta semantics (may be negative)
      addAudit(admin, "user.set-droplets", "user", userId, `${droplets >= 0 ? "+" : ""}${droplets}`);
      saveDB();
      return { success: true };
    },

    setAdminUserVpnAllowed: async (userId, allowed) => {
      await delay();
      const admin = requireAdmin();
      const user = db.users.find((u) => u.id === userId);
      if (!user) throw new ApiError(404, "User not found", { error: "User not found", status: 404 });
      refuseOwnerTarget(admin, user);
      user.vpnAllowed = allowed;
      addAudit(admin, allowed ? "user.vpn-allow" : "user.vpn-disallow", "user", userId);
      saveDB();
      return { success: true };
    },

    setAdminUserRole: async (userId, role) => {
      await delay();
      const admin = requireAdmin();
      // Server routes/admin.ts set-role: nobody grants the owner role.
      if ((role as string) === "owner") {
        const error = "The owner role is set on the server, not on the site";
        throw new ApiError(403, error, { error, status: 403 });
      }
      if (userId === admin.id)
        throw new ApiError(400, "You cannot change your own role", { error: "You cannot change your own role", status: 400 });
      const user = db.users.find((u) => u.id === userId);
      if (!user) throw new ApiError(404, "User not found", { error: "User not found", status: 404 });
      refuseOwnerTarget(admin, user);
      user.role = role;
      addAudit(admin, "user.set-role", "user", userId, role);
      saveDB();
      return { success: true };
    },

    setAdminUserName: async (userId, name) => {
      await delay();
      const admin = requireAdmin();
      const trimmed = name.trim();
      if (!NAME_PATTERN.test(trimmed)) throw new ApiError(400, DISPLAY_NAME_RULE, { error: DISPLAY_NAME_RULE, status: 400 });
      const user = db.users.find((u) => u.id === userId);
      if (!user) throw new ApiError(404, "User not found", { error: "User not found", status: 404 });
      refuseOwnerTarget(admin, user);
      user.nickname = trimmed;
      addAudit(admin, "user.set-name", "user", userId, trimmed);
      saveDB();
      return { success: true, name: trimmed };
    },

    // Server routes/admin.ts set-login-name: the sign-up name rules, a unique name.
    setAdminUserLoginName: async (userId, name) => {
      await delay();
      const admin = requireAdmin();
      const fail = (status: number, error: string): never => {
        throw new ApiError(status, error, { error, status });
      };
      if (typeof name !== "string" || !NAME_PATTERN.test(name))
        fail(400, "Username must be between 3 and 16 characters and cannot contain special characters.");
      const user = db.users.find((u) => u.id === userId);
      if (!user) return fail(404, "User not found");
      refuseOwnerTarget(admin, user);
      if (user.role === "deleted") fail(400, "This account is closed");
      if (user.username === name) fail(400, "That is already the login name");
      if (db.users.some((u) => u.id !== userId && u.username.toLowerCase() === name.toLowerCase()))
        fail(409, "Username already exists");
      const before = user.username;
      user.username = name;
      db.notifications.push({
        id: db.nextIds.notification++,
        userId,
        read: false,
        createdAt: new Date().toISOString(),
        type: "report_feedback",
        icon: "info",
        title: "Your login name changed",
        message: `<p>Staff changed your login name from <strong>${escapeHtml(before)}</strong> to <strong>${escapeHtml(name)}</strong>. Sign in with <strong>${escapeHtml(name)}</strong> from now on. Your password did not change.</p>`,
        sendingUser: { id: admin.id, name: displayName(admin) },
        isSystem: false,
      });
      addAudit(admin, "user.set-login-name", "user", userId, `${before} > ${name}`);
      saveDB();
      return { success: true, loginName: name };
    },

    renameAlliance: async (allianceId, name) => {
      await delay();
      const admin = requireAdmin();
      const trimmed = name.trim();
      const alliance = db.alliances.find((a) => a.id === allianceId);
      if (!alliance) throw new ApiError(404, "Alliance not found", { error: "Alliance not found", status: 404 });
      if (db.alliances.some((a) => a.id !== allianceId && a.name === trimmed))
        throw new ApiError(409, "An alliance with that name already exists", { error: "An alliance with that name already exists", status: 409 });
      alliance.name = trimmed;
      addAudit(admin, "alliance.rename", "alliance", allianceId, trimmed);
      saveDB();
      return { success: true, name: trimmed };
    },

    banAllianceMembers: async (allianceId, reason) => {
      await delay();
      const admin = requireAdmin();
      // Server routes/admin.ts /admin/alliances/ban-all (the client omits an
      // empty reason; the server then uses "griefing").
      const banReason = reason || "griefing";
      if (!Number.isInteger(allianceId) || allianceId <= 0) {
        throw new ApiError(400, "Bad Request", { error: "Bad Request", status: 400 });
      }
      if (!isBanReason(banReason)) {
        throw new ApiError(400, "Invalid ban reason", { error: "Invalid ban reason", status: 400 });
      }
      const members = db.users.filter((u) => u.allianceId === allianceId && !u.banned);
      const targets = members.filter((u) => u.role === "user");
      for (const member of targets) applyBan(member, banReason);
      const failed: number[] = [];
      addAudit(admin, "alliance.ban-all", "alliance", allianceId, `${targets.length} banned`);
      saveDB();
      return { success: failed.length === 0, banned: targets.length, skipped: members.length - targets.length, failed };
    },

    setAllianceOwner: async (allianceId, userId) => {
      await delay();
      const admin = requireAdmin();
      const member = db.users.find((u) => u.id === userId);
      if (!member || member.allianceId !== allianceId)
        throw new ApiError(400, "That user is not a member of this alliance", { error: "That user is not a member of this alliance", status: 400 });
      for (const u of db.users) if (u.allianceId === allianceId) u.allianceRole = "member";
      member.allianceRole = "admin";
      addAudit(admin, "alliance.set-owner", "alliance", allianceId, `owner #${userId}`);
      saveDB();
      return { success: true };
    },

    deleteAllianceImage: async (allianceId, kind) => {
      await delay();
      const admin = requireAdmin();
      if (kind !== "avatar" && kind !== "banner") throw new ApiError(400, "Bad Request", { error: "Bad Request", status: 400 });
      const alliance = db.alliances.find((a) => a.id === allianceId);
      if (!alliance) throw new ApiError(404, "Alliance not found", { error: "Alliance not found", status: 404 });
      alliance[kind] = null;
      addAudit(admin, "alliance.image-delete", "alliance", allianceId, kind);
      saveDB();
      return { success: true };
    },

    getAdminTickets: async () => {
      await delay();
      requireAdmin();
      return toAdminTickets(db.tickets.filter((t) => t.resolution === null));
    },

    getAdminClosedTickets: async (range) => {
      await delay();
      requireAdmin();
      const closed = db.tickets.filter((t) => t.resolution !== null);
      if (range?.start && range.end) return moderatorStats(closed, range);
      return toAdminTickets(closed);
    },

    getAdminClosedReports: async (range) => {
      await delay();
      requireAdmin();
      const closed = db.tickets.filter((t) => t.resolution !== null);
      if (range?.start && range.end) return moderatorStats(closed, range);
      return toAdminTickets(closed);
    },

    getAdminOpenTicketsCount: async () => {
      await delay();
      requireAdmin();
      return { tickets: db.tickets.filter((t) => t.resolution === null).length };
    },

    getAdminSevereOpenTicketsCount: async () => {
      await delay();
      requireAdmin();
      return { tickets: db.tickets.filter((t) => t.resolution === null && t.severe).length };
    },

    assignNewAdminTickets: async () => {
      await delay();
      requireAdmin();
      return { newTicketsIds: [] as string[] };
    },

    countAllTickets: async () => {
      await delay();
      requireAdmin();
      const { counts, total } = openCountsByReason();
      return { ...counts, total_open_tickets: total };
    },

    previewAreaRollback: async (_season, x0, y0, x1, y1, from, to, userId) => {
      await delay();
      const admin = requireAdmin();
      const { hits, kept } = rollbackSelection(admin, x0, y0, x1, y1, from, to, userId);
      // Worst case: more than the cap, many painters, many kept owner pixels.
      if (DATASET === "worst") return { painted: 1_284_921, painters: 1_284, kept: 48_210, max: MAX_ROLLBACK_PIXELS };
      return { painted: hits.length, painters: new Set(hits.map((hit) => hit.pixel.userId)).size, kept, max: MAX_ROLLBACK_PIXELS };
    },

    rollbackArea: async (_season, x0, y0, x1, y1, from, to, userId) => {
      await delay();
      const admin = requireAdmin();
      const { hits, kept } = rollbackSelection(admin, x0, y0, x1, y1, from, to, userId);
      if (hits.length > MAX_ROLLBACK_PIXELS) {
        const error = `Too many pixels (${hits.length}; max ${MAX_ROLLBACK_PIXELS}). Use a smaller area or a shorter window.`;
        throw new ApiError(400, error, { error, status: 400 });
      }
      for (const hit of hits) {
        const tile = db.pixelsByTile[hit.tileKey];
        delete tile[hit.pixelKey];
        if (Object.keys(tile).length === 0) delete db.pixelsByTile[hit.tileKey];
      }
      const batchId = hits.length > 0 ? pushBinBatch(admin.id, "area-wipe", hits) : null;
      if (hits.length > 0) {
        addAudit(admin, "pixel.area-rollback", "system", undefined, `${hits.length} removed, ${from} to ${to}`);
        saveDB();
        bumpPixelsVersion();
      }
      return { removed: hits.length, batchId, kept };
    },

    fileRestoreRequest: async (req) => {
      await delay();
      const user = currentUser();
      if (user.banned) restoreRefusal(403, "Banned accounts cannot file restore requests");
      const area = (req.x1 - req.x0 + 1) * (req.y1 - req.y0 + 1);
      if (area > MAX_RESTORE_REQUEST_AREA) {
        restoreRefusal(400, `The area is too large for a restore request (${MAX_RESTORE_REQUEST_AREA.toLocaleString()} pixels at most)`);
      }
      const list = db.restoreRequests ?? [];
      if (list.filter((r) => r.userId === user.id && r.status === "open").length >= 3) {
        restoreRefusal(400, "You have 3 restore requests waiting already. Staff will get to them");
      }
      const id = list.reduce((max, r) => Math.max(max, r.id), 0) + 1;
      db.restoreRequests = [
        ...list,
        { id, userId: user.id, userName: displayName(user), ...req, notes: req.notes.trim().slice(0, 500), status: "open", resolvedBy: null, resolvedByName: null, resolvedAt: null, restored: null, createdAt: new Date().toISOString() },
      ];
      saveDB();
      return { success: true, id };
    },

    getRestoreRequestCount: async () => {
      await delay();
      requireStaff();
      return { count: (db.restoreRequests ?? []).filter((r) => r.status === "open").length };
    },

    getRestoreRequests: async (status) => {
      await delay();
      requireStaff();
      const rows = (db.restoreRequests ?? []).filter((r) => r.status === status);
      return { requests: status === "open" ? rows : [...rows].reverse() };
    },

    // The mock keeps no snapshot pictures.
    restoreRequestImageUrl: () => "",

    previewRestoreRequest: async (id) => {
      await delay();
      requireStaff();
      const { x0, y0, x1, y1 } = openRestoreRequest(id);
      const total = (x1 - x0 + 1) * (y1 - y0 + 1);
      const toRestore = Math.ceil(total * 0.3);
      return { total, wrong: toRestore, missing: 0, toRestore, kept: 0, cap: MAX_ROLLBACK_PIXELS, overCap: false };
    },

    runRestoreRequest: async (id) => {
      await delay();
      const staff = requireStaff();
      const request = openRestoreRequest(id);
      const restored = Math.ceil((request.x1 - request.x0 + 1) * (request.y1 - request.y0 + 1) * 0.3);
      closeRestoreRequest(request, staff, { status: "restored", restored });
      return { restored, replaced: restored, kept: 0, batchId: null };
    },

    dismissRestoreRequest: async (id) => {
      await delay();
      const staff = requireStaff();
      closeRestoreRequest(openRestoreRequest(id), staff, { status: "dismissed" });
      return { success: true };
    },

    previewTemplateRestore: async (templateId) => {
      await delay();
      const staff = requireStaff();
      // Worst case: more than the cap, and many kept staff pixels.
      if (DATASET === "worst") {
        return { total: 4_000_000, wrong: 1_180_402, missing: 104_519, toRestore: 1_284_921, kept: 48_210, cap: MAX_ROLLBACK_PIXELS, overCap: true };
      }
      return (await templateRestorePlan(staff, templateId)).preview;
    },

    restoreFromTemplate: async (templateId, confirmCount) => {
      await delay();
      const staff = requireStaff();
      const { template, preview, writes } = await templateRestorePlan(staff, templateId);
      if (preview.overCap) {
        const error = `Too many pixels (${preview.toRestore}; max ${preview.cap}). Use a smaller template.`;
        throw new ApiError(400, error, { error, status: 400, ...preview });
      }
      if (confirmCount !== undefined && Math.abs(preview.toRestore - confirmCount) > confirmCount * 0.1) {
        const error = "The canvas changed since the preview";
        throw new ApiError(409, error, { error, status: 409, ...preview });
      }
      if (writes.length === 0) return { restored: 0, replaced: 0, kept: preview.kept, batchId: null };
      const binned: MockBinnedPixel[] = [];
      for (const { tileKey, pixelKey } of writes) {
        const pixel = db.pixelsByTile[tileKey]?.[pixelKey];
        if (pixel) binned.push({ tileKey, pixelKey, pixel });
      }
      // The written pixels carry the batch's time: the undo finds them by it (restorePixelBatch).
      const batchId = binned.length > 0 ? pushBinBatch(staff.id, "template-restore", binned) : null;
      const paintedAt = pixelBin().find((batch) => batch.batchId === batchId)?.deletedAt ?? new Date().toISOString();
      for (const { tileKey, pixelKey, colorId } of writes) {
        (db.pixelsByTile[tileKey] ??= {})[pixelKey] = { colorId, userId: staff.id, paintedAt };
      }
      addAudit(staff, "pixel.template-restore", "system", undefined, `${template.name}: ${writes.length} repainted, ${binned.length} replaced`);
      saveDB();
      bumpPixelsVersion();
      return { restored: writes.length, replaced: binned.length, kept: preview.kept, batchId };
    },

    getAdminActivity: async () => {
      await delay();
      requireAdmin();
      return mockActivity();
    },

    countAllReports: async () => {
      await delay();
      requireAdmin();
      const { counts, total } = openCountsByReason();
      return { ...counts, total_open_reports: total };
    },

    getAdminAlliance: async (id) => {
      await delay();
      requireAdmin();
      const alliance = db.alliances.find((a) => a.id === id);
      if (!alliance) throw new ApiError(404, "Alliance not found", { error: "Alliance not found", status: 404 });
      return { id: alliance.id, name: alliance.name, pixelsPainted: alliance.pixelsPainted, membersCount: 0 } satisfies AdminAllianceSummary;
    },

    getAdminAllianceFull: async (id) => {
      await delay();
      requireAdmin();
      const alliance = db.alliances.find((a) => a.id === id);
      if (!alliance) throw new ApiError(404, "Alliance not found", { error: "Alliance not found", status: 404 });
      // Server routes/admin.ts /admin/alliances/:id/full (audit B-64): a safe
      // projection of each member row and the raw alliance ban rows.
      const members = db.users
        .filter((u) => u.allianceId === id)
        .map((u): AdminAllianceMember => ({
          id: u.id,
          name: u.username,
          nickname: u.nickname,
          role: u.role,
          allianceRole: u.allianceRole,
          allianceJoinedAt: u.allianceJoinedAt ?? null,
          pixelsPainted: u.pixelsPainted,
          banned: u.banned,
          createdAt: u.createdAt,
        }));
      const owner = members.find((m) => m.allianceRole === "admin") ?? members[0];
      return {
        id: alliance.id,
        name: alliance.name,
        description: alliance.description,
        hqLatitude: alliance.hqLatitude,
        hqLongitude: alliance.hqLongitude,
        pixelsPainted: alliance.pixelsPainted,
        avatarHash: alliance.avatar?.hash ?? null,
        bannerHash: alliance.banner?.hash ?? null,
        members,
        // The mock keeps ban ids only; the row id is the list position.
        bannedUsers: alliance.bannedUserIds.map((userId, index) => ({
          id: index + 1,
          userId,
          allianceId: alliance.id,
          createdAt: alliance.bannedAt?.[userId] ?? alliance.updatedAt,
        })),
        createdAt: alliance.createdAt,
        updatedAt: alliance.updatedAt,
        membersCount: members.length,
        ...(owner ? { ownerId: owner.id, ownerName: owner.nickname || owner.name } : {}),
      } satisfies AdminAllianceFull;
    },

    searchAdminAlliances: async (q) => {
      await delay();
      requireAdmin();
      // Server routes/admin.ts /admin/alliances/search: an id match when q
      // starts with a non-zero number, else a case-insensitive name match;
      // newest first, 20 rows, and only { id, name, pixelsPainted }.
      const queryId = Number.parseInt(q) || 0;
      const results = db.alliances
        .filter((a) => (queryId !== 0 ? a.id === queryId : a.name.toLowerCase().includes(q.toLowerCase())))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 20)
        .map((a) => ({ id: a.id, name: a.name, pixelsPainted: a.pixelsPainted }));
      return { results };
    },

    removeBan: async (userId) => {
      await delay();
      const admin = requireAdmin();
      const user = db.users.find((u) => u.id === userId);
      if (user) {
        user.banned = false;
        user.suspensionReason = null;
      }
      addAudit(admin, "user.unban", "user", userId);
      saveDB();
      return {};
    },

    removeTimeout: async (userId) => {
      await delay();
      const admin = requireAdmin();
      const user = db.users.find((u) => u.id === userId);
      if (user) {
        user.timeoutUntil = new Date().toISOString();
        user.suspensionReason = null;
      }
      addAudit(admin, "user.remove-timeout", "user", userId);
      saveDB();
      return {};
    },

    /* ---------------- Appeals (backend patch routes/appeal.ts) ---------------- */
    getMyAppealEligibility: async () => {
      await delay();
      return appealEligibility(currentUser());
    },

    submitAppeal: async (message) => {
      await delay();
      const user = currentUser();
      if (!message || message.trim().length < 10) {
        throw new ApiError(400, "Appeal message must be at least 10 characters", { error: "Appeal message must be at least 10 characters", status: 400 });
      }
      const eligibility = appealEligibility(user);
      if (!eligibility.canAppeal) {
        throw new ApiError(403, eligibility.reason ?? "You cannot appeal right now.", {
          error: eligibility.reason ?? "You cannot appeal right now.",
          status: 403,
        });
      }
      const appeal: Appeal = {
        id: `apl-${String(db.nextIds.appeal++).padStart(4, "0")}`,
        userId: user.id,
        userName: user.nickname || user.username,
        suspension: user.banned ? "ban" : "timeout",
        suspensionReason: user.suspensionReason,
        message: message.trim(),
        status: "pending",
        createdAt: new Date().toISOString(),
      };
      db.appeals.unshift(appeal);
      saveDB();
      return appeal;
    },

    getMyAppeals: async () => {
      await delay();
      const user = currentUser();
      return db.appeals.filter((a) => a.userId === user.id).map((a) => ({ ...a }));
    },

    getAppeals: async (status) => {
      await delay();
      requireStaff();
      // Server routes/appeal.ts GET /appeal: the pending queue oldest first,
      // other lists newest first, 100 rows, each with the causing ticket.
      return db.appeals
        .filter((a) => status === "all" || a.status === status)
        .sort((a, b) => (status === "pending" ? a.createdAt.localeCompare(b.createdAt) : b.createdAt.localeCompare(a.createdAt)))
        .slice(0, 100)
        .map((a) => ({ ...a, ticket: appealTicket(a.userId) }));
    },

    getPendingAppealCount: async () => {
      await delay();
      requireStaff();
      return { count: db.appeals.filter((a) => a.status === "pending").length };
    },

    claimAppeals: async (count) => {
      await delay();
      requireStaff();
      const claimed = db.appeals.filter((a) => a.status === "pending").slice(0, Math.max(0, count));
      return { claimed: claimed.map((a) => ({ ...a, ticket: appealTicket(a.userId) })) };
    },

    resolveAppeal: async (id, decision, reviewNote) => {
      await delay();
      const staff = requireStaff();
      const appeal = db.appeals.find((a) => a.id === id);
      if (!appeal) throw new ApiError(404, "Not Found", { error: "Not Found", status: 404 });
      if (appeal.status !== "pending") {
        throw new ApiError(409, "Appeal already resolved", { error: "Appeal already resolved", status: 409 });
      }
      appeal.status = decision;
      appeal.reviewedById = staff.id;
      appeal.reviewedByName = staff.nickname || staff.username;
      appeal.reviewedAt = new Date().toISOString();
      appeal.reviewNote = reviewNote;
      const target = db.users.find((u) => u.id === appeal.userId);
      if (decision === "approved" && target) {
        // Approval reverses the relevant suspension.
        target.banned = false;
        target.timeoutUntil = null;
        target.suspensionReason = null;
      }
      addAudit(staff, `appeal.${decision}`, "appeal", id, reviewNote);
      saveDB();
      return { ...appeal };
    },

    /* ---------------- Audit logs (FRONTEND EXTENSION) ---------------- */
    getAuditLogs: async (filters = {}) => {
      await delay();
      requireAdmin();
      let entries = [...db.auditLogs];
      if (filters.actorId != null) entries = entries.filter((e) => e.actorId === filters.actorId);
      if (filters.targetType) entries = entries.filter((e) => e.targetType === filters.targetType);
      if (filters.action) entries = entries.filter((e) => e.action.includes(filters.action!));
      if (filters.start) entries = entries.filter((e) => e.createdAt >= filters.start!);
      if (filters.end) entries = entries.filter((e) => e.createdAt <= filters.end!);
      entries.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const pageSize = 50;
      const page = Math.max(0, filters.page ?? 0);
      return { entries: entries.slice(page * pageSize, (page + 1) * pageSize), total: entries.length };
    },

    /* ---------------- Ban waves (FRONTEND EXTENSION) ---------------- */
    getBanWaves: async () => {
      await delay();
      requireAdmin();
      return { waves: [...db.banWaves].sort((a, b) => b.createdAt.localeCompare(a.createdAt)) };
    },

    createBanWave: async (userIds, reason) => {
      await delay();
      const admin = requireAdmin();
      const wave: BanWave = {
        id: db.nextIds.banWave++,
        userIds: [...userIds],
        reason,
        status: "queued",
        createdById: admin.id,
        createdByName: admin.nickname || admin.username,
        createdAt: new Date().toISOString(),
      };
      db.banWaves.unshift(wave);
      addAudit(admin, "ban-wave.create", "ban-wave", wave.id, `${userIds.length} users queued`);
      saveDB();
      return { ...wave };
    },

    executeBanWave: async (id) => {
      await delay();
      const admin = requireAdmin();
      const wave = db.banWaves.find((w) => w.id === id);
      if (!wave) throw new ApiError(404, "Not Found", { error: "Not Found", status: 404 });
      if (wave.status !== "queued") {
        throw new ApiError(409, "Ban wave already executed", { error: "Ban wave already executed", status: 409 });
      }
      // Safe rule: only the explicitly queued ids are banned; 0-user waves are
      // executedCount 0 and must be labelled as such by the UI.
      let executed = 0;
      for (const userId of wave.userIds) {
        const user = db.users.find((u) => u.id === userId);
        if (user && !user.banned) {
          user.banned = true;
          user.suspensionReason = wave.reason;
          executed++;
        }
      }
      wave.status = "executed";
      wave.executedAt = new Date().toISOString();
      wave.executedCount = executed;
      addAudit(admin, "ban-wave.execute", "ban-wave", id, `${executed}/${wave.userIds.length} banned`);
      saveDB();
      return { ...wave };
    },

    /* ---------------- Discord ---------------- */
    getDiscordConfigured: async () => {
      await delay();
      // The server answers 503 when OAuth is not set up (routes/discord.ts).
      if (discordMode !== "oauth") {
        throw new ApiError(503, "Discord OAuth is not configured", { error: "Discord OAuth is not configured", status: 503 });
      }
      return { configured: true };
    },

    getDiscordBotLink: async () => {
      await delay();
      currentUser();
      return { enabled: discordMode === "code" };
    },

    createDiscordLinkCode: async () => {
      await delay();
      const user = currentUser();
      if (discordMode !== "code") {
        throw new ApiError(503, "Discord linking is not configured", { error: "Discord linking is not configured", status: 503 });
      }
      if (user.discordUserId) {
        throw new ApiError(400, "Discord account is already linked", { error: "Discord account is already linked", status: 400 });
      }
      const now = Date.now();
      const recent = (linkCodeTimes.get(user.id) ?? []).filter((at) => at > now - 60 * 60 * 1000);
      if (recent.length >= LINK_CODES_PER_HOUR) {
        throw new ApiError(429, "Too many codes. Try again in an hour.", { error: "Too many codes. Try again in an hour.", status: 429 });
      }
      linkCodeTimes.set(user.id, [...recent, now]);
      let raw = "";
      for (let i = 0; i < 8; i++) raw += LINK_CODE_ALPHABET[Math.floor(Math.random() * LINK_CODE_ALPHABET.length)];
      // Mock: the "bot" links a synthetic Discord account a few seconds later,
      // as if the player had typed /link in Discord.
      const userId = user.id;
      clearTimeout(linkCodeTimers.get(userId));
      linkCodeTimers.set(
        userId,
        setTimeout(() => {
          linkCodeTimers.delete(userId);
          const target = db.users.find((u) => u.id === userId);
          if (!target || target.discordUserId) return;
          target.discordUserId = `mock-discord-${target.id}`;
          target.discord = `${target.username}_dc`;
          saveDB();
        }, MOCK_LINK_AFTER_MS),
      );
      return { code: `${raw.slice(0, 4)}-${raw.slice(4)}`, expiresAt: new Date(now + LINK_CODE_TTL_MS).toISOString() };
    },

    setChargesFullDm: async (enabled) => {
      await delay();
      const user = currentUser();
      if (enabled) {
        if (discordMode !== "code") {
          throw new ApiError(503, "Discord linking is not configured", { error: "Discord linking is not configured", status: 503 });
        }
        if (!user.discordUserId) {
          throw new ApiError(400, "Link your Discord account first", { error: "Link your Discord account first", status: 400 });
        }
      }
      user.chargesFullDm = enabled;
      saveDB();
      return { success: true as const, chargesFullDm: enabled };
    },

    setAutoBuy: async (product) => {
      await delay();
      const user = currentUser();
      if (product !== null && product !== 70 && product !== 80) {
        throw new ApiError(400, "Bad Request", { error: "Bad Request", status: 400 });
      }
      user.autoBuyProduct = product;
      saveDB();
      return { success: true as const, autoBuyProduct: product };
    },

    setRailButtons: async (pinned) => {
      await delay();
      const user = currentUser();
      const known = ["leaderboard", "alliance", "archive", "help", "locate", "measure", "templates", "editor"];
      if (pinned !== null && (!pinned.every((id) => known.includes(id)) || new Set(pinned).size !== pinned.length)) {
        throw new ApiError(400, "Bad Request", { error: "Bad Request", status: 400 });
      }
      user.railButtons = pinned;
      saveDB();
      return { success: true as const, railButtons: pinned };
    },

    getDiscordAuthUrl: async () => {
      await delay();
      const user = currentUser();
      if (user.discordUserId) {
        throw new ApiError(400, "Discord account is already linked", { error: "Discord account is already linked", status: 400 });
      }
      // Mock: instantly "links" a synthetic Discord account.
      user.discordUserId = `mock-discord-${user.id}`;
      user.discord = `${user.username}_dc`;
      user.chargesCooldownMs = 15_000; // "active" boost for linking
      saveDB();
      return { url: "/login/discord?mock-linked=1" };
    },

    unlinkDiscord: async () => {
      await delay();
      const user = currentUser();
      if (!user.discordUserId) {
        throw new ApiError(400, "Discord account is not linked", { error: "Discord account is not linked", status: 400 });
      }
      user.discordUserId = null;
      user.discord = null;
      user.chargesFullDm = false;
      user.chargesCooldownMs = 30_000; // server resets cooldown on unlink
      saveDB();
      return { success: true as const, message: "Discord account unlinked" };
    },

    /* ---------------- Misc ---------------- */
    health: async () => {
      await delay();
      return {};
    },

    autocomplete: async (text) => {
      await delay();
      if (!text) {
        // Like the server (audit BUG-27): an empty query answers 400.
        throw new ApiError(400, "No query provided", { error: "No query provided", status: 400 });
      }
      const q = text.toLowerCase();
      const features = CITIES.filter((c) => c.name.toLowerCase().includes(q))
        .slice(0, 10)
        .map((c) => ({
          type: "Feature" as const,
          geometry: { type: "Point" as const, coordinates: [c.lng, c.lat] as [number, number] },
          properties: { id: c.regionId, name: c.name, label: `${c.name}, ${c.countryCode}` },
          bbox: [c.lng - 0.05, c.lat - 0.05, c.lng + 0.05, c.lat + 0.05] as [number, number, number, number],
        }));
      return { type: "FeatureCollection" as const, features };
    },

    checkRobots: async () => {
      await delay();
      return {
        isMultiAccountAllowed: false,
        isOffensiveContentAllowed: false,
        isExplicitContentAllowed: false,
        isGriefingAllowed: false,
        isKindGriefingAllowed: true,
        isPoliticalGriefingAllowed: false,
        isVPNAllowed: false,
        isBottingAllowed: false,
      };
    },

    /* ---------------- Convenience ---------------- */
    getFavoriteLocations: async () => {
      await delay();
      return currentUser().favoriteLocations.map((f) => ({ ...f }));
    },

    getNotifications: async () => {
      await delay();
      const user = currentUser();
      return db.notifications
        .filter((n) => notificationVisibleTo(n, user.id))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 10)
        .map((n) => ({ ...n }));
    },

    /* ---------------- Pixel moderation (staff recycle bin) ---------------- */
    clearPixelArea: async (_season, x0, y0, x1, y1, userIds) => {
      await delay();
      const staff = requireStaff();
      const gx0 = Math.floor(Math.min(x0, x1));
      const gx1 = Math.floor(Math.max(x0, x1));
      const gy0 = Math.floor(Math.min(y0, y1));
      const gy1 = Math.floor(Math.max(y0, y1));
      refuseOversizedArea(gx0, gy0, gx1, gy1);
      const only = userIds && userIds.length > 0 ? new Set(userIds) : null;
      // Server routes/moderator.ts clear-area (audit X-12): a moderator may
      // not name a staff account, and a moderator's plain area wipe keeps
      // the pixels staff painted there.
      const staffPainter = (id: number) => {
        const painter = db.users.find((u) => u.id === id);
        return !!painter && !mayActOn(staff, painter);
      };
      if (only && [...only].some(staffPainter)) {
        throw new ApiError(403, "Only admins can wipe staff pixels", { error: "Only admins can wipe staff pixels", status: 403 });
      }
      let keptStaffPixels = 0;
      const binned: MockBinnedPixel[] = [];
      const tiles = new Set<string>();
      const tileX0 = Math.floor(gx0 / 1000);
      const tileX1 = Math.floor(gx1 / 1000);
      const tileY0 = Math.floor(gy0 / 1000);
      const tileY1 = Math.floor(gy1 / 1000);
      for (let tileX = tileX0; tileX <= tileX1; tileX++) {
        for (let tileY = tileY0; tileY <= tileY1; tileY++) {
          const tileKey = `${tileX},${tileY}`;
          const tile = db.pixelsByTile[tileKey];
          if (!tile) continue;
          for (const key of Object.keys(tile)) {
            if (only && !only.has(tile[key].userId)) continue;
            const [px, py] = key.split(",").map(Number);
            const globalX = tileX * 1000 + px;
            const globalY = tileY * 1000 + py;
            if (globalX >= gx0 && globalX <= gx1 && globalY >= gy0 && globalY <= gy1) {
              if (!only && staffPainter(tile[key].userId)) {
                keptStaffPixels++;
                continue;
              }
              binned.push({ tileKey, pixelKey: key, pixel: tile[key] });
              tiles.add(tileKey);
              delete tile[key];
            }
          }
          if (Object.keys(tile).length === 0) delete db.pixelsByTile[tileKey];
        }
      }
      const batchId = pushBinBatch(staff.id, "area-wipe", binned);
      addAudit(
        staff,
        "pixel.area-clear",
        "system",
        undefined,
        `${gx1 - gx0 + 1}×${gy1 - gy0 + 1} px, ${binned.length} cleared`,
      );
      saveDB();
      bumpPixelsVersion();
      return { cleared: binned.length, batchId, tiles: tiles.size, ...(keptStaffPixels > 0 ? { keptStaffPixels } : {}) };
    },

    browseTickets: async (filters = {}) => {
      await delay();
      requireStaff();
      const page = filters.page ?? 1;
      const limit = filters.limit ?? 20;
      let list = [...db.tickets].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      if (filters.status === "open") list = list.filter((tk) => tk.resolution === null);
      else if (filters.status === "closed") list = list.filter((tk) => tk.resolution !== null);
      else if (filters.status === "waiting") list = list.filter((tk) => tk.resolution === null && conversationFields(tk).waiting);
      else if (filters.status === "mine") list = list.filter((tk) => tk.resolution === null && tk.claimedById === db.currentUserId);
      if (filters.resolution) list = list.filter((tk) => tk.resolution === filters.resolution);
      if (filters.reason) list = list.filter((tk) => tk.reason === filters.reason);
      if (filters.reportedUserId) list = list.filter((tk) => tk.reportedUserId === filters.reportedUserId);
      if (filters.reporterId) list = list.filter((tk) => tk.reporterId === filters.reporterId);
      if (filters.ticketId) list = list.filter((tk) => tk.id === filters.ticketId);
      const total = list.length;
      const pageItems = list.slice((page - 1) * limit, page * limit);
      const binFor = (userId: number) => {
        let count = 0;
        let expires: string | null = null;
        for (const batch of pixelBin()) {
          const mine = batch.pixels.filter((p) => p.pixel.userId === userId).length;
          if (mine > 0) {
            count += mine;
            if (!expires || batch.expiresAt < expires) expires = batch.expiresAt;
          }
        }
        return { count, expires };
      };
      const userName = (id: number) => {
        const u = db.users.find((candidate) => candidate.id === id);
        return u?.nickname || u?.username || `#${id}`;
      };
      return {
        tickets: pageItems.map((tk) => {
          const reported = db.users.find((u) => u.id === tk.reportedUserId);
          const bin = binFor(tk.reportedUserId);
          return {
            id: tk.id,
            ...conversationFields(tk),
            reason: tk.reason,
            notes: tk.notes,
            ...chatField(tk),
            severe: tk.severe,
            resolution: tk.resolution,
            createdAt: tk.createdAt,
            resolvedAt: tk.resolution ? tk.createdAt : null,
            latitude: tk.latitude,
            longitude: tk.longitude,
            zoom: tk.zoom,
            author: { userId: tk.reporterId, name: userName(tk.reporterId), record: reporterRecord(tk.reporterId) },
            related: tk.resolution === null ? { player: relatedTickets(tk).player.length, place: relatedTickets(tk).place.length } : { player: 0, place: 0 },
            reportedUser: {
              userId: tk.reportedUserId,
              name: userName(tk.reportedUserId),
              banned: reported?.banned ?? false,
              timedOut: reported ? isTimedOut(reported) : false,
            },
            moderator: tk.resolvedById
              ? { userId: tk.resolvedById, name: userName(tk.resolvedById) }
              : null,
            pixelsErased: bin.count,
            appealExpiresAt: bin.expires,
          };
        }),
        pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
        status: 200 as const,
      };
    },

    getModerationLogs: async (filters = {}) => {
      await delay();
      requireAdmin();
      const page = filters.page ?? 1;
      const limit = filters.limit ?? 25;
      let list = [...db.auditLogs].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      if (filters.action) list = list.filter((l) => l.action === filters.action);
      const total = list.length;
      return {
        logs: list.slice((page - 1) * limit, page * limit).map((l) => ({
          id: l.id,
          actorId: l.actorId,
          actorName: l.actorName ?? null,
          action: l.action,
          targetUserId: l.targetType === "user" && typeof l.targetId === "number" ? l.targetId : null,
          targetName: null,
          details: {
            target: `${l.targetType}${l.targetId !== undefined ? ` ${l.targetId}` : ""}`,
            ...(l.notes ? { notes: l.notes } : {}),
          },
          hasImage: false,
          createdAt: l.createdAt,
        })),
        pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
      };
    },
    moderationLogImageUrl: () => "",

    setMyEmail: async (email) => {
      await delay();
      const user = currentUser();
      // Server routes/me.ts POST /me/email. The mock always has email crypto
      // and delivery, so the 503 answers never happen here; the
      // disposable-address list is server-only.
      const now = Date.now();
      user.emailLinkAttempts = [...(user.emailLinkAttempts ?? []).filter((t) => now - t < 3_600_000), now];
      saveDB();
      if (user.emailLinkAttempts.length > 5) {
        throw new ApiError(429, "Too many attempts. Please try again later.", {
          error: "Too many attempts. Please try again later.",
          status: 429,
        });
      }
      if (user.email) {
        throw new ApiError(403, "Your email can only be changed by staff — open a ticket or contact the team", {
          error: "Your email can only be changed by staff — open a ticket or contact the team",
          status: 403,
        });
      }
      if (typeof email !== "string" || !isValidEmail(email)) {
        throw new ApiError(400, "Invalid email address", { error: "Invalid email address", status: 400 });
      }
      const owner = emailOwner(email);
      if (owner && owner.id !== user.id) {
        throw new ApiError(409, "This email is already linked to another account", {
          error: "This email is already linked to another account",
          status: 409,
        });
      }
      user.email = normalizeEmail(email);
      user.emailVerified = false;
      user.emailToken = `mock-verify-${now}`;
      user.emailTokenAt = now;
      saveDB();
      return { success: true };
    },
    unlinkMyEmail: async () => {
      await delay();
      throw new ApiError(403, "Your email can only be changed by staff — open a ticket or contact the team", {
        error: "Your email can only be changed by staff — open a ticket or contact the team",
        status: 403,
      });
    },
    verifyEmail: async (token) => {
      await delay();
      const owner = db.users.find((u) => u.emailToken === token);
      if (!owner) {
        throw new ApiError(400, "This verification link is invalid or has expired", {
          error: "This verification link is invalid or has expired",
          status: 400,
        });
      }
      owner.emailVerified = true;
      owner.emailToken = undefined;
      saveDB();
      return { success: true };
    },
    resendEmailVerification: async () => {
      await delay();
      const user = currentUser();
      if (!user.email) throw new ApiError(400, "No email linked", { error: "No email linked", status: 400 });
      if (user.emailVerified)
        throw new ApiError(400, "Your email is already verified", { error: "Your email is already verified", status: 400 });
      // Server routes/me.ts: one verification mail per minute per account.
      if (user.emailTokenAt !== undefined && Date.now() - user.emailTokenAt < 60_000) {
        throw new ApiError(429, "Please wait a minute before requesting another verification email", {
          error: "Please wait a minute before requesting another verification email",
          status: 429,
        });
      }
      user.emailToken = `mock-verify-${Date.now()}`;
      user.emailTokenAt = Date.now();
      saveDB();
      return { success: true };
    },
    /* Site events — in the mock world, instant settlement with no payouts. */
    getActiveGameEvents: async () => {
      await delay();
      sweepEvents();
      return {
        // Only what a player may see (server publicEventView): no settings, no treasure places.
        events: runningEvents(db.gameEvents ?? []).map((e) => ({
          id: e.id,
          title: e.title,
          message: e.message,
          type: e.type ?? "classic",
          rewardDroplets: e.rewardDroplets,
          lowerCooldown: e.lowerCooldown,
          cooldownMs: e.cooldownMs ?? 2000,
          startsAt: e.startsAt,
          endsAt: e.endsAt,
          ...mockPublicView(e),
        })),
      };
    },
    getAdminGameEvents: async () => {
      await delay();
      requireAdmin();
      sweepEvents();
      const events = db.gameEvents ?? [];
      return {
        events: [...events].reverse().map(({ targets: _targets, awards: _awards, members: _members, ...event }) => event),
      };
    },
    getMyGameEvents: async () => {
      await delay();
      const user = currentUser();
      sweepEvents();
      return {
        events: runningEvents(db.gameEvents ?? [])
          .filter((e) => (e.type ?? "classic") !== "classic")
          .map((e) => {
            const member = e.members?.find((m) => m.userId === user.id);
            const config = e.config as { teams?: ClashTeam[] } | null;
            const team = member && e.type === "clash" ? config?.teams?.[member.team] : undefined;
            return {
              id: e.id,
              team: member?.team ?? null,
              teamColorId: team?.colorId ?? null,
              teamColors: team ? clashTeamColors(team) : null,
              teamName: team && member ? clashTeamName(team, member.team) : null,
              droplets: (e.awards ?? []).filter((a) => a.userId === user.id).reduce((sum, a) => sum + a.droplets, 0),
            };
          }),
      };
    },
    joinGameEvent: async (id) => {
      await delay();
      const user = currentUser();
      if (suspensionError(user)) {
        throw new ApiError(403, "Suspended accounts cannot join events", { error: "Suspended accounts cannot join events", status: 403 });
      }
      const event = runningEvents(db.gameEvents ?? []).find((e) => e.id === id && e.type === "clash");
      if (!event) throw new ApiError(400, "This event is not running", { error: "This event is not running", status: 400 });
      const joined = joinMockClash(event, user.id);
      saveDB();
      return { success: true as const, ...joined };
    },
    uploadGameEventTarget: async (uploadId, stop, tileX, tileY, grid) => {
      await delay();
      requireAdmin();
      const pixels: Record<string, number> = {};
      let total = 0;
      for (let i = 0; i < grid.length; i++) {
        if (grid[i] === 0) continue;
        pixels[`${i % 1000},${Math.floor(i / 1000)}`] = grid[i];
        total++;
      }
      if (grid.length !== 1_000_000) {
        throw new ApiError(400, "That is not a tile template", { error: "That is not a tile template", status: 400 });
      }
      if (total === 0) {
        throw new ApiError(400, "This tile's template is empty", { error: "This tile's template is empty", status: 400 });
      }
      const list = eventUploads.get(uploadId) ?? [];
      const rest = list.filter((t) => !(t.stop === stop && t.tileX === tileX && t.tileY === tileY));
      if (rest.length >= 100) {
        throw new ApiError(400, "A template covers at most 100 tiles", { error: "A template covers at most 100 tiles", status: 400 });
      }
      eventUploads.set(uploadId, [...rest, { stop, tileX, tileY, total, pixels }]);
      return { success: true as const, total };
    },
    // The mock hides nothing, so there is no own-pixels overlay.
    getBlindOwnImage: async () => null,

    getGameEventTemplateImage: async (id, stop, tileX, tileY) => {
      const event = runningEvents(db.gameEvents ?? []).find((e) => e.id === id);
      const target = event?.targets?.find((t) => t.stop === stop && t.tileX === tileX && t.tileY === tileY);
      const unlocked = event?.type === "mosaic" ? 0 : ((event?.state as { stop?: number } | null)?.stop ?? 0);
      if (!target || stop > unlocked || typeof document === "undefined") return null;
      try {
        const canvas = document.createElement("canvas");
        canvas.width = 1000;
        canvas.height = 1000;
        const context = canvas.getContext("2d");
        if (!context) return null;
        for (const [key, colorId] of Object.entries(target.pixels)) {
          const [x, y] = key.split(",").map(Number);
          context.fillStyle = PALETTE[colorId]?.hex ?? "#000000";
          context.fillRect(x, y, 1, 1);
        }
        return canvas.toDataURL("image/png");
      } catch {
        return null;
      }
    },
    createGameEvent: async (req) => {
      await delay();
      const admin = requireAdmin();
      // Checks and texts of server routes/game-event.ts POST /admin/game-events.
      const { title, message, endsAt, templateCode, rewardDroplets, lowerCooldown, cooldownMs } = req;
      const type = req.type ?? "classic";
      const bad = (text: string) => new ApiError(400, text, { error: text, status: 400 });
      if (!isGameEventType(type)) throw bad("Unknown event type");
      if (cooldownMs !== undefined && !mockValidCooldown(cooldownMs)) throw bad(MOCK_COOLDOWN_RANGE);
      if (typeof title !== "string" || title.trim().length === 0 || title.length > 120) {
        throw new ApiError(400, "Title is required (max 120 characters)", {
          error: "Title is required (max 120 characters)",
          status: 400,
        });
      }
      const ends = new Date(String(endsAt ?? ""));
      if (Number.isNaN(ends.getTime()) || ends.getTime() <= Date.now()) {
        throw new ApiError(400, "The end date must be in the future", { error: "The end date must be in the future", status: 400 });
      }
      const reward = Number(rewardDroplets);
      if (!Number.isInteger(reward) || reward < 0 || reward > 100_000_000) {
        throw new ApiError(400, "Reward must be between 0 and 100,000,000 droplets", {
          error: "Reward must be between 0 and 100,000,000 droplets",
          status: 400,
        });
      }
      const codeAllowed = type === "classic" || type === "mosaic";
      if (templateCode != null && templateCode !== "" && (!codeAllowed || !/^[\dA-Za-z]{6,20}$/.test(String(templateCode)))) {
        throw new ApiError(400, "That template share code doesn't look valid", {
          error: "That template share code doesn't look valid",
          status: 400,
        });
      }
      const validated = validateMockEventConfig(type, req.config);
      if ("error" in validated) throw bad(validated.error);
      const config = validated.config;
      // Where the event is: picked tiles (classic, clash), the tiles of the
      // uploaded template (mosaic, tour, tile build) or nowhere (treasure).
      let tiles: Array<{ x: number; y: number }> = [];
      let targets: MockEventTarget[] = [];
      if (type === "classic" || type === "clash") {
        const picked = validEventTiles(req.tiles);
        if (!picked) throw bad("Pick between 1 and 100 valid tiles");
        tiles = picked;
      } else if (usesTargets(type)) {
        if (typeof req.uploadId !== "string" || req.uploadId === "") throw bad("Upload the template first");
        targets = [...(eventUploads.get(req.uploadId) ?? [])].sort((a, b) => a.stop - b.stop || a.tileY - b.tileY || a.tileX - b.tileX);
        const stops = type === "mosaic" ? null : (config as { stops: Array<{ tiles?: Array<{ x: number; y: number }>; lat?: number; lng?: number }> }).stops;
        const stopCount = stops ? stops.length : 1;
        if (targets.some((t) => t.stop >= stopCount)) throw bad("The template has more stops than the event");
        for (let stop = 0; stop < stopCount; stop++) {
          const own = targets.filter((t) => t.stop === stop).map((t) => ({ x: t.tileX, y: t.tileY }));
          if (own.length === 0) throw bad("Every stop needs a template");
          if (stops) {
            Object.assign(stops[stop], { tiles: own, ...(targetsCenter(targets.filter((t) => t.stop === stop)) ?? eventTilesCenter(own)) });
          }
        }
        const seen = new Set<string>();
        for (const t of targets) {
          if (!seen.has(`${t.tileX},${t.tileY}`)) tiles.push({ x: t.tileX, y: t.tileY });
          seen.add(`${t.tileX},${t.tileY}`);
        }
        eventUploads.delete(req.uploadId);
      }
      const center =
        targetsCenter(targets.filter((t) => t.stop === 0)) ?? (tiles.length > 0 ? tilesCenter(tiles) : { lat: 0, lng: 0 });
      const events = (db.gameEvents ??= []);
      const now = new Date().toISOString();
      const event: MockGameEvent = {
        type,
        config,
        state: initialMockState(type, config, targets.filter((t) => t.stop === 0).reduce((sum, t) => sum + t.total, 0)),
        awards: [],
        members: [],
        id: Math.max(0, ...events.map((e) => e.id)) + 1,
        title: title.trim(),
        message: typeof message === "string" && message.trim() !== "" ? message.trim().slice(0, 4000) : null,
        tiles,
        locationLat: center.lat,
        locationLng: center.lng,
        templateCode: templateCode ? String(templateCode) : null,
        rewardDroplets: reward,
        lowerCooldown: lowerCooldown === true,
        ...(cooldownMs !== undefined ? { cooldownMs } : {}),
        startsAt: now,
        endsAt: ends.toISOString(),
        endedAt: null,
        payouts: null,
        createdBy: admin.id,
        createdAt: now,
      };
      if (targets.length > 0) {
        // A large template is kept out of the saved mock data (not enumerable).
        const large = targets.reduce((sum, t) => sum + t.total, 0) > PERSISTED_TARGET_PIXELS;
        Object.defineProperty(event, "targets", { value: targets, enumerable: !large, writable: true, configurable: true });
        if (large) {
          // Saved as run lengths instead, when that is small enough for localStorage.
          const packed = targets.map((t) => ({ stop: t.stop, tileX: t.tileX, tileY: t.tileY, total: t.total, runs: packTargetPixels(t.pixels) }));
          if (packed.reduce((sum, t) => sum + t.runs.length, 0) <= PACKED_TARGET_CHARS) {
            (event as MockGameEvent & { targetsPacked?: typeof packed }).targetsPacked = packed;
          }
        }
      }
      events.push(event);
      // Every player hears the event is on, with the location attached.
      const firstCode = type === "tour" || type === "tilebuild" ? ((config as { stops: Array<{ templateCode?: string | null }> }).stops[0].templateCode ?? null) : event.templateCode;
      const parts = [
        event.message,
        ...mockStartLines(type, config, reward),
        event.lowerCooldown ? `**Boost** Pixel recharge is ${mockCooldownText(event.cooldownMs)} for everyone while the event runs.` : null,
        `**Ends** ${ends.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}`,
        type === "tilebuild" ? `**Open now** Tile 1 of ${(config as { stops: unknown[] }).stops.length}` : null,
      ].filter((part): part is string => !!part);
      db.notifications.push({
        id: db.nextIds.notification++,
        userId: -1,
        read: false,
        createdAt: now,
        type: "report_feedback",
        icon: "event",
        title: `Event started: ${event.title}`,
        message: mockNoticeHtml(parts, escapeHtml),
        sendingUser: { id: -1, name: "System" },
        isSystem: true,
        // A treasure hunt has no place to jump to.
        ...(type === "treasure" ? {} : { location: { lat: center.lat, lng: center.lng, zoom: 12 } }),
        ...(firstCode ? { templateCode: firstCode } : {}),
        eventId: event.id,
      });
      addAudit(admin, "event.create", "system", event.id, event.title);
      saveDB();
      return { success: true as const, id: event.id };
    },
    editGameEvent: async (id, changes) => {
      await delay();
      const admin = requireAdmin();
      const bad = (error: string, status = 400) => new ApiError(status, error, { error, status });
      const event = db.gameEvents?.find((e) => e.id === id);
      if (!event) throw bad("Event not found", 404);
      if (event.endedAt) throw bad("This event has already ended");
      const type = event.type ?? "classic";
      // Server routes/game-event.ts: check everything, then change.
      if (changes.title !== undefined && (changes.title.trim() === "" || changes.title.length > 120)) {
        throw bad("Title is required (max 120 characters)");
      }
      if (changes.endsAt !== undefined && !(new Date(changes.endsAt) > new Date())) throw bad("The end date must be in the future");
      if (changes.templateCode !== undefined && type !== "classic" && type !== "mosaic") {
        throw bad("This event type has no template share code");
      }
      const stops = type === "tour" || type === "tilebuild" ? (event.config as import("./types").StopsEventConfig).stops : null;
      if (changes.stopRewards !== undefined) {
        if (!stops) throw bad("This event type has no stops");
        if (changes.stopRewards.length !== stops.length) throw bad("Give one pool per stop");
        const done = (event.state as { stop: number }).stop;
        if (stops.some((stop, index) => index < done && changes.stopRewards![index] !== stop.reward)) {
          throw bad("A completed stop is already paid; its pool cannot change");
        }
      }
      if ((changes.prize !== undefined || changes.participation !== undefined) && type !== "clash") {
        throw bad("This event type has no team prizes");
      }
      if (changes.title !== undefined) event.title = changes.title.trim();
      if (changes.message !== undefined) event.message = changes.message.trim() || null;
      if (changes.endsAt !== undefined) event.endsAt = new Date(changes.endsAt).toISOString();
      if (changes.rewardDroplets !== undefined) event.rewardDroplets = changes.rewardDroplets;
      if (changes.lowerCooldown !== undefined) event.lowerCooldown = changes.lowerCooldown;
      if (changes.cooldownMs !== undefined) {
        if (!mockValidCooldown(changes.cooldownMs)) throw bad(MOCK_COOLDOWN_RANGE);
        event.cooldownMs = changes.cooldownMs;
      }
      if (changes.templateCode !== undefined) event.templateCode = changes.templateCode || null;
      if (changes.stopRewards && stops) for (const [index, stop] of stops.entries()) stop.reward = changes.stopRewards[index];
      if (type === "clash") {
        const clash = event.config as import("./types").ClashEventConfig;
        if (changes.prize !== undefined) clash.prize = changes.prize;
        if (changes.participation !== undefined) clash.participation = changes.participation;
      }
      addAudit(admin, "event.edit", "system", id, event.title);
      saveDB();
      return { success: true };
    },
    endGameEvent: async (id, options) => {
      await delay();
      const admin = requireAdmin();
      const event = db.gameEvents?.find((e) => e.id === id);
      if (!event) throw new ApiError(404, "Event not found", { error: "Event not found", status: 404 });
      // Server routes/game-event.ts: an ended event cannot end again.
      if (event.endedAt) {
        throw new ApiError(400, "This event has already ended", { error: "This event has already ended", status: 400 });
      }
      if (options?.rewards === false) {
        // Nothing is paid; what the event paid on the way stays.
        const endTime = new Date().toISOString();
        if (event.endsAt > endTime) event.endsAt = endTime;
        event.endedAt = endTime;
        event.payouts = { totalPixels: 0, participants: [], noRewards: true };
        eventWorld().clearNotices(id);
        addAudit(admin, "event.end", "system", id, event.title);
        saveDB();
        return { success: true };
      }
      if ((event.type ?? "classic") !== "classic") {
        // A milestone or stop reached since the last sweep is paid first.
        sweepEvents();
        const endTime = new Date().toISOString();
        if (event.endsAt > endTime) event.endsAt = endTime;
        settleMockEvent(eventWorld(), event);
        addAudit(admin, "event.end", "system", id, event.title);
        saveDB();
        return { success: true };
      }
      const now = new Date().toISOString();
      if (event.endsAt > now) event.endsAt = now;
      event.endedAt = now;
      event.payouts = { totalPixels: 0, participants: [] };
      eventWorld().clearNotices(id);
      addAudit(admin, "event.end", "system", id, event.title);
      saveDB();
      return { success: true };
    },

    setAdminUserEmail: async (userId, email) => {
      await delay();
      const admin = requireAdmin();
      const target = db.users.find((u) => u.id === userId);
      if (!target) throw new ApiError(404, "User not found", { error: "User not found", status: 404 });
      refuseOwnerTarget(admin, target);
      const trimmed = email.trim().toLowerCase();
      target.email = trimmed === "" ? null : trimmed;
      target.emailVerified = false;
      target.emailToken = trimmed === "" ? undefined : `mock-verify-${Date.now()}`;
      addAudit(admin, "user.email-set", "user", userId, trimmed || "(cleared)");
      saveDB();
      return { success: true };
    },
    adminSendPasswordReset: async (userId) => {
      await delay();
      const admin = requireAdmin();
      const target = db.users.find((u) => u.id === userId);
      if (!target) throw new ApiError(404, "User not found", { error: "User not found", status: 404 });
      refuseOwnerTarget(admin, target);
      return { delivery: "manual" as const, url: `https://openplace.live/login/set-password?token=mock-${userId}` };
    },

    getStaffUserProfile: async (userId) => {
      await delay();
      requireStaff();
      const target = db.users.find((u) => u.id === userId);
      if (!target) throw new ApiError(404, "User not found", { error: "User not found", status: 404 });
      const deleted = target.deletedPictureIds ?? [];
      return {
        userId: target.id,
        loginName: target.username,
        nickname: target.nickname,
        displayName: target.nickname || target.username,
        picture: target.picture ?? null,
        banned: target.banned,
        timedOut: isTimedOut(target),
        role: target.role,
        pictures: target.profilePictures.map((p) => ({ ...p, deleted: deleted.includes(p.id) })),
      };
    },
    staffDeletePicture: async (pictureId) => {
      await delay();
      const staff = requireStaff();
      const owner = db.users.find((u) => u.profilePictures.some((p) => p.id === pictureId));
      if (!owner) throw new ApiError(404, "Picture not found", { error: "Picture not found", status: 404 });
      assertMayModerateProfile(staff, owner);
      owner.deletedPictureIds = [...new Set([...(owner.deletedPictureIds ?? []), pictureId])];
      const url = owner.profilePictures.find((p) => p.id === pictureId)?.url;
      if (owner.picture === url) owner.picture = null;
      saveDB();
      return { success: true };
    },
    staffRestorePicture: async (pictureId) => {
      await delay();
      const staff = requireStaff();
      const owner = db.users.find((u) => u.profilePictures.some((p) => p.id === pictureId));
      if (!owner) throw new ApiError(404, "Picture not found", { error: "Picture not found", status: 404 });
      assertMayModerateProfile(staff, owner);
      owner.deletedPictureIds = (owner.deletedPictureIds ?? []).filter((id) => id !== pictureId);
      saveDB();
      return { success: true };
    },
    staffResetPicture: async (userId) => {
      await delay();
      const staff = requireStaff();
      const target = db.users.find((u) => u.id === userId);
      if (!target) throw new ApiError(404, "User not found", { error: "User not found", status: 404 });
      assertMayModerateProfile(staff, target);
      target.picture = null;
      saveDB();
      return { success: true };
    },
    staffResetName: async (userId) => {
      await delay();
      const staff = requireStaff();
      const target = db.users.find((u) => u.id === userId);
      if (!target) throw new ApiError(404, "User not found", { error: "User not found", status: 404 });
      assertMayModerateProfile(staff, target);
      target.nickname = `user${userId}`;
      saveDB();
      return { success: true, name: target.nickname };
    },
    staffPunish: async (userId, action, reason = "inappropriate-content") => {
      await delay();
      const staff = requireStaff();
      // Checks and texts of server routes/moderator.ts /moderator/users/punish.
      if (!Number.isInteger(userId) || userId <= 0 || !["timeout", "ban"].includes(action)) {
        throw new ApiError(400, "Bad Request", { error: "Bad Request", status: 400 });
      }
      if (!isBanReason(reason)) {
        throw new ApiError(400, "Invalid ban reason", { error: "Invalid ban reason", status: 400 });
      }
      const target = db.users.find((u) => u.id === userId);
      if (!target) throw new ApiError(404, "User not found", { error: "User not found", status: 404 });
      // Administrators and the owner are never banned or timed out, by anyone.
      if (isAdminRole(target.role)) {
        throw new ApiError(403, "Administrators cannot be banned or timed out", {
          error: "Administrators cannot be banned or timed out",
          status: 403,
        });
      }
      if (!mayActOn(staff, target)) {
        throw new ApiError(403, "Only admins can punish staff", { error: "Only admins can punish staff", status: 403 });
      }
      if (action === "ban") applyBan(target, reason);
      else applyTimeout(target);
      addAudit(staff, `punish.${action}`, "user", userId, reason);
      saveDB();
      return { success: true };
    },

    sendAdminNotification: async (req) => {
      await delay();
      const admin = requireAdmin();
      // Server routes/admin.ts POST /admin/notifications: only these icons
      // (sticky "event" broadcasts are gone, audit R-71).
      const title = typeof req.title === "string" ? req.title : "";
      const message = typeof req.message === "string" ? req.message : "";
      if (
        !["user", "all"].includes(req.target) ||
        !["info", "warning", "maintenance", "moderation", "gift"].includes(req.icon) ||
        title.trim().length === 0 ||
        title.length > 120 ||
        message.trim().length === 0 ||
        message.length > 4000
      ) {
        throw new ApiError(400, "Bad Request", { error: "Bad Request", status: 400 });
      }
      const make = (userId: number, isSystem: boolean): MockNotification => ({
        id: db.nextIds.notification++,
        userId,
        read: false,
        createdAt: new Date().toISOString(),
        type: "admin",
        icon: req.icon,
        title: title.trim(),
        message: message.trim(),
        sendingUser: { id: 0, name: "Admin team" },
        isSystem,
      });
      if (req.target === "user") {
        const target = db.users.find((u) => u.id === req.userId);
        if (!target) throw new ApiError(404, "User not found", { error: "User not found", status: 404 });
        db.notifications.push(make(target.id, false));
      } else {
        db.notifications.push(make(-1, true));
      }
      addAudit(admin, "notify", req.target === "user" ? "user" : "system", req.userId, title.trim());
      saveDB();
      return { success: true };
    },

    getAreaPainters: async (_season, x0, y0, x1, y1) => {
      await delay();
      requireStaff();
      const gx0 = Math.floor(Math.min(x0, x1));
      const gx1 = Math.floor(Math.max(x0, x1));
      const gy0 = Math.floor(Math.min(y0, y1));
      const gy1 = Math.floor(Math.max(y0, y1));
      refuseOversizedArea(gx0, gy0, gx1, gy1);
      const counts = new Map<number, number>();
      for (const [tileKey, tile] of Object.entries(db.pixelsByTile)) {
        const [tileX, tileY] = tileKey.split(",").map(Number);
        for (const [pixelKey, pixel] of Object.entries(tile)) {
          const [px, py] = pixelKey.split(",").map(Number);
          const globalX = tileX * 1000 + px;
          const globalY = tileY * 1000 + py;
          if (globalX >= gx0 && globalX <= gx1 && globalY >= gy0 && globalY <= gy1) {
            counts.set(pixel.userId, (counts.get(pixel.userId) ?? 0) + 1);
          }
        }
      }
      const painters = [...counts.entries()]
        .map(([userId, count]) => {
          const u = db.users.find((candidate) => candidate.id === userId);
          return { userId, name: u?.nickname || u?.username || `#${userId}`, banned: u?.banned ?? false, count };
        })
        .sort((a, b) => b.count - a.count);
      return { painters };
    },

    getAreaPixels: async (_season, x0, y0, x1, y1, userIds) => {
      await delay();
      requireStaff();
      // Server routes/moderator.ts /moderator/pixels/area-pixels.
      for (const v of [x0, y0, x1, y1]) {
        if (!Number.isInteger(v) || v < 0 || v >= 2_048_000) {
          throw new ApiError(400, "Coordinates out of range", { error: "Coordinates out of range", status: 400 });
        }
      }
      if (x1 < x0 || y1 < y0) {
        throw new ApiError(400, "Rectangle corners are inverted", { error: "Rectangle corners are inverted", status: 400 });
      }
      refuseOversizedArea(x0, y0, x1, y1);
      if (
        !Array.isArray(userIds) ||
        userIds.length === 0 ||
        userIds.length > AREA_PIXELS_MAX_USERS ||
        userIds.some((id) => !Number.isInteger(id) || id <= 0)
      ) {
        throw new ApiError(400, "Bad userIds", { error: "Bad userIds", status: 400 });
      }
      const wanted = new Set(userIds);
      const byUser = new Map<number, number[]>();
      let count = 0;
      let truncated = false;
      // Tile by tile, like the server; inside a tile in stored order.
      scan: for (let tileY = Math.floor(y0 / 1000); tileY <= Math.floor(y1 / 1000); tileY++) {
        for (let tileX = Math.floor(x0 / 1000); tileX <= Math.floor(x1 / 1000); tileX++) {
          for (const [pixelKey, pixel] of Object.entries(db.pixelsByTile[`${tileX},${tileY}`] ?? {})) {
            if (!wanted.has(pixel.userId)) continue;
            const [px, py] = pixelKey.split(",").map(Number);
            const globalX = tileX * 1000 + px;
            const globalY = tileY * 1000 + py;
            if (globalX < x0 || globalX > x1 || globalY < y0 || globalY > y1) continue;
            if (count === AREA_PIXELS_CAP) {
              truncated = true;
              break scan;
            }
            let xy = byUser.get(pixel.userId);
            if (!xy) byUser.set(pixel.userId, (xy = []));
            xy.push(globalX - x0, globalY - y0);
            count++;
          }
        }
      }
      return { painters: [...byUser.entries()].map(([userId, xy]) => ({ userId, xy })), count, truncated };
    },

    wipeUserPixels: async (userId) => {
      await delay();
      const staff = requireStaff();
      // Server routes/moderator.ts /moderator/pixels/wipe-user: moderators
      // wipe players only; a staff target needs an admin.
      if (!Number.isInteger(userId) || userId <= 0) {
        throw new ApiError(400, "Bad Request", { error: "Bad Request", status: 400 });
      }
      const target = db.users.find((u) => u.id === userId);
      if (!target) throw new ApiError(404, "User not found", { error: "User not found", status: 404 });
      if (!mayActOn(staff, target)) {
        throw new ApiError(403, "Only admins can wipe staff pixels", { error: "Only admins can wipe staff pixels", status: 403 });
      }
      const binned: MockBinnedPixel[] = [];
      const tiles = new Set<string>();
      for (const [tileKey, tile] of Object.entries(db.pixelsByTile)) {
        for (const [pixelKey, pixel] of Object.entries(tile)) {
          if (pixel.userId !== userId) continue;
          binned.push({ tileKey, pixelKey, pixel });
          tiles.add(tileKey);
          delete tile[pixelKey];
        }
        if (Object.keys(tile).length === 0) delete db.pixelsByTile[tileKey];
      }
      const batchId = pushBinBatch(staff.id, "user-wipe", binned);
      addAudit(staff, "pixel.user-wipe", "user", userId, `${binned.length} pixels binned`);
      saveDB();
      bumpPixelsVersion();
      return { deleted: binned.length, batchId, tiles: tiles.size };
    },

    getPixelDeletions: async (userId) => {
      await delay();
      requireStaff();
      // Server services/pixel-moderation.ts listDeletionBatches: the top 3
      // painters by count, how many painters, and the bounds at wipe time.
      const batches = pixelBin()
        .map((batch): PixelDeletionBatch => {
          const byOwner = new Map<number, number>();
          for (const { pixel } of batch.pixels) byOwner.set(pixel.userId, (byOwner.get(pixel.userId) ?? 0) + 1);
          const owners = [...byOwner.entries()]
            .map(([id, count]) => ({ id, count }))
            .sort((a, b) => b.count - a.count);
          const count = userId
            ? (owners.find((o) => o.id === userId)?.count ?? 0)
            : owners.reduce((sum, o) => sum + o.count, 0);
          return {
            batchId: batch.batchId,
            cause: batch.cause,
            count,
            deletedBy: batch.deletedBy,
            deletedByName: batch.deletedBy > 0 ? nameOf(batch.deletedBy) : null,
            deletedAt: batch.deletedAt,
            expiresAt: batch.expiresAt,
            owners: owners.slice(0, 3).map((o) => ({ id: o.id, name: nameOf(o.id), count: o.count })),
            ownerCount: owners.length,
            bbox: batch.bbox !== undefined ? batch.bbox : binnedBounds(batch.pixels),
          };
        })
        .filter((b) => b.count > 0)
        .sort((a, b) => b.deletedAt.localeCompare(a.deletedAt))
        .slice(0, 50);
      return { batches, appealDays: MOCK_APPEAL_DAYS };
    },

    getPixelOpProgress: async () => {
      await delay();
      // Mock operations complete instantly — always report done.
      return { done: 1, total: 1, finished: true };
    },

    restorePixelBatch: async (batchId) => {
      await delay();
      requireStaff();
      const bin = pixelBin();
      const index = bin.findIndex((b) => b.batchId === batchId);
      if (index === -1) {
        throw new ApiError(404, "Batch not found", { error: "Batch not found", status: 404 });
      }
      const batch = bin[index];
      if (batch.cause === "template-restore") {
        // Undo of a restore from a template: the pixels it wrote that still stand go first.
        for (const tile of Object.values(db.pixelsByTile)) {
          for (const [key, pixel] of Object.entries(tile)) {
            if (pixel.userId === batch.deletedBy && pixel.paintedAt === batch.deletedAt) delete tile[key];
          }
        }
      }
      const result = restoreBinned(batch.pixels);
      bin.splice(index, 1);
      saveDB();
      bumpPixelsVersion();
      return result;
    },

    restoreUserPixels: async (userId) => {
      await delay();
      requireStaff();
      const bin = pixelBin();
      const mine: MockBinnedPixel[] = [];
      for (const batch of bin) {
        if (batch.cause !== "ban" && batch.cause !== "user-wipe") continue;
        const keep: MockBinnedPixel[] = [];
        for (const p of batch.pixels) {
          (p.pixel.userId === userId ? mine : keep).push(p);
        }
        batch.pixels = keep;
      }
      for (let i = bin.length - 1; i >= 0; i--) {
        if (bin[i].pixels.length === 0) bin.splice(i, 1);
      }
      const result = restoreBinned(mine);
      saveDB();
      bumpPixelsVersion();
      return result;
    },

    /* Group D: profiles, friends, showcase, streak, wrap-up, report status (mock-social.ts). */
    ...createSocialMock(socialWorld()),

    /* Group B: past events, event leaderboards, template polls (mock-events-extra.ts). */
    ...createEventsExtraMock(eventsExtraWorld()),

    /* Group F: link form, link requests of the admin area (mock-link-form.ts). */
    ...createLinkFormMock(linkWorld()),
  };
}

/* ------------------------------------------------------------------ */
/* Remaining helpers                                                 */
/* ------------------------------------------------------------------ */

function appealEligibility(user: MockUser) {
  // One appeal per suspension (approximation of the backend rule — the
  // mock doesn't track when a suspension began, so a rejected appeal
  // blocks until the next mock reset; approved ones never block).
  const suspended = user.banned || isTimedOut(user);
  const myAppeals = db.appeals.filter((a) => a.userId === user.id);
  const pending = myAppeals.find((a) => a.status === "pending");
  const latest = myAppeals
    .slice()
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const blocked = latest?.status === "pending" || latest?.status === "rejected";
  return {
    canAppeal: suspended && !blocked,
    reason: !suspended
      ? "Your account is not suspended."
      : pending
        ? "You already have a pending appeal."
        : latest?.status === "rejected"
          ? "Your appeal for this suspension was rejected. That decision is final — you get one appeal per suspension."
          : undefined,
    lastAppealAt: latest?.createdAt,
  };
}

function tilePixelCenterLngLat(tileX: number, tileY: number, x: number, y: number) {
  // Server convention: pixel center = tileX*1000 + x + 0.5.
  const globalX = tileX * 1000 + x + 0.5;
  const globalY = tileY * 1000 + y + 0.5;
  const lng = (globalX / 2_048_000) * 360 - 180;
  const lat =
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * globalY) / 2_048_000))) * 180) / Math.PI;
  return { lng, lat };
}

function countryCodeToId(code: string): number {
  return COUNTRIES.find((c) => c.code === code)?.id ?? 0;
}

/** Server services/account-security.ts isValidEmail. */
function isValidEmail(email: string): boolean {
  return email.length <= 320 && /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/.test(email);
}

/** Server services/account-security.ts normalizeEmail (what the email hash sees). */
function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** The account that already holds this address, if any. */
function emailOwner(email: string): MockUser | undefined {
  const wanted = normalizeEmail(email);
  return db.users.find((u) => !!u.email && normalizeEmail(u.email) === wanted);
}

/** Server services/user.ts: banned accounts keep their picture (audit X-18). */
function assertMayChangePicture(user: MockUser) {
  if (user.banned) {
    throw new ApiError(403, "Suspended accounts cannot change their picture", {
      error: "Suspended accounts cannot change their picture",
      status: 403,
    });
  }
}

/** Server routes/moderator.ts profile tools: a staff member's profile needs an admin. */
function assertMayModerateProfile(actor: MockUser, target: MockUser) {
  if (!mayActOn(actor, target)) {
    throw new ApiError(403, "Only admins can moderate staff profiles", {
      error: "Only admins can moderate staff profiles",
      status: 403,
    });
  }
}

/**
 * The ticket that caused a suspension: the newest ban or timeout resolution
 * against the user (server routes/appeal.ts serializeAppeals).
 */
function appealTicket(userId: number): NonNullable<Appeal["ticket"]> | null {
  const resolvedAt = (t: MockTicket) => t.resolvedAt ?? t.createdAt;
  const ticket = db.tickets
    .filter((t) => t.reportedUserId === userId && (t.resolution === "ban" || t.resolution === "timeout"))
    .sort((a, b) => resolvedAt(b).localeCompare(resolvedAt(a)))[0];
  if (!ticket) return null;
  return {
    id: ticket.id,
    reason: ticket.reason,
    resolution: ticket.resolution!,
    moderatorName: ticket.resolvedById != null ? nameOf(ticket.resolvedById) : null,
    resolvedAt: resolvedAt(ticket),
    latitude: ticket.latitude,
    longitude: ticket.longitude,
    zoom: ticket.zoom,
  };
}

/** Server services/game-event.ts validateEventTiles: 1..100 tiles, duplicates dropped. */
function validEventTiles(raw: unknown): Array<{ x: number; y: number }> | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 100) return null;
  const seen = new Set<string>();
  const tiles: Array<{ x: number; y: number }> = [];
  for (const entry of raw) {
    const x = Number((entry as { x?: unknown } | null)?.x);
    const y = Number((entry as { y?: unknown } | null)?.y);
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= 2048 || y >= 2048) return null;
    const key = `${x},${y}`;
    if (seen.has(key)) continue;
    seen.add(key);
    tiles.push({ x, y });
  }
  return tiles;
}

/** Geographic centre of a tile set (server routes/game-event.ts tilesCenter). */
function tilesCenter(tiles: Array<{ x: number; y: number }>): { lat: number; lng: number } {
  const worldPixels = 2048 * 1000;
  const minX = Math.min(...tiles.map((t) => t.x));
  const maxX = Math.max(...tiles.map((t) => t.x));
  const minY = Math.min(...tiles.map((t) => t.y));
  const maxY = Math.max(...tiles.map((t) => t.y));
  const gx = ((minX + maxX + 1) / 2) * 1000;
  const gy = ((minY + maxY + 1) / 2) * 1000;
  const lng = (gx / worldPixels) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * gy) / worldPixels))) * 180) / Math.PI;
  return { lat, lng };
}

/** The server renders notification text as Markdown with raw HTML off. */
function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);
}

/** `{ chat }` for the report of an alliance chat message, as the server's staff lists send it. */
function chatField(ticket: MockTicket): { chat?: ChatReportContext } {
  const chat = ticket.chatReport ? chatReportContext(ticket.notes) : null;
  return chat ? { chat } : {};
}

function createTicketFromReport(
  req: ReportUserRequest,
  resolution: TicketResolution | null,
  options: { playerLimits?: boolean } = {},
): MockTicket {
  // Checks, order and texts of server routes/report-user.ts makeTicket; the
  // player limits (audit X-10) come from services/ticket.ts.
  const coordinates = [req.latitude, req.longitude, req.zoom];
  if (
    !req.reportedUserId ||
    !Number.isInteger(req.reportedUserId) ||
    coordinates.some((v) => typeof v !== "number" || Number.isNaN(v)) ||
    !req.reason
  ) {
    throw new ApiError(400, "Parameters missing", { error: "Parameters missing", status: 400 });
  }
  if (req.reportedUserId < 0) {
    throw new ApiError(400, "You cannot report a user id with a negative integer.", {
      error: "You cannot report a user id with a negative integer.",
      status: 400,
    });
  }
  if (typeof req.notes !== "string" || req.notes.length < 5) {
    throw new ApiError(400, "Note must be at least 5 characters", { error: "Note must be at least 5 characters", status: 400 });
  }
  if (req.notes.length > 2000) {
    throw new ApiError(400, "Note must be at most 2000 characters", { error: "Note must be at most 2000 characters", status: 400 });
  }
  if (!(req.image instanceof Blob)) {
    throw new ApiError(400, "Image is required", { error: "Image is required", status: 400 });
  }
  if (!isBanReason(req.reason)) {
    throw new ApiError(400, "Invalid ban reason", { error: "Invalid ban reason", status: 400 });
  }
  const reporterId = currentUser().id;
  if (options.playerLimits) {
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
    const lastHour = db.tickets.filter((t) => t.reporterId === reporterId && t.createdAt >= hourAgo).length;
    if (lastHour >= 10) {
      throw new ApiError(429, "Too many reports. Please try again later.", {
        error: "Too many reports. Please try again later.",
        status: 429,
      });
    }
    if (db.tickets.some((t) => t.reporterId === reporterId && t.reportedUserId === req.reportedUserId && t.resolution === null)) {
      throw new ApiError(409, "You already have an open report about this player", {
        error: "You already have an open report about this player",
        status: 409,
      });
    }
  }
  if (req.image.size === 0) {
    throw new ApiError(400, "The image could not be read", { error: "The image could not be read", status: 400 });
  }
  // The server has no such check (the insert fails); the mock answers 404.
  if (!db.users.some((u) => u.id === req.reportedUserId)) {
    throw new ApiError(404, "User not found", { error: "User not found", status: 404 });
  }
  const ticket: MockTicket = {
    id: uuid(),
    reporterId,
    reportedUserId: req.reportedUserId,
    latitude: req.latitude,
    longitude: req.longitude,
    zoom: req.zoom,
    reason: req.reason,
    notes: req.notes,
    image: "", // mock drops uploaded evidence images (localStorage budget)
    resolution,
    assignedReason: null,
    resolvedById: null,
    severe: false,
    createdAt: new Date().toISOString(),
  };
  db.tickets.unshift(ticket);
  saveDB();
  return ticket;
}

/** Dev accounts the mock treats as sharing one address (it stores no addresses). */
const MOCK_SAME_IP_GROUP = ["demo", "griefer", "timeout"];

function mockSameIp(user: MockUser): MockUser[] {
  if (!MOCK_SAME_IP_GROUP.includes(user.username)) return [];
  return db.users
    .filter((other) => other.id !== user.id && MOCK_SAME_IP_GROUP.includes(other.username))
    .sort((a, b) => b.pixelsPainted - a.pixelsPainted || a.id - b.id);
}

function toAdminUserDetail(user: MockUser): AdminUserDetail {
  const alliance = user.allianceId != null ? db.alliances.find((a) => a.id === user.allianceId) : undefined;
  return {
    userId: user.id,
    id: user.id,
    name: user.nickname || user.username,
    login_name: user.username,
    email_verified: Boolean(user.email) && user.emailVerified === true,
    droplets: user.droplets,
    picture: user.picture,
    role: user.role,
    timeout_until: user.timeoutUntil,
    ban_reason: user.banned ? user.suspensionReason : null,
    reported_times: db.tickets.filter((t) => t.reportedUserId === user.id).length,
    timeouts_count: db.tickets.filter((t) => t.reportedUserId === user.id && t.resolution === "timeout").length,
    same_ip_accounts: mockSameIp(user).length,
    alliance_id: user.allianceId,
    alliance_name: alliance?.name,
    pixels_painted: user.pixelsPainted,
    phone_validated: false,
    ...(mockFormLinked(linkWorld(), user.id) ? { form_linked: true } : {}),
    vpn_allowed: user.vpnAllowed ?? false,
    discord: user.discord,
  };
}

/** GET /admin/tickets and /admin/closed-*: grouped by reported user (server routes/admin.ts). */
function toAdminTickets(tickets: MockTicket[]) {
  const byReported = new Map<number, MockTicket[]>();
  for (const t of [...tickets].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    const list = byReported.get(t.reportedUserId) ?? [];
    list.push(t);
    byReported.set(t.reportedUserId, list);
  }
  return {
    tickets: [...byReported.entries()].map(([reportedUserId, list]) => {
      const reported = db.users.find((u) => u.id === reportedUserId);
      return {
        id: reportedUserId,
        reportedUser: reported
          ? {
              id: reported.id,
              name: displayName(reported),
              discord: reported.discord ?? "",
              country: reported.country,
              banned: reported.banned,
            }
          : null,
        createdAt: list[0].createdAt,
        reports: list.map((t) => ({
          id: t.id,
          latitude: t.latitude,
          longitude: t.longitude,
          zoom: t.zoom,
          reason: t.reason,
          notes: t.notes,
          image: t.image,
          createdAt: t.createdAt,
        })),
      };
    }),
    status: 200 as const,
  };
}

/**
 * Roles whose resolutions count in the closed-ticket stats. The server's
 * current rule (routes/admin.ts, closed-tickets with start/end): role
 * "moderator" only.
 */
const STATS_RESOLVER_ROLES: readonly string[] = ["moderator"];

/** Per-resolver stats for tickets created inside [start, end + 1 day) (server routes/admin.ts). */
function moderatorStats(closed: MockTicket[], range: { start: string; end: string }) {
  const from = new Date(range.start).getTime();
  const to = new Date(range.end).getTime() + 86_400_000;
  if (Number.isNaN(from) || Number.isNaN(to)) {
    throw new ApiError(400, "Invalid date range", { error: "Invalid date range", status: 400 });
  }
  const inRange = closed.filter((t) => {
    const created = new Date(t.createdAt).getTime();
    return created >= from && created < to;
  });
  const items = db.users
    .filter((u) => STATS_RESOLVER_ROLES.includes(u.role))
    .map((moderator) => {
      const list = inRange.filter((t) => t.resolvedById === moderator.id);
      const total = list.length;
      const ban = list.filter((t) => t.resolution === "ban").length;
      const timeout = list.filter((t) => t.resolution === "timeout").length;
      const ignored = list.filter((t) => t.resolution === "ignore").length;
      return {
        user: { id: moderator.id, name: displayName(moderator), role: moderator.role },
        total,
        ban,
        ignored,
        timeout,
        suspensionRate: total > 0 ? (ban + timeout) / total : 0,
      };
    })
    .filter((item) => item.total > 0);
  return { items };
}

/** Open tickets per reason, keyed like the server's count routes. */
function openCountsByReason() {
  const open = db.tickets.filter((t) => t.resolution === null);
  const counts = {
    doxxing: 0,
    inappropriate_content: 0,
    hate_speech: 0,
    bot: 0,
    other: 0,
    griefing: 0,
  };
  for (const t of open) {
    const key = t.reason.replace(/-/g, "_");
    if (key in counts) counts[key as keyof typeof counts] += 1;
  }
  return { counts, total: open.length };
}

/* ------------------------------------------------------------------ */
/* Dev-only stress datasets (break-ui)                                */
/* ------------------------------------------------------------------ */

/**
 * Dev only: `?latency=1500` makes every mock answer take that long (kept for
 * the browser tab), so a screen can be watched while its data arrives.
 * `?latency=0` goes back to the usual 60 to 220 ms.
 */
function readLatency(): [number, number] {
  const usual: [number, number] = [60, 220];
  if (!import.meta.env.DEV) return usual;
  try {
    const KEY = "openplace:mock:latency";
    const fromUrl = new URLSearchParams(window.location.search).get("latency");
    if (fromUrl != null) window.sessionStorage.setItem(KEY, fromUrl);
    const ms = Number(window.sessionStorage.getItem(KEY) ?? "");
    if (Number.isFinite(ms) && ms > 0) return [Math.min(ms, 10_000), Math.min(ms, 10_000)];
  } catch {
    /* storage blocked */
  }
  return usual;
}

/**
 * Dev-only stress values for the alliance screens. Functions, not constants:
 * the world is seeded while this module is still being read.
 */
function stressSvg(w: number, h: number): string {
  return `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ed1c24"/><stop offset=".5" stop-color="#f9dd3b"/><stop offset="1" stop-color="#28509e"/></linearGradient></defs><rect width="${w}" height="${h}" fill="url(#g)"/><circle cx="${w / 2}" cy="${h / 2}" r="${Math.min(w, h) / 2}" fill="#fff"/></svg>`,
  )}`;
}
/** An image address that never loads. */
function stressBrokenImage(): string {
  return "https://example.invalid/alliance-image-that-is-gone.png";
}
/** Long, one letter, emoji, right-to-left, CJK, widest glyphs, markup. */
function stressNames(): string[] {
  return [
    "Aleksandra Wiśniewska-Kowalczyk",
    "J",
    "👩‍👩‍👧‍👦🏳️‍🌈 Zoë",
    "محمد عبد الرحمن الفلاني",
    "東京都渋谷区ピクセル画家連合会長様",
    "WWWWMMMMWWWWMMMM",
    "Nguyễn Thị Ánh Tuyết",
    "<b>bold</b> &amp; O'Neil",
    "x_xX_ModeratorRaven_Xx_x",
    "Donaudampfschifffahrtsgesellschaft",
  ];
}

/** 192 custom colours (ids 64 to 255): the palette is full. Names up to the 32 of the owner form. */
function stressPalette(): PaletteEntry[] {
  const special: Record<number, string> = {
    64: "J",
    65: "🦊🌈 Fuchsrot ✨",
    66: "東京の夜空ミッドナイトブルー",
    67: "أزرق سماوي فاتح",
    68: "W".repeat(32),
    69: "Đặng Thị Ngọc Hân's Lục Bảo",
  };
  const bases = ["Donaudampfschifffahrtsblau Nr.", "Northwind Holdings Signature No.", "Wiśniewska-Kowalczyk Memorial", "Świętokrzyskie Autumn Harvest"];
  const taken = new Set(defaultPalette().map((color) => color.hex.toUpperCase()));
  const colors = defaultPalette();
  for (let id = 64; id <= MAX_COLOR_INDEX; id++) {
    let value = (Math.imul(id, 2654435761) >>> 8) & 0xffffff;
    let hex = `#${value.toString(16).padStart(6, "0").toUpperCase()}`;
    while (taken.has(hex)) {
      value = (value + 1) & 0xffffff;
      hex = `#${value.toString(16).padStart(6, "0").toUpperCase()}`;
    }
    taken.add(hex);
    const name = special[id] ?? `${bases[id % bases.length]} ${id}`.padEnd(32, "+").slice(0, 32);
    // One free colour in eight, one retired in nine; the prices are the two ends of the owner form.
    const paid = id % 8 !== 7;
    colors.push({ id, name, hex, paid, price: paid ? (id % 2 ? 1_000_000 : 1) : 0, enabled: id % 9 !== 4, custom: true });
  }
  return colors;
}

/** The server's ladder (backend services/badges.ts MILESTONES); the mock mirrors it. */
const MOCK_MILESTONES = [1_000, 10_000, 100_000, 500_000, 1_000_000, 2_500_000, 5_000_000, 10_000_000, 25_000_000, 50_000_000, 100_000_000];

/** Badge fields of one player card, as the server's badgeFields(). */
function mockBadges(db: MockDB, user: { id: number; pixelsPainted: number }): { milestone?: number; topPainter?: true } {
  let milestone: number | undefined;
  for (const step of MOCK_MILESTONES) if (user.pixelsPainted >= step) milestone = step;
  const top = db.users
    .filter((u) => u.role === "user" && u.pixelsPainted > 0)
    .sort((a, b) => b.pixelsPainted - a.pixelsPainted || a.id - b.id)[0];
  return { ...(milestone ? { milestone } : {}), ...(top?.id === user.id ? { topPainter: true as const } : {}) };
}

/** Server services/pixel-moderation.ts MAX_ROLLBACK_PIXELS. */
const MAX_ROLLBACK_PIXELS = 250_000;

type TemplateDecoder = (template: { image: string; w: number; h: number }) => Promise<Int16Array>;

/** Palette index per template pixel (-1: none). The browser decodes the image like the template tool. */
const browserTemplateDecoder: TemplateDecoder = async (template) => (await import("@/templates/raster")).quantizeTemplate(template);
let templateDecoder = browserTemplateDecoder;

/** Test hook: jsdom decodes no images, so a test gives the pixels itself (null: the browser's decoder again). */
export function setMockTemplateDecoder(decoder: TemplateDecoder | null) {
  templateDecoder = decoder ?? browserTemplateDecoder;
}

/**
 * Restore from template (server services/template-restore.ts): the caller's
 * own template against the mock canvas. `writes` are the pixels to repaint;
 * pixels of staff the caller may not act on stay.
 */
async function templateRestorePlan(
  staff: MockUser, templateId: number,
): Promise<{ template: MockTemplate; preview: TemplateRestorePreview; writes: Array<{ tileKey: string; pixelKey: string; colorId: number }> }> {
  const template = templatesOf(staff).find((entry) => entry.id === templateId);
  if (!template) throw new ApiError(404, "Template not found", { error: "Template not found", status: 404 });
  const refuse = (error: string) => new ApiError(400, error, { error, status: 400 });
  if (template.gx + template.w > 2_048_000) throw refuse("This template crosses the edge of the map");
  if (template.w !== template.naturalW || template.h !== template.naturalH) {
    throw refuse("Only a template at the size of its picture, with at least one pixel, can be restored");
  }
  let indices: Int16Array;
  try {
    indices = await templateDecoder(template);
  } catch {
    throw refuse("The template picture could not be read");
  }
  const writes: Array<{ tileKey: string; pixelKey: string; colorId: number }> = [];
  let total = 0;
  let wrong = 0;
  let missing = 0;
  let kept = 0;
  for (let p = 0; p < indices.length; p++) {
    const colorId = indices[p]!;
    if (colorId <= 0) continue;
    total++;
    const gx: number = template.gx + (p % template.w);
    const gy: number = template.gy + Math.floor(p / template.w);
    const tileKey = `${Math.floor(gx / 1000)},${Math.floor(gy / 1000)}`;
    const pixelKey = `${gx % 1000},${gy % 1000}`;
    const pixel = db.pixelsByTile[tileKey]?.[pixelKey];
    if (pixel?.colorId === colorId) continue;
    const painter = pixel && pixel.userId !== staff.id ? db.users.find((user) => user.id === pixel.userId) : undefined;
    if (painter && !mayActOn(staff, painter)) {
      kept++;
      continue;
    }
    if (pixel && pixel.colorId !== 0) wrong++;
    else missing++;
    writes.push({ tileKey, pixelKey, colorId });
  }
  if (total === 0) throw refuse("Only a template at the size of its picture, with at least one pixel, can be restored");
  const toRestore = wrong + missing;
  return { template, preview: { total, wrong, missing, toRestore, kept, cap: MAX_ROLLBACK_PIXELS, overCap: toRestore > MAX_ROLLBACK_PIXELS }, writes };
}

/** The live pixels an area rollback takes: painted in the window, in the box, by the player when given. */
function rollbackSelection(
  admin: MockUser, x0: number, y0: number, x1: number, y1: number, from: string, to: string, userId?: number,
): { hits: MockBinnedPixel[]; kept: number } {
  refuseOversizedArea(x0, y0, x1, y1);
  const start = Date.parse(from);
  const end = Date.parse(to);
  if (Number.isNaN(start) || Number.isNaN(end) || start >= end) {
    throw new ApiError(400, "Bad time window", { error: "Bad time window", status: 400 });
  }
  const protectedPainter = (id: number) => {
    const painter = db.users.find((u) => u.id === id);
    return !!painter && !mayActOn(admin, painter);
  };
  if (userId !== undefined && protectedPainter(userId)) {
    throw new ApiError(403, "Forbidden", { error: "Forbidden", status: 403 });
  }
  const hits: MockBinnedPixel[] = [];
  let kept = 0;
  for (let tileX = Math.floor(x0 / 1000); tileX <= Math.floor(x1 / 1000); tileX++) {
    for (let tileY = Math.floor(y0 / 1000); tileY <= Math.floor(y1 / 1000); tileY++) {
      const tileKey = `${tileX},${tileY}`;
      const tile = db.pixelsByTile[tileKey];
      if (!tile) continue;
      for (const pixelKey of Object.keys(tile)) {
        const pixel = tile[pixelKey];
        const [px, py] = pixelKey.split(",").map(Number);
        const gx = tileX * 1000 + px;
        const gy = tileY * 1000 + py;
        const at = Date.parse(pixel.paintedAt);
        if (gx < x0 || gx > x1 || gy < y0 || gy > y1 || at < start || at > end) continue;
        if (userId !== undefined && pixel.userId !== userId) continue;
        if (protectedPainter(pixel.userId)) kept++;
        else hits.push({ tileKey, pixelKey, pixel });
      }
    }
  }
  return { hits, kept };
}

/**
 * Made-up uptime for the status page: about 40 days of history that began at
 * 09:00 UTC (a partial first day), a 35-minute and a 2-hour outage, and one
 * single missed check. Same maths as the server (services/uptime.ts).
 */
function mockStatusSummary(): StatusSummary {
  const SLOT = 300_000;
  const PER_DAY = 288;
  const now = Date.now();
  const current = Math.floor(now / SLOT);
  const today = Math.floor(current / PER_DAY);
  const since = DATASET === "empty" ? null : DATASET === "one" ? current - 1 : (today - 40) * PER_DAY + 108;
  // [first missing slot, slots missing]
  const gaps: Array<[number, number]> =
    DATASET === "empty" || DATASET === "one"
      ? []
      : [
          [(today - 3) * PER_DAY + 190, 7],
          [(today - 9) * PER_DAY + 61, 1],
          [(today - 17) * PER_DAY + 30, 24],
        ];
  const missing = new Set(gaps.flatMap(([from, length]) => Array.from({ length }, (_, i) => from + i)));
  const count = (from: number, to: number) => {
    const start = Math.max(from, since ?? current);
    const end = Math.min(to, current);
    let seen = 0;
    for (let slot = start; slot < end; slot++) if (!missing.has(slot)) seen++;
    return { expected: Math.max(0, end - start), seen };
  };
  const percent = (days: number) => {
    const window = count(current - days * PER_DAY, current);
    return window.expected === 0 ? null : Math.round((window.seen / window.expected) * 1_000_000) / 10_000;
  };
  const iso = (slot: number) => new Date(slot * SLOT).toISOString();
  return {
    now: new Date(now).toISOString(),
    since: since === null ? null : iso(since),
    state: DATASET === "worst" ? "degraded" : "operational",
    uptime: { day: percent(1), week: percent(7), month: percent(30), quarter: percent(90) },
    days: Array.from({ length: 90 }, (_, i) => {
      const day = today - 89 + i;
      return { date: iso(day * PER_DAY).slice(0, 10), ...count(day * PER_DAY, (day + 1) * PER_DAY) };
    }),
    incidents: gaps
      .filter(([, length]) => length >= 2)
      .map(([from, length]) => ({ from: iso(from), to: iso(from + length), minutes: length * 5 })),
    lastSnapshotAt: since === null ? null : iso(Math.floor(current / 72) * 72),
  };
}

/** Made-up activity for the staff activity page: steady growth, a weekly and a daily wave. */
function mockActivity(): AdminActivity {
  const HOUR = 3_600_000;
  const now = Date.now();
  const thisHour = Math.floor(now / HOUR) * HOUR;
  const today = Math.floor(now / (24 * HOUR)) * 24 * HOUR;
  const empty: AdminActivity = { generatedAt: new Date(now).toISOString(), days: [], hours: [], online: [], onlineNow: { players: 0, streams: 0 } };
  if (DATASET === "empty") return empty;
  const scale = DATASET === "worst" ? 40_000 : 1;
  const wave = (n: number) => 0.5 + 0.5 * Math.sin(n);
  const dayCount = DATASET === "one" ? 1 : DATASET === "huge" ? 1_284 : 220;
  const hourCount = DATASET === "one" ? 1 : 30 * 24;
  const days = Array.from({ length: dayCount }, (_, i) => {
    const age = dayCount - 1 - i;
    const painters = Math.round(scale * (40 + i * 1.5 + 60 * wave(i * 0.9) + (i % 7 >= 5 ? 80 : 0)));
    return { date: new Date(today - age * 24 * HOUR).toISOString().slice(0, 10), painters, pixels: painters * 730 };
  }).filter((_, i) => DATASET === "one" || i % 53 !== 17);
  const hours = Array.from({ length: hourCount }, (_, i) => {
    const at = thisHour - (hourCount - 1 - i) * HOUR;
    const painters = Math.round(scale * (4 + 30 * wave((new Date(at).getUTCHours() / 24) * 2 * Math.PI - 2) + 6 * wave(i * 1.7)));
    return { hour: new Date(at).toISOString(), painters, pixels: painters * 95 };
  });
  const online = hours.map((h, i) => ({ hour: h.hour, players: Math.round(h.painters * 1.6 + 2 * wave(i)), streams: Math.round(h.painters * 2.1) }));
  return { ...empty, days, hours, online, onlineNow: { players: online.at(-1)!.players, streams: online.at(-1)!.streams } };
}

/** Reshapes the seeded world for the chosen dataset. "demo" returns it untouched. */
function applyDataset(seed: MockDB): MockDB {
  if (DATASET === "demo") return seed;
  seed.currentUserId = 1;
  seed.gameEvents = stressGameEvents(DATASET);
  const user = (id: number) => seed.users.find((u) => u.id === id)!;

  if (DATASET === "worst") {
    // Names: backend caps nicknames at 16, the admin "set name" input at 32.
    Object.assign(user(1), {
      nickname: "Aleksandra Wiśniewska-Kowalczyk", // 31, admin-set
      discord: "bartholomew.fitzgerald_northwind", // 32
      email: "bartholomew.fitzgerald@northwind-industries-holdings.example.com",
      emailVerified: false,
      droplets: 2_147_483_647,
      pixelsPainted: 1_284_000_921,
      maxCharges: 9_999,
      currentCharges: 9_999,
      favoriteLocations: [
        { id: 1, name: "Llanfairpwllgwyngyllgogerychwyrndrobwllllantysiliogogogoch (HQ)", latitude: 53.2213, longitude: -4.2 },
        { id: 2, name: "J", latitude: 40.7143, longitude: -74.006 },
        { id: 3, name: "東京都渋谷区のピクセルアート共同制作プロジェクト本部（第二会場）", latitude: 35.66, longitude: 139.7 },
      ],
    });
    Object.assign(user(2), { nickname: "J", droplets: 1, pixelsPainted: 1 });
    Object.assign(user(3), { nickname: null, username: "x_xX_ModeratorRaven_Xx_x" });
    Object.assign(user(4), { nickname: "WWWWMMMMWWWWMMMM", pixelsPainted: 987_654_321 }); // 16 widest glyphs
    Object.assign(user(5), { nickname: "محمد عبد الرحمن الفلاني" });
    Object.assign(user(6), { nickname: "東京都渋谷区ピクセル画家連合会長様", pixelsPainted: 999_999_999 });
    Object.assign(user(7), { nickname: "👩‍👩‍👧‍👦🏳️‍🌈 Zoë", picture: "https://example.invalid/broken-avatar.png" });
    Object.assign(user(8), { nickname: "Nguyễn Thị Ánh Tuyết" });
    Object.assign(user(9), { nickname: "<b>bold</b> &amp; O'Neil" });
    Object.assign(user(10), { nickname: "Donaudampfschifffahrtsgesellschaft" });
    Object.assign(seed.alliances[0], {
      name: "Wiśniewski&Synowie", // near the 16 limit
      description: (LONG_NOTE + "Wir sind die Donaudampfschifffahrtsgesellschaftskapitäne. ").repeat(2).slice(0, 500),
      pixelsPainted: 2_147_483_647,
    });
    Object.assign(seed.alliances[1], { name: "WWWWWWWWWWWWWWWW", description: "", pixelsPainted: 1 });
    // Alliance dialog: every worst name in one member list, two removed players.
    for (const id of [4, 5, 6, 7, 8]) {
      Object.assign(user(id), { allianceId: 1, allianceRole: id === 6 ? "admin" : "member", allianceJoinedAt: iso(10) });
    }
    for (const id of [9, 10]) Object.assign(user(id), { allianceId: null, allianceRole: "member" });
    seed.alliances[0].bannedUserIds = [9, 10];
    // Treasury, goals, images, headquarters and custom colours.
    const kinds = ["donate", "donate", "banner", "avatar", "hq-move", "hq-show"] as const;
    const ages = [0, 0, 1, 12, 330, 1100];
    const names = stressNames();
    Object.assign(seed.alliances[0], {
      name: "Wiśniewska-Kowalczyk & Synowie🦊", // 32: the admin rename form's limit (players get 16)
      treasury: 2_000_000_000, // server cap
      treasuryLog: Array.from({ length: 50 }, (_, i) => {
        const kind = kinds[i % kinds.length]!;
        const gift = kind === "donate";
        return {
          id: 50 - i,
          userId: 1 + (i % 8),
          name: names[i % names.length]!,
          kind,
          amount: i === 0 ? 2_000_000_000 : i === 1 ? 1 : gift ? 1_284 * (i + 1) : -(kind === "avatar" || kind === "hq-move" ? 5_000 : 10_000),
          createdAt: iso(ages[i % ages.length]! + Math.floor(i / 6), i),
        };
      }),
      hqPublic: true,
      avatar: { hash: "stress-broken-avatar", image: stressBrokenImage() },
      banner: { hash: "stress-tall-banner", image: stressSvg(200, 4000) },
    });
    Object.assign(seed.alliances[1], { banner: { hash: "stress-broken-banner", image: stressBrokenImage() }, avatar: null });
    // Twelve public headquarters within a few streets of the first one.
    const hqNames = ["J", "Donaudampfschifffahrtsgesellschaft", "👩‍👩‍👧‍👦🏳️‍🌈 Zoë", "محمد عبد الرحمن", "東京都渋谷区ピクセル画家連合", "Ólafur", "dana", "Nguyễn Thị Ánh", "<b>bold</b>", "Owls II", "Owls III", "Owls IV"];
    hqNames.forEach((name, i) => {
      seed.alliances.push({
        id: 3 + i,
        name: i === 1 ? "Donaudampfschifffahrtsgesellsch." : name, // 32
        description: "",
        hqLatitude: 52.52 + ((i % 4) - 1.5) * 0.0004,
        hqLongitude: 13.405 + (Math.floor(i / 4) - 1) * 0.0007,
        hqPublic: true,
        pixelsPainted: i,
        invites: [],
        bannedUserIds: [],
        avatar: i % 3 === 0 ? { hash: `stress-hq-${i}`, image: stressSvg(4000, 200) } : i % 3 === 1 ? { hash: `stress-hq-${i}`, image: stressBrokenImage() } : null,
        createdAt: iso(30 - i),
        updatedAt: iso(1),
      });
    });
    // Exactly ten members and five of them active: two goals sit at exactly their goal.
    ["Ólafur Darri Ólafsson", "dana", "Seán O'Brien-Ó Súilleabháin"].forEach((nickname, i) => {
      seed.users.push(seedUser({ id: 12 + i, username: `stress${12 + i}`, nickname, country: "IS", allianceId: 1, pixelsPainted: i }));
    });
    seed.nextIds.user = 15;
    for (const member of seed.users) member.paintDays = {};
    // Today's mission is at exactly its goal, with one pixel of mine (under the minimum).
    seedPaintDay(user(1), 0, 1);
    seedPaintDay(user(2), 0, 1_999);
    for (const id of [4, 5, 6]) seedPaintDay(user(id), 1, 4_000);
    seed.allianceClaims = [{ userId: 1, key: "pixels-100k", period: "" }];
    seed.palette = stressPalette();
    user(1).ownedColors = [64, 66, 68, 255];
    seed.tickets[0].notes = LONG_NOTE.repeat(6).slice(0, 2000); // report limit: 2000
    seed.tickets[1].notes = "Hi";
    seed.tickets[2].notes = LONG_URL;
    for (let i = 0; i < 11; i++) {
      seed.tickets.push({
        ...seed.tickets[0],
        id: `tkt-w${String(i).padStart(3, "0")}-0000-4000-8000-00000000000${i % 10}`,
        reporterId: 5 + (i % 6),
        notes: i % 2 ? LONG_NOTE : "bad",
        severe: i % 3 === 0,
        createdAt: iso(i, i),
      });
    }
    seed.notifications.push(
      {
        id: 3, userId: 0, read: false, createdAt: iso(0, 1), type: "system", icon: "info",
        title: "Scheduled maintenance: Datenbankmigration und Wiederherstellung der Kachelübersicht am Samstag 05.12.2026 (02:00–06:00 UTC)".slice(0, 120),
        message: `<p>${(LONG_NOTE + " ").repeat(12).slice(0, 3900)}</p>`,
        sendingUser: { id: 1, name: "Aleksandra Wiśniewska-Kowalczyk" }, isSystem: true,
      },
      {
        id: 4, userId: 1, read: false, createdAt: iso(400), type: "report_feedback", icon: "report",
        title: "OK", message: "<p>.</p>", sendingUser: { id: -1, name: "System" }, isSystem: false,
      },
    );
    for (let i = 5; i < 135; i++) {
      seed.notifications.push({
        id: i, userId: 1, read: false, createdAt: iso(i), type: "report_feedback", icon: "report",
        title: "Update on your report", message: "<p>Resolved.</p>", sendingUser: { id: -1, name: "System" }, isSystem: false,
      });
    }
    seed.nextIds.notification = 200;
    seed.appeals[0].userName = "WWWWMMMMWWWWMMMM";
    seed.appeals[0].message = (LONG_NOTE + "Proszę o drugą szansę. ").repeat(6).slice(0, 2000); // appeal limit: 2000
    seed.auditLogs.push(
      { id: 4, actorId: 1, actorName: "Aleksandra Wiśniewska-Kowalczyk", actorRole: "admin", action: "user.set-profile-picture-moderation", targetType: "user", targetId: 2_147_483_647, notes: LONG_NOTE + LONG_URL, createdAt: iso(0, 1) },
    );
    seed.nextIds.audit = 5;
    seed.notes.push({ id: 2, authorId: 3, reportedUserId: 4, note: LONG_NOTE.repeat(3), createdAt: iso(0, 1) });
    seed.nextIds.note = 3;
    seed.banWaves[0].userIds = Array.from({ length: 1284 }, (_, i) => 1000 + i);
    seed.banWaves[0].createdByName = "Aleksandra Wiśniewska-Kowalczyk";
  }

  if (DATASET === "empty") {
    seed.users = seed.users.slice(0, 1);
    Object.assign(user(1), { nickname: null, discord: null, discordUserId: null, droplets: 0, pixelsPainted: 0, currentCharges: 0, allianceId: null, extraColorsBitmap: 0, ownedFlags: [], equippedFlag: 0, favoriteLocations: [] });
    seed.alliances = [];
    seed.tickets = [];
    seed.notifications = [];
    seed.appeals = [];
    seed.auditLogs = [];
    seed.banWaves = [];
    seed.notes = [];
    seed.pixelsByTile = {};
  }

  if (DATASET === "one") {
    seed.users = seed.users.filter((u) => u.id === 1 || u.id === 4);
    Object.assign(user(1), { droplets: 1, pixelsPainted: 1, maxCharges: 1, currentCharges: 1, ownedFlags: [82], extraColorsBitmap: 1, favoriteLocations: [{ id: 1, name: "Home", latitude: 52.52, longitude: 13.405 }] });
    seed.alliances = seed.alliances.slice(0, 1);
    seed.alliances[0].pixelsPainted = 1;
    // One member, one droplet, one entry, one custom colour; no headquarters, no images, every goal at 0.
    Object.assign(seed.alliances[0], {
      hqLatitude: null,
      hqLongitude: null,
      hqPublic: false,
      avatar: null,
      banner: null,
      treasury: 1,
      treasuryLog: [{ id: 1, userId: 1, name: "Site Admin", kind: "donate", amount: 1, createdAt: iso(0) }],
    });
    for (const member of seed.users) member.paintDays = {};
    seed.allianceClaims = [];
    seed.palette = [...defaultPalette(), { id: 64, name: "J", hex: "#12AB34", paid: true, price: 1, enabled: true, custom: true }];
    seed.tickets = [{ ...seed.tickets[0], reporterId: 1 }];
    seed.notifications = seed.notifications.slice(0, 1);
    seed.auditLogs = seed.auditLogs.slice(0, 1);
    seed.banWaves = [{ ...seed.banWaves[0], userIds: [4] }];
  }

  if (DATASET === "huge") {
    for (let id = 11; id <= 1284; id++) {
      seed.users.push(seedUser({ id, username: `player${id}`, nickname: id % 7 ? `Player ${id}` : null, country: ["US", "DE", "JP", "BR", "PL"][id % 5], pixelsPainted: (id * 7919) % 250_000, droplets: id * 13, allianceId: id <= 1010 ? 1 : id % 3 ? 2 : null }));
    }
    seed.nextIds.user = 1285;
    // A big alliance nobody gave to: the treasury list is empty.
    Object.assign(seed.alliances[0], { treasury: 0, treasuryLog: [] });
    for (let i = 0; i < 500; i++) {
      seed.tickets.push({ ...seed.tickets[i % 3], id: `tkt-h${String(i).padStart(4, "0")}-0000-4000-8000-000000000000`, reporterId: 11 + (i % 900), reportedUserId: 20 + (i % 120), resolution: null, createdAt: iso(i % 60, i % 24) });
    }
    for (let i = 0; i < 300; i++) {
      seed.notifications.push({ id: 10 + i, userId: 1, read: i % 4 === 0, createdAt: iso(i), type: "report_feedback", icon: "report", title: `Update on your report #${i + 1}`, message: "<p>Your report was resolved.</p>", sendingUser: { id: -1, name: "System" }, isSystem: false });
    }
    seed.nextIds.notification = 400;
    for (let i = 0; i < 2000; i++) {
      seed.auditLogs.push({ id: 4 + i, actorId: 1 + (i % 3) * 2, actorName: i % 2 ? "Mod Raven" : "Site Admin", actorRole: i % 2 ? "moderator" : "admin", action: i % 2 ? "ticket.timeout" : "user.ban", targetType: "user", targetId: 11 + i, notes: `Case ${i + 1}`, createdAt: iso(i % 90, i % 24) });
    }
    seed.nextIds.audit = 2004;
    for (let i = 0; i < 60; i++) {
      seed.appeals.push({ ...seed.appeals[0], id: `apl-h${i}`, userId: 20 + i, userName: `Player ${20 + i}`, createdAt: iso(i) });
    }
    seed.banWaves[0].userIds = Array.from({ length: 1000 }, (_, i) => 11 + i);
  }
  applyGalleryDataset(seed, seed.users, DATASET);
  return seed;
}

/** Dev-only dataset switch: plain chrome at the bottom centre, never in a real build. */
if (import.meta.env.DEV && import.meta.env.MODE !== "test" && typeof document !== "undefined") {
  const select = document.createElement("select");
  select.setAttribute("aria-label", "Mock dataset (dev only)");
  select.style.cssText =
    "position:fixed;left:50%;bottom:2px;transform:translateX(-50%);z-index:2147483647;font:11px system-ui;padding:1px 4px;border-radius:999px;border:1px solid #999;background:#eee;color:#111;opacity:.85";
  const labels: Record<MockDataset, string> = { demo: "Demo data", worst: "Worst case", empty: "Empty", one: "One", huge: "1,284 users" };
  for (const value of MOCK_DATASETS) select.add(new Option(labels[value], value, false, value === DATASET));
  // Not a dataset: forgets the saved world, so the chosen dataset is seeded again.
  const RESET = "reset";
  select.add(new Option("Reset mock data", RESET));
  select.addEventListener("change", () => {
    if (select.value === RESET) {
      dbDiscarded = true;
      flushDB();
      window.localStorage.removeItem(DB_KEY);
      window.location.reload();
      return;
    }
    window.localStorage.setItem(DATASET_KEY, select.value);
    const url = new URL(window.location.href);
    url.searchParams.set("data", select.value);
    window.location.replace(url);
  });
  document.body.append(select);
}

function mockBoost(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem("mock-boost") === "1";
  } catch {
    return false;
  }
}
