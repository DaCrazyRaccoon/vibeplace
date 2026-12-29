/**
 * Typed API contract for the openplace backend: the upstream routes and the
 * SPA patch (the backend's protocol.md and protocol-spa-patch.md).
 *
 * Field names match the server EXACTLY (including quirks); any view-model
 * cleanup must happen in a feature's own adapter, never by renaming here.
 * Payment, purchase-history, audit-log and ban-wave types are frontend
 * extensions: the backend has no such routes (the owner keeps them, audit
 * L-14).
 */
import { translate } from "@/i18n";

/* ------------------------------------------------------------------ */
/* Enums & shared primitives                                          */
/* ------------------------------------------------------------------ */

export type UserRole = "user" | "admin" | "owner" | "moderator" | "deleted";

export type BanReason =
  | "inappropriate-content"
  | "hate-speech"
  | "doxxing"
  | "bot"
  | "griefing"
  | "multi-accounting"
  | "copyright"
  | "other"
  | "ip-list";

export type TicketResolution = "ignore" | "timeout" | "ban";

export type ChargeBoost = "active" | "booster" | "special";

export type AllianceRole = "admin" | "member";

export type LeaderboardMode = "today" | "week" | "month" | "all-time";

/** Player-visible reason labels; the texts live in the dictionary (banReason.*). */
export const BAN_REASON_MESSAGES: Record<BanReason, string> = {
  "inappropriate-content": translate("banReason.inappropriate-content"),
  "hate-speech": translate("banReason.hate-speech"),
  doxxing: translate("banReason.doxxing"),
  bot: translate("banReason.bot"),
  griefing: translate("banReason.griefing"),
  "multi-accounting": translate("banReason.multi-accounting"),
  copyright: translate("banReason.copyright"),
  other: translate("banReason.other"),
  "ip-list": translate("banReason.ip-list"),
};

/* ------------------------------------------------------------------ */
/* Auth                                                               */
/* ------------------------------------------------------------------ */

export interface SuccessResponse {
  success: true;
}

/* ------------------------------------------------------------------ */
/* /me                                                                */
/* ------------------------------------------------------------------ */

export interface Charges {
  /** ms per 1 charge recharge. */
  cooldownMs: number;
  /** FLOAT — lazily recalculated server-side on read. */
  count: number;
  /** FLOAT. */
  max: number;
  /** null | "active"(15s) | "booster"(10s) | "special"(5s) cooldown. */
  boost: ChargeBoost | null;
  /** Why the recharge is faster than the account's own interval; absent on older servers. */
  boosts?: ChargeBoosts;
}

export interface ChargeBoosts {
  /** The account's own interval in ms, before the boosts. */
  baseMs: number;
  /** Percent off because few players are online; 0 = none. */
  quietPercent: number;
  /** Percent off from the daily streak; 0 = none. */
  streakPercent: number;
  streakDays: number;
  /** The streak rule: percent off per streak day, 0 = the server has no streak boost. */
  streakStepPercent: number;
  /** Streak days that count at most. */
  streakMaxDays: number;
}

export interface FavoriteLocation {
  id: number;
  name: string;
  latitude: number;
  longitude: number;
  /** The folder it is filed in; null or absent: none. */
  folderId?: number | null;
}

/** A folder of favourite locations (private to the account). */
export interface FavoriteFolder {
  id: number;
  name: string;
  position: number;
}

/** A template a player published in the gallery. */
export interface GalleryEntry {
  id: number;
  title: string;
  description: string;
  tags: string[];
  author: { id: number; name: string };
  /** Placed size and top-left corner, in canvas pixels. */
  width: number;
  height: number;
  gx: number;
  gy: number;
  imports: number;
  imageHash: string;
  createdAt: string;
  /** Own entries only: staff took it down. */
  removed?: boolean;
}

export type GallerySort = "new" | "popular";

export interface GalleryLimits {
  maxEntries: number;
  minAccountAgeHours: number;
  minPixels: number;
  titleMin: number;
  titleMax: number;
  descriptionMax: number;
  maxTags: number;
  tagMin: number;
  tagMax: number;
}

export interface GalleryListResponse {
  entries: GalleryEntry[];
  /** Next page of "new": pass as `before`; null on the last page and for "popular". */
  nextBefore: number | null;
  /** Next page of "popular": pass as `offset`; null on the last page and for "new". */
  nextOffset: number | null;
  limits: GalleryLimits;
}

export interface GalleryPublishRequest {
  /** Id of the caller's account template. */
  templateId: number;
  title: string;
  description?: string;
  tags?: string[];
}

/** Exact GET /me response shape. */
export interface MeProfile {
  /** Favourite folders, in order (absent on an older server). */
  favoriteFolders?: FavoriteFolder[];
  maxFavoriteFolders?: number;
  maxFavoriteLocations: number;
  experiments: Record<string, { variant?: string; enabled?: boolean }>;
  id: number;
  /** Decrypted linked email of the OWN account; null when unlinked. */
  email: string | null;
  /** True once the owner clicked the link sent to the address. */
  emailVerified?: boolean;
  /** nickname || name */
  name: string;
  /** The login name. Absent on servers that do not send it. */
  username?: string;
  /** ISO time of the last username change by the owner; null: never. */
  usernameChangedAt?: string | null;
  /** "" when null */
  discord: string;
  discordUserId: string | null;
  country: string;
  banned: boolean;
  verified: boolean;
  suspensionReason: BanReason | null;
  /** ISO-8601 string; compare against now for active timeouts. */
  timeoutUntil: string | null;
  charges: Charges;
  droplets: number;
  /** 0 = none; else country/flag id 1..251. */
  equippedFlag: number;
  /** Bitmask; bit (colorId-32) unlocks paid colors 32..63. */
  extraColorsBitmap: number;
  /** Paid colours outside 32..63 this account bought (absent on an older server). */
  ownedColors?: number[];
  favoriteLocations: FavoriteLocation[];
  /** base64 big-endian-bit-order bitmap of owned flags (ids 1..251). */
  flagsBitmap: string;
  role: UserRole;
  isCustomer: boolean;
  /** FLOAT */
  level: number;
  needsPhoneVerification: boolean;
  /** data URL; "" when null */
  picture: string;
  pixelsPainted: number;
  /** Badges (game/badges.ts): highest milestone of lifetime pixels, and the all-time number one. */
  milestone?: number;
  topPainter?: boolean;
  showLastPixel: boolean;
  /** Opt-in Discord DM from the bot when the charges are full; needs a linked Discord account. */
  chargesFullDm?: boolean;
  /** Auto buy (lib/auto-buy.ts): the store upgrade to buy when the droplets are there; null = off. */
  autoBuyProduct?: number | null;
  /** Map rail (lib/rail-buttons.ts): ids of the buttons kept in view; null = the default set. */
  railButtons?: string[] | null;
  allianceId: number | null;
  /** role INSIDE the alliance */
  allianceRole: AllianceRole;
  /** Group D: the daily streak and the friends privacy switches (absent on an older server). */
  streak?: import("./types-social").StreakView;
  social?: import("./types-social").SocialSettings;
  /** Group F: account linking (types-link.ts MeLinkFields; absent on an older server). */
  linked?: boolean;
  linkMethods?: import("./types-link").LinkMethods;
  linkForm?: { enabled: boolean; status: import("./types-link").LinkFormStatus };
  paintRequiresLink?: boolean;
  socialRequiresLink?: boolean;
  heldDroplets?: number;
}

export interface UpdateMeRequest {
  name?: string;
  showLastPixel?: boolean;
  discord?: string;
}

export interface ProfilePictureEntry {
  id: number;
  /** typically a data: URL */
  url: string;
}

export interface UploadProfilePictureResponse {
  success: true;
  pictureId: number;
  pictureUrl: string;
}

/* ------------------------------------------------------------------ */
/* Pixel / map                                                        */
/* ------------------------------------------------------------------ */

export const SEASON = "s0" as const;
export type Season = typeof SEASON;

export interface RegionInfo {
  id: number;
  cityId: number;
  name: string;
  number: number;
  countryId: number;
  /** flagId === countryId server-side */
  flagId: number;
}

export interface PixelPainter {
  /** 0 = never painted; -1 = banned or timed-out painter ("Banned"); -2 = written by a staff restore ("Admin"). */
  id: number;
  name?: string;
  allianceId?: number;
  allianceName?: string;
  equippedFlag?: number;
  picture?: string | null;
  discord?: string | null;
  discordUserId?: string | null;
  verified?: boolean;
  /** Badges (game/badges.ts): highest milestone of lifetime pixels, and the all-time number one. */
  milestone?: number;
  topPainter?: boolean;
  /** ISO-8601 */
  paintedAt?: string;
}

export interface PixelInfo {
  region: RegionInfo;
  paintedBy: PixelPainter;
}

export interface RandomTileResponse {
  pixel: { x: number; y: number };
  tile: { x: number; y: number };
}

/** POST /:season/pixel/:tileX/:tileY request body (extra fields tolerated). */
/** Tiles players may paint on, corners included. x0 above x1 goes round the edge of the world. */
export interface PaintArea {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** GET /site/config */
export interface SiteConfig {
  /** Signup asks for an email. */
  signupEmail: boolean;
  /** Accounts can be linked and recovered by email. */
  email: boolean;
  /** null = the whole world. */
  paintArea: PaintArea | null;
}

/** GET /antibot/config — what the SPA needs to show the human check. */
export interface AntibotConfig {
  /** Public Turnstile site key; null = no human check on this server. */
  turnstileSiteKey: string | null;
  stepUp: boolean;
  paintTicket: boolean;
}

/** Headers of one paint request (anti-bot): the press id and the signed ticket. */
export interface PaintRequestOptions {
  commitId?: string;
  ticket?: string;
}

export type BotFlagKind = "cadence" | "probe" | "ring" | "farm";
export type BotFlagStatus = "open" | "cleared" | "timeout" | "actioned";

/** One row of the staff bot review queue (GET /moderator/bot-flags). */
export interface BotFlag {
  id: number;
  kind: BotFlagKind;
  status: BotFlagStatus;
  hits: number;
  details: Record<string, unknown> | null;
  partners: ({ id: number; name: string } | null)[];
  createdAt: string;
  updatedAt: string;
  resolvedBy: { id: number; name: string } | null;
  resolvedAt: string | null;
  note: string | null;
  /** Where the flagged account last painted; null when it has no pixel (or on an older server). */
  location?: { tileX: number; tileY: number; x: number; y: number; latitude: number; longitude: number } | null;
  user: {
    id: number;
    name: string;
    role?: string;
    banned?: boolean;
    timedOut?: boolean;
    pixelsPainted?: number;
    createdAt?: string;
  };
}

export interface BotFlagList {
  total: number;
  page: number;
  limit: number;
  flags: BotFlag[];
}

export interface PaintRequest {
  /** palette color IDs 0..63; 0 = eraser. */
  colors: number[];
  /** flattened x,y pairs within tile (0..999); length === colors.length * 2 */
  coords: number[];
}

export interface PaintResponse {
  painted: number;
}

/** 451 paint suspension payload. */
export interface PaintSuspension {
  err: BanReason | "other" | string;
  suspension: "ban" | "timeout";
}

/* ------------------------------------------------------------------ */
/* Store & flags                                                      */
/* ------------------------------------------------------------------ */

export type StoreProductType = "charges" | "paint" | "color" | "flag";

export interface StoreProduct {
  id: number;
  name: string;
  /** droplets */
  price: number;
  type: StoreProductType;
}

/** Server catalog: ids 70 / 80 / 100 / 110. */
export const STORE_PRODUCTS: readonly StoreProduct[] = [
  { id: 70, name: "+5 Max. Charges", price: 500, type: "charges" },
  { id: 80, name: "+30 Paint Charges", price: 500, type: "paint" },
  { id: 100, name: "Unlock Paid Colors", price: 2000, type: "color" },
  { id: 110, name: "Unlock Flag", price: 20000, type: "flag" },
] as const;

/** One colour of GET /palette (the same shape as game/palette.ts ServerPaletteColor). */
export interface PaletteEntry {
  id: number;
  name: string;
  /** "#RRGGBB" */
  hex: string;
  /** Premium: players buy it in the store. */
  paid: boolean;
  /** Droplets; counts only while `paid`. */
  price: number;
  /** False: retired, no longer paintable or for sale. */
  enabled: boolean;
  /** Added by the owner (id 64 and up). */
  custom: boolean;
}

export interface PaletteResponse {
  version: number;
  colors: PaletteEntry[];
}

/** Owner: a new custom colour. */
export interface PaletteColorInput {
  name: string;
  hex: string;
  paid: boolean;
  price: number;
}

/** Owner: changes to a colour. `hex` and `enabled` are for custom colours only. */
export type PaletteColorPatch = Partial<PaletteColorInput & { enabled: boolean }>;

export const PRODUCT_MAX_CHARGES = 70;
export const PRODUCT_PAINT_CHARGES = 80;
export const PRODUCT_PAID_COLOR = 100;
export const PRODUCT_FLAG = 110;

export interface PurchaseRequest {
  product: {
    id: number;
    /** default 1, integer ≥ 1 */
    amount?: number;
    /** color id 32..63 (product 100) or flag id 1..251 (product 110) */
    variant?: number;
  };
}

/**
 * FRONTEND EXTENSION: the backend payment route is a 404 stub.
 * The mock implements a plausible checkout flow so /payment/success works.
 */
export interface CheckoutSession {
  id: string;
  url: string;
  /** droplet pack being purchased */
  droplets: number;
  status: "created" | "completed" | "failed";
}

/** FRONTEND EXTENSION: purchase/entitlement record (backend has no Purchase model). */
export interface PurchaseRecord {
  id: number;
  userId: number;
  productId: number;
  amount: number;
  variant?: number;
  dropletsSpent: number;
  createdAt: string;
}

/* ------------------------------------------------------------------ */
/* Alliance                                                           */
/* ------------------------------------------------------------------ */

export interface Alliance {
  id: number;
  name: string;
  /** Leaders only: when the next rename is allowed (null: now). */
  renameFrom?: string | null;
  /** "" when unset */
  description: string;
  hq: { latitude: number; longitude: number } | null;
  members: number;
  pixelsPainted: number;
  /** MY allianceRole */
  role: AllianceRole;
  createdAt: string;
  updatedAt: string;
  /** The alliance template, when one is set (GET /alliance/template has the rest). */
  template?: AllianceTemplateSummary;
  /** Droplets the members pooled. They are spent by the leader, never taken back. */
  treasury: number;
  /** The headquarters is a marker on everyone's map (paid once). */
  hqPublic: boolean;
  /** Paid for already: making it public again is free. */
  hqPaid?: boolean;
  avatarHash: string | null;
  bannerHash: string | null;
  /** Treasury prices, sent by the server so the UI never hard-codes them. */
  costs: AllianceCosts;
  hqBonus: AllianceHqBonus;
  /* Alliance social (group A). Optional: an older server does not send them. */
  /** Prices before the level discount; `costs` are what this alliance pays. */
  baseCosts?: AllianceCosts;
  discountPercent?: number;
  /** 2 at the top level, else 1. */
  paybackMultiplier?: number;
  /** 1 to 10, from the lifetime pixels. */
  level?: number;
  /** Lifetime pixels where this level starts and where the next one does (null at the last level). */
  levelStart?: number;
  nextLevelAt?: number | null;
  levels?: AllianceLevelStep[];
  acceptRequests?: boolean;
  /** Id of the newest chat message, 0 without one. */
  chatLatestId?: number;
  /** Open join requests (leaders only). */
  requests?: number;
}

/* ---------------- Alliance social (group A) ---------------- */

export interface AllianceLevelStep {
  level: number;
  pixels: number;
  discountPercent: number;
  /** 2 at the top level: double payback near the HQ and in held regions. Absent on an older server. */
  paybackMultiplier?: number;
  /** True at the top level: a gold crest by the alliance name. */
  crest?: boolean;
}

/** An alliance at the top level (GET /alliance-levels/top). */
export interface TopAlliance {
  id: number;
  name: string;
}

export interface AllianceChatMessage {
  id: number;
  userId: number;
  name: string;
  picture?: string;
  /** Plain text as typed. */
  body: string;
  createdAt: string;
  /** I reported this message. */
  reported?: boolean;
}

/** The alliance chat message a report is about (staff views). The text is the copy kept with the report. */
export interface ChatReportContext {
  messageId: number;
  allianceId: number;
  allianceName: string;
  body: string;
  /** What the reporter added, "" without a note. */
  notes: string;
}

/** GET /alliance/chat: 50 messages, oldest first. */
export interface AllianceChatPage {
  messages: AllianceChatMessage[];
  hasMore: boolean;
  /** I may delete any message (leader). */
  canModerate: boolean;
}

export type AllianceActivityKind =
  | "join"
  | "leave"
  | "removed"
  | "restored"
  | "promoted"
  | "claim"
  | "level"
  | "template-set"
  | "template-removed"
  | "request-approved"
  | "treasury"
  | "renamed";

export interface AllianceActivityEntry {
  id: number;
  /** A kind this client does not know is shown as a plain line. */
  kind: AllianceActivityKind | (string & {});
  userId: number | null;
  name: string | null;
  /** The leader who acted. */
  byId?: number;
  byName?: string;
  data: Record<string, string | number>;
  createdAt: string;
}

/** GET /alliance/activity: 50 entries, newest first. */
export interface AllianceActivityPage {
  entries: AllianceActivityEntry[];
  hasMore: boolean;
}

export type AllianceContributionSort = "week" | "donated";

export interface AllianceContribution {
  userId: number;
  name: string;
  picture?: string;
  role: AllianceRole;
  joinedAt: string | null;
  /** Pixels of the last seven days. */
  weekPixels: number;
  /** Droplets given to the treasury, all time. */
  donated: number;
}

/** GET /alliance/contributions: the top 100 members. */
export interface AllianceContributions {
  sort: AllianceContributionSort;
  members: AllianceContribution[];
}

export interface AllianceInviteInfo {
  code: string;
  createdAt: string;
  expiresAt: string | null;
  maxUses: number | null;
  uses: number;
}

export interface AllianceInviteLimits {
  expiresInDays: null | 1 | 7;
  maxUses: null | 1 | 10 | 50;
}

export interface AllianceJoinRequest {
  userId: number;
  name: string;
  picture?: string;
  pixelsPainted: number;
  message: string | null;
  createdAt: string;
}

/** GET /alliance/requests (leaders). */
export interface AllianceJoinRequests {
  acceptRequests: boolean;
  requests: AllianceJoinRequest[];
}

/** GET /alliance/requests/mine: my open requests. */
export interface MyAllianceJoinRequests {
  requests: { allianceId: number; name: string; message: string | null; createdAt: string }[];
  max: number;
}

/** GET /alliance/template/placement: where the alliance template goes on my map. */
export interface AllianceTemplatePlacement {
  template: Omit<AllianceTemplateInfo, "setBy"> | null;
  /** I hid it on my map. */
  hidden: boolean;
}

/** GET /alliances/:id: what everyone may see of an alliance. */
export interface PublicAlliance {
  id: number;
  name: string;
  description: string;
  avatarHash: string | null;
  bannerHash: string | null;
  level: number;
  members: number;
  pixelsPainted: number;
  rank: number;
  createdAt: string;
  /** Only when the alliance shows its headquarters on the map. */
  hq: { latitude: number; longitude: number } | null;
  acceptRequests: boolean;
  topMembers: { id: number; name: string; pixelsPainted: number }[];
  /** Cities the alliance holds; older servers send none. */
  regions?: AllianceRegion[];
}

/** A city an alliance holds (server services/region-claims.ts). */
export interface AllianceRegion {
  cityId: number;
  name: string;
  since: string;
  /** Percent of the city's pixels in the last 30 days. */
  share: number;
  latitude: number;
  longitude: number;
}

/** GET /alliances/region/:city. */
export interface RegionClaim {
  cityId: number;
  holder: { id: number; name: string; since: string; share: number } | null;
}

export interface AllianceCosts {
  avatar: number;
  banner: number;
  hqShow: number;
  hqMove: number;
}

/** Cashback for painting near the headquarters. */
export interface AllianceHqBonus {
  /** World pixels around the headquarters pixel, on both axes. */
  radius: number;
  pixelsPerDroplet: number;
}

export type AllianceImageKind = "avatar" | "banner";

export type AllianceTreasuryKind = "donate" | "avatar" | "banner" | "hq-show" | "hq-move";

export interface AllianceTreasuryEntry {
  id: number;
  userId: number;
  name: string;
  kind: AllianceTreasuryKind;
  /** Positive for a gift, negative for spending. */
  amount: number;
  createdAt: string;
}

/** GET /alliance/treasury: the balance and the 50 newest entries. */
export interface AllianceTreasury {
  treasury: number;
  entries: AllianceTreasuryEntry[];
}

export interface AllianceAchievement {
  key: string;
  kind: "pixels" | "members" | "active";
  goal: number;
  progress: number;
  reward: number;
  done: boolean;
  claimed: boolean;
}

export interface AllianceMission {
  key: string;
  period: "daily" | "weekly";
  goal: number;
  /** Capped at goal. */
  progress: number;
  reward: number;
  /** My own pixels in the period; a claim needs minPixels of them. */
  myPixels: number;
  minPixels: number;
  done: boolean;
  claimed: boolean;
  /** ISO time the period ends. */
  endsAt: string;
}

/** GET /alliance/progress. */
export interface AllianceProgress {
  achievements: AllianceAchievement[];
  missions: AllianceMission[];
  /** When a new member's claims open (24 hours after joining); null or absent once open. */
  claimFrom?: string | null;
}

/** One row of GET /alliances/hq: a headquarters shown on everyone's map. */
export interface AllianceHqMarker {
  id: number;
  name: string;
  latitude: number;
  longitude: number;
  avatarHash: string | null;
}

export interface AllianceTemplateSummary {
  name: string;
  imageHash: string;
  setAt: string;
}

/** The template an alliance paints together: a copy of a leader's account template. */
export interface AllianceTemplateInfo extends AllianceTemplateSummary {
  imageMime: string;
  naturalW: number;
  naturalH: number;
  /** World pixel of the top-left corner, and the placed size. */
  gx: number;
  gy: number;
  w: number;
  h: number;
  setBy: { id: number; name: string };
}

/** One member's standing pixels on the alliance template. */
export interface AllianceTemplateBoardRow {
  userId: number;
  name: string;
  picture?: string;
  pixels: number;
  /** Share of the template's pixels, one decimal. */
  percent: number;
}

/** GET /alliance/template. */
export type AllianceTemplateView =
  | { template: null }
  | {
      template: AllianceTemplateInfo;
      progress: { total: number; correct: number; percent: number };
      /** Members with standing pixels, most first, 50 at most. */
      board: AllianceTemplateBoardRow[];
      /** My row when I am below the 50. */
      me?: AllianceTemplateBoardRow & { rank: number };
      /** Correct pixels painted by players who are not members. */
      others: number;
    };

export interface AllianceMember {
  id: number;
  name: string;
  role: AllianceRole;
  picture?: string;
}

export interface AllianceBannedMember {
  id: number;
  name: string;
  picture: string | null;
}

export interface Page<T> {
  data: T[];
  hasNext: boolean;
}

export interface AllianceLeaderboardEntry {
  userId: number;
  name: string;
  picture?: string;
  equippedFlag: number;
  pixelsPainted: number;
  /** Badges (game/badges.ts): highest milestone of lifetime pixels, and the all-time number one. */
  milestone?: number;
  topPainter?: boolean;
  lastLatitude?: number;
  lastLongitude?: number;
}

/* ------------------------------------------------------------------ */
/* Leaderboards                                                       */
/* ------------------------------------------------------------------ */

export interface LeaderboardEntry {
  id: number;
  name?: string;
  pixelsPainted: number;
  allianceId?: number;
  allianceName?: string;
  equippedFlag?: number;
  picture?: string;
  discord?: string;
  /** Badges (game/badges.ts): highest milestone of lifetime pixels, and the all-time number one. */
  milestone?: number;
  topPainter?: boolean;
  cityId?: number;
  number?: number;
  countryId?: number;
  lastLatitude?: number;
  lastLongitude?: number;
}

/* ------------------------------------------------------------------ */
/* Notifications                                                      */
/* ------------------------------------------------------------------ */

export interface NotificationItem {
  /** negative for system notifications */
  id: number;
  read: boolean;
  createdAt: string;
  type: string;
  icon: string;
  title: string;
  /** HTML (server-rendered markdown) — sanitize before injecting. */
  message: string;
  sendingUser: { id: number; name: string };
  isSystem: boolean;
  /** Game-event attachment: a map location players can jump to. */
  location?: EventLocation | null;
  /** Game-event attachment: a 10-character template share code. */
  templateCode?: string | null;
  /** The game event this notice announces. */
  eventId?: number | null;
  /** What changed, on a notice edited after it was sent ("Tile 2 of 5 is open"). */
  updateNote?: string | null;
}

export interface EventLocation {
  lat: number;
  lng: number;
  zoom: number;
}

export interface NotificationPage {
  notifications: NotificationItem[];
  /** declared by the server type but never returned today */
  nextCursor?: string;
}

/* ------------------------------------------------------------------ */
/* Reports / tickets / moderation                                     */
/* ------------------------------------------------------------------ */

export interface ReportUserRequest {
  reportedUserId: number;
  latitude: number;
  longitude: number;
  zoom: number;
  reason: BanReason;
  /** min 5 chars */
  notes: string;
  /** image file, any image/*, max 10 MB */
  image: Blob | File;
}

export interface TicketUserSummary {
  userId: number;
  id?: number;
  name: string;
  discord: string | null;
  country: string;
  banned: boolean;
  role: UserRole;
  picture?: string | null;
  reportedCount: number;
  /** Timeouts the reported user received through resolved tickets. */
  timeoutCount?: number;
  lastTimeoutReason?: string | null;
  pixelsPainted?: number;
}

/** What the server kept when a report was made. */
export interface TicketEvidence {
  /** The reported player's name at that moment. */
  name: string;
  /** PNG of the canvas around the reported place, base64. */
  area?: string;
  /** Side of that picture in canvas pixels. */
  areaSize?: number;
  /** The reported chat message with the messages around it, oldest first. */
  chat?: { id: number; userId: number; name: string; body: string; at: string; reported: boolean }[];
}

export interface TicketReport {
  id: string;
  reportedLatitude: number;
  reportedLongitude: number;
  zoom: number;
  reason: BanReason;
  notes: string;
  /** Only on the report of an alliance chat message. */
  chat?: ChatReportContext;
  /** Only on reports made since the server keeps evidence. */
  evidence?: TicketEvidence;
  /** data URL; "" when none */
  imageUrl: string;
  author: { userId: number; name: string; record: ReporterRecord };
  messageCount: number;
  waiting: boolean;
  claimedBy: TicketClaimant | null;
  createdAt: string;
  userId: number;
  reportedByName?: string;
  reportedByPicture?: string | null;
  reportedBy?: number;
  reportedCount?: number;
  timeoutCount?: number;
  lastTimeoutReason?: string | null;
  sameIpAccounts?: number;
  pixelsPainted?: number;
  allianceId?: number;
  allianceName?: string;
}

/** The staff member who took a ticket. */
/** Closed reports of a player, and how many of them led to a timeout or a ban. */
export interface ReporterRecord {
  right: number;
  closed: number;
}

export interface RelatedReport {
  id: string;
  reason: string;
  createdAt: string;
  author: { userId: number; name: string };
  reportedUser: { userId: number; name: string };
}

/** Other open reports: about the same player, and about others at the same place. */
export interface RelatedReports {
  player: RelatedReport[];
  place: RelatedReport[];
}

/** GET /moderator/ticket-search: at most 50 of each kind. */
export interface TicketSearchResult {
  site: (RelatedReport & { resolution: TicketResolution | null; snippet: string | null })[];
  discord: { id: number; category: string; openerName: string; status: "open" | "closed"; createdAt: string; snippet: string | null }[];
  more: boolean;
}

export interface TicketClaimant {
  userId: number;
  name: string;
}

export interface TicketMessage {
  id: number;
  /** staff: sent to the reporter; player: the reporter's answer; note: staff only; warning: sent to the reported player. */
  kind: "staff" | "player" | "note" | "warning";
  author: { userId: number; name: string };
  body: string;
  createdAt: string;
}

export interface TicketThread {
  messages: TicketMessage[];
  claimedBy: TicketClaimant | null;
  /** data URL; "" when none */
  imageUrl: string;
  evidence?: TicketEvidence;
}

/** A ticket as a small text file. */
export interface TicketTranscript {
  name: string;
  text: string;
}

export interface UserReport {
  id: string;
  reason: string;
  resolution: TicketResolution | null;
  createdAt: string;
  /** The player on the other side: the reporter, or who was reported. */
  other: { userId: number; name: string };
}

/** The reports about a player and those they made; the newest ten of each. */
export interface UserReports {
  about: { total: number; reports: UserReport[] };
  filed: { total: number; reports: UserReport[]; record?: ReporterRecord };
}

/** A ticket of the Discord server, copied by the bot. */
export interface DiscordTicket {
  id: number;
  category: string;
  /** The site the ticket is about. */
  site: string | null;
  openerId: string;
  openerName: string;
  player: { userId: number; name: string } | null;
  status: "open" | "closed";
  claimedBy: string | null;
  closedBy: string | null;
  closeReason: string | null;
  createdAt: string;
  closedAt: string | null;
}

/** A file of a Discord message; the bytes are a copy on this site (api.discordFileUrl). */
export interface DiscordFile {
  key: string;
  name: string;
  type: string;
  size: number;
  /** large: not copied because of its size; missing: Discord no longer had it. */
  state: "ok" | "large" | "missing";
  sticker?: boolean;
  spoiler?: boolean;
}

export interface DiscordEmbed {
  title: string | null;
  url: string | null;
  description: string | null;
  fields: { name: string; value: string }[];
  footer: string | null;
  gif: boolean;
  file: DiscordFile | null;
}

export interface DiscordTicketMessage {
  id: number;
  /** web: written on this site and posted by the bot; note and webnote: the staff-notes thread. */
  kind: "opener" | "member" | "staff" | "bot" | "web" | "note" | "webnote";
  author: string;
  /** With Discord's formatting; mentions are names already. */
  body: string;
  files: DiscordFile[];
  embeds: DiscordEmbed[];
  /** The message this one answers. */
  replyTo: { author: string; body: string } | null;
  forwarded: boolean;
  editedAt: string | null;
  deletedAt: string | null;
  /** pending until the bot posted it; failed when it could not. */
  state: "pending" | "sent" | "failed";
  createdAt: string;
}

export interface DiscordTicketThread {
  ticket: DiscordTicket;
  /** The form the opener filled. */
  answers: { label: string; value: string }[];
  messages: DiscordTicketMessage[];
}

export interface DiscordTicketsPage {
  tickets: (DiscordTicket & { messageCount: number; waiting: boolean })[];
  page: number;
  pageSize: number;
  total: number;
}

export interface ModeratorTicket {
  /** uuid */
  id: string;
  author: TicketUserSummary | null;
  reportedUser: TicketUserSummary | null;
  createdAt: string;
  reports: TicketReport[];
  /** Open reports about other players at the same place. */
  nearby: number;
  /** Messages and staff notes in the ticket's conversation. */
  messageCount: number;
  /** The player who reported wrote last. */
  waiting: boolean;
  claimedBy: TicketClaimant | null;
}

export interface ModeratorTicketsPage {
  tickets: ModeratorTicket[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
  status: 200;
}

export interface ModeratorUserLookup {
  userId: number;
  id: number;
  name: string;
  banned: boolean;
  picture: string | null;
}

/** GET /moderator/users/tickets?userId= — grouped by reported user. */
export interface UserTickets {
  tickets: Array<{
    /** the reported user's id (NOT the ticket id — server quirk) */
    id: number;
    author: { id: number; name: string; discord: string; country: string; banned: boolean } | null;
    reportedUser: { id: number; name: string; discord: string; country: string; banned: boolean } | null;
    createdAt: string;
    reports: Array<{
      id: string;
      latitude: number;
      longitude: number;
      zoom: number;
      reason: BanReason;
      notes: string;
      /** base64 jpeg; "" when none */
      image: string;
      createdAt: string;
    }>;
  }>;
  status: 200;
}

export interface SetTicketStatusRequest {
  ticketId: string;
  status: TicketResolution;
  /** written onto the ticket only when status === "ban" */
  assignedReason?: string;
  /** Goes to the reporter with the outcome. */
  message?: string;
  /** ban only: progress id for the background pixel wipe. */
  opId?: string;
  /** Other open reports that get the same decision. */
  alsoClose?: string[];
}

export interface DiscordReply {
  body: string;
  /** For the staff-notes thread instead of the player. */
  note?: boolean;
  pictures?: File[];
}

/* ------------------------------------------------------------------ */
/* Admin                                                              */
/* ------------------------------------------------------------------ */

export interface AdminUserDetail {
  userId: number;
  id: number;
  /** Display name (nickname, else the login name). */
  name: string;
  /** The name the player signs in with. */
  login_name?: string;
  /** True once the player clicked the link sent to their email address. */
  email_verified?: boolean;
  droplets: number;
  picture: string | null;
  role: UserRole;
  /** ISO date (server field name is snake_case here) */
  timeout_until: string | null;
  ban_reason: BanReason | null;
  reported_times: number;
  timeouts_count: number;
  same_ip_accounts: number;
  alliance_id: number | null;
  alliance_name?: string;
  pixels_painted: number;
  phone_validated: boolean;
  /** Group F: present (true) for an account an admin linked from its form. */
  form_linked?: boolean;
  /** May paint from an address on the VPN list. */
  vpn_allowed?: boolean;
  discord: string | null;
}

export interface AdminUserNote {
  id: number;
  author: { role: UserRole; id: number; name: string };
  note: string;
  createdAt: string;
}

export interface AdminUserTicketStats {
  closedTotal: number;
  ignored: number;
  timeouts: number;
  bans: number;
  rclosedTotal: number;
  rignored: number;
  rtimeouts: number;
  rbans: number;
}

export interface AdminTicketsResponse {
  tickets: Array<{
    /** reported user id */
    id: number;
    reportedUser: { id: number; name: string; discord: string; country: string; banned: boolean } | null;
    createdAt: string;
    reports: Array<{
      id: string;
      latitude: number;
      longitude: number;
      zoom: number;
      reason: BanReason;
      notes: string;
      image: string;
      createdAt: string;
    }>;
  }>;
  status: 200;
}

/** Special mode of /admin/closed-tickets|closed-reports with ?start&end. */
export interface ModeratorStats {
  items: Array<{
    user: { id: number; name: string; role: UserRole };
    total: number;
    ban: number;
    ignored: number;
    timeout: number;
    suspensionRate: number;
  }>;
}

/** POST /admin/pixels/rollback/preview: what an area rollback would remove. */
export interface AreaRollbackPreview {
  /** Pixels painted in the window that are still there. */
  painted: number;
  painters: number;
  /** Pixels of the owner in the selection: an admin's rollback keeps them. */
  kept: number;
  /** The most pixels one rollback may remove. */
  max: number;
}

/** POST /admin/pixels/rollback. */
export interface AreaRollbackResult {
  removed: number;
  /** The recycle-bin batch of the removed pixels; restoring it undoes the rollback. */
  batchId: string | null;
  kept: number;
}

/** POST /moderator/template-restore/preview: what a restore from a template would repaint. */
export interface TemplateRestorePreview {
  /** Template pixels that are not see-through. */
  total: number;
  /** The canvas has another colour. */
  wrong: number;
  /** The canvas is empty there. */
  missing: number;
  /** wrong + missing. */
  toRestore: number;
  /** Differing pixels of staff the caller may not act on: these stay. */
  kept: number;
  /** The most pixels one restore may repaint. */
  cap: number;
  overCap: boolean;
}

export type RestoreRequestStatus = "open" | "restored" | "dismissed";

/** A player's request to restore a griefed area from an archive snapshot (server services/restore-request.ts). */
export interface RestoreRequest {
  id: number;
  userId: number;
  userName: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  snapshotId: string;
  notes: string;
  status: RestoreRequestStatus;
  resolvedBy: number | null;
  resolvedByName: string | null;
  resolvedAt: string | null;
  /** Pixels painted back. */
  restored: number | null;
  createdAt: string;
}

/** The oldest snapshot a request may pick, in days. */
export const RESTORE_REQUEST_MAX_DAYS = 14;
/** The most pixels a request may cover. */
export const MAX_RESTORE_REQUEST_AREA = 250_000;

/** POST /moderator/template-restore. */
export interface TemplateRestoreResult {
  /** Pixels repainted. */
  restored: number;
  /** Of those, pixels that replaced another one. */
  replaced: number;
  kept: number;
  /** The recycle-bin batch of the replaced pixels; restoring it undoes the restore. Null when nothing was replaced. */
  batchId: string | null;
}

/** GET /status/summary (public): the status page. */
export interface StatusSummary {
  /** When the server made the answer, ISO. */
  now: string;
  /** Start of the first five-minute check ever recorded, ISO; null before the first one. */
  since: string | null;
  /** "degraded": the server answers but its database is slow or does not answer. */
  state: "operational" | "degraded";
  /** Percent of the five-minute checks that are there; null when the window has none yet. */
  uptime: { day: number | null; week: number | null; month: number | null; quarter: number | null };
  /** The last 90 UTC days (YYYY-MM-DD), oldest first. `expected` is 0 before `since`. */
  days: Array<{ date: string; expected: number; seen: number }>;
  /** Gaps of two or more checks in the last 30 days, newest first. */
  incidents: Array<{ from: string; to: string; minutes: number }>;
  /** Newest canvas archive snapshot, ISO; null when the archive is off. */
  lastSnapshotAt: string | null;
  /** Admin-written lines about problems being worked on, newest first. Absent on older servers. */
  knownIssues?: KnownIssue[];
}

export interface KnownIssue {
  id: number;
  title: string;
  createdAt: string;
}

/** GET /maintenance (public): the maintenance banner. It only informs; nothing is blocked. */
export interface MaintenanceState {
  on: boolean;
  /** Staff text for the banner; null shows the app's own sentence. */
  message: string | null;
  /** When staff expect it to be over, ISO; null when they gave no time. */
  endsAt: string | null;
  /** When the state last changed, ISO; null when it never did. */
  updatedAt: string | null;
}

/** POST /admin/maintenance (admins and the owner). `message`: one line, at most 160 characters. */
export interface MaintenanceRequest {
  on: boolean;
  message?: string | null;
  endsAt?: string | null;
}

/** GET /admin/stats/activity (admins and the owner): the staff activity page. */
export interface AdminActivity {
  generatedAt: string;
  /** Painters per UTC day (YYYY-MM-DD), whole history; days nobody painted are left out. */
  days: Array<{ date: string; painters: number; pixels: number }>;
  /** Painters per UTC hour (ISO start), 30 days; empty when the paint log is off. */
  hours: Array<{ hour: string; painters: number; pixels: number }>;
  /** Highest five-minute sample of each UTC hour, 30 days. */
  online: Array<{ hour: string; players: number; streams: number }>;
  onlineNow: { players: number; streams: number };
}

/** GET /admin/count-all-tickets — keys use underscores (server quirk). */
export interface TicketCountsByReason {
  doxxing: number;
  inappropriate_content: number;
  hate_speech: number;
  bot: number;
  other: number;
  griefing: number;
  total_open_tickets: number;
}

export interface ReportCountsByReason {
  doxxing: number;
  inappropriate_content: number;
  hate_speech: number;
  bot: number;
  other: number;
  griefing: number;
  total_open_reports: number;
}

export interface AdminAllianceSummary {
  id: number;
  name: string;
  pixelsPainted: number;
  /** Present on the detail endpoint; the search endpoint omits it. */
  membersCount?: number;
  ownerId?: number;
  ownerName?: string;
}

/**
 * One member row of GET /admin/alliances/:id/full — the server's safe
 * projection of the User row (audit B-64: not an AdminUserDetail).
 */
export interface AdminAllianceMember {
  id: number;
  /** Login name. Show `nickname || name` (the display name). */
  name: string;
  nickname: string | null;
  role: UserRole;
  /** "admin" = the alliance owner. */
  allianceRole: AllianceRole | string;
  allianceJoinedAt: string | null;
  pixelsPainted: number;
  banned: boolean;
  createdAt: string;
}

/** A raw alliance ban row of GET /admin/alliances/:id/full (audit B-64). */
export interface AdminAllianceBanRow {
  id: number;
  userId: number;
  allianceId: number;
  createdAt: string;
}

export interface AdminAllianceFull extends AdminAllianceSummary {
  description?: string;
  hqLatitude?: number | null;
  hqLongitude?: number | null;
  members?: AdminAllianceMember[];
  bannedUsers?: AdminAllianceBanRow[];
  avatarHash?: string | null;
  bannerHash?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

/* ------------------------------------------------------------------ */
/* Appeals (backend patch) and the audit-log / ban-wave extensions    */
/* ------------------------------------------------------------------ */

export type AppealStatus = "pending" | "approved" | "rejected";

/** An appeal against a suspension (backend patch: routes/appeal.ts). */
export interface Appeal {
  id: string;
  userId: number;
  userName: string;
  /** suspension being appealed */
  suspension: "ban" | "timeout";
  suspensionReason: BanReason | null;
  message: string;
  status: AppealStatus;
  createdAt: string;
  reviewedById?: number;
  reviewedByName?: string;
  reviewedAt?: string;
  reviewNote?: string;
  /** The ticket that caused the suspension (staff listings only). */
  ticket?: {
    id: string;
    reason: string;
    resolution: string;
    moderatorName: string | null;
    resolvedAt: string;
    latitude: number;
    longitude: number;
    zoom: number;
  } | null;
}

export interface AppealEligibility {
  canAppeal: boolean;
  reason?: string;
  lastAppealAt?: string;
}

/** FRONTEND EXTENSION — audit trail of staff actions (legacy /admin/logs). */
export interface AuditLogEntry {
  id: number;
  actorId: number;
  actorName: string;
  actorRole: UserRole;
  action: string;
  targetType: "user" | "alliance" | "ticket" | "appeal" | "ban-wave" | "system";
  targetId?: string | number;
  notes?: string;
  createdAt: string;
}

/* ------------------------------------------------------------------ */
/* Site events (tile-scoped painting events with droplet rewards)     */
/* ------------------------------------------------------------------ */

export interface GameEventTile {
  x: number;
  y: number;
}

export interface GameEventPayout {
  userId: number;
  name: string;
  pixels: number;
  /** Share of the event's total pixels (King of the hill: points), one decimal (e.g. 33.3). */
  percent?: number;
  droplets: number;
  /** King of the hill only. */
  points?: number;
}

/** Time windows of the activity heatmap. */
export type HeatmapWindow = "1h" | "24h" | "7d";
/** What the heatmap layer shows: painting in a time window, or (staff) where grief was reported this week. */
export type HeatmapRange = HeatmapWindow | "grief";

/** Where painting happened in a time window (GET /heatmap). Totals per cell, never who. */
export interface ActivityHeatmap {
  window: HeatmapRange;
  /** ISO date. */
  generatedAt: string;
  /** A cell is this many canvas pixels wide and high. */
  cellSize: number;
  /** Pixels of the strongest cell (0 when there are none). */
  max: number;
  /** Pixels painted in the window. */
  total: number;
  /** `[cellX, cellY, pixels]`, strongest first; cell index = global pixel / cellSize. */
  cells: [number, number, number][];
}

/** One dated snapshot of the canvas archive (GET /archive/snapshots). */
export interface ArchiveSnapshot {
  /** UTC minute of the snapshot, "YYYYMMDD-HHmm". */
  id: string;
  /** ISO date. */
  takenAt: string;
  /** Native tiles with pixels in the snapshot. */
  tiles: number;
}

/**
 * Kinds of site event (server services/game-event-types.ts). An event
 * without a type is a classic one.
 */
export type GameEventType = "classic" | "mosaic" | "tour" | "tilebuild" | "clash" | "treasure" | "hill" | "blind";

export const GAME_EVENT_TYPES: readonly GameEventType[] = ["classic", "mosaic", "tour", "tilebuild", "clash", "treasure", "hill", "blind"];

export interface GameEventMilestone {
  percent: number;
  droplets: number;
}

/** Mosaic: one template, milestones pay everyone who helped. */
export interface MosaicPlay {
  stop: 0;
  percent: number;
  correct: number;
  total: number;
  milestones: Array<GameEventMilestone & { reached: boolean }>;
  minPixels: number;
}

/** Tour and tile build: a chain of templates, one open at a time. */
export interface StopsPlay {
  /** Index of the open stop; equals `stops` once all are done. */
  stop: number;
  stops: number;
  stopTitle: string | null;
  stopReward: number;
  percent: number;
  correct: number;
  total: number;
  completePercent: number;
  doneTiles: GameEventTile[];
}

/**
 * Colour clash: each team has a palette (`colors`, up to three; `colorId` is
 * the main one), most pixels held wins. An older server sends `colorId` only.
 */
export interface ClashPlay {
  teams: Array<{ colorId: number; colors?: number[]; name?: string | null; score: number; size: number }>;
  prize: number;
  participation: number;
  minPixels: number;
}

/** Treasure hunt: a spot's place is only sent once it is found. */
export interface TreasurePlay {
  spots: Array<{
    clue: string;
    winners: number;
    droplets: number;
    found: boolean;
    winnerNames: string[];
    location: { lat: number; lng: number } | null;
  }>;
}

/** King of the hill: one tile; each standing pixel earns its painter a point per second. */
export interface HillPlay {
  tile: { tileX: number; tileY: number };
  /** Painters with the most points, most first (top 10). */
  /** standing: the player's pixels on the tile at the last count. */
  top: Array<{ userId: number; name: string; points: number; standing?: number }>;
  /** Painters with any points. */
  players: number;
  /** All points scored so far. */
  points: number;
  /** Pixels painted during the event standing on the tile. */
  pixels: number;
  prize: number;
}

/** Blind canvas: nobody sees the box's pixels until the reveal. */
export interface BlindPlay {
  box: { tileX: number; tileY: number; x: number; y: number; width: number; height: number };
  painters: number;
  pixels: number;
  prize: number;
  minPixels: number;
}

export type GameEventPlay = MosaicPlay | StopsPlay | ClashPlay | TreasurePlay | HillPlay | BlindPlay;

export interface ActiveGameEvent {
  id: number;
  title: string;
  message: string | null;
  tiles: GameEventTile[];
  locationLat: number;
  locationLng: number;
  templateCode: string | null;
  rewardDroplets: number;
  lowerCooldown: boolean;
  /** The recharge while lowerCooldown is on, in ms (2000 when the server names none). */
  cooldownMs?: number;
  startsAt: string;
  endsAt: string;
  type?: GameEventType;
  /** Tiles to paint now (they have a template image). */
  activeTiles?: GameEventTile[];
  /** The type's progress and rules; null for a classic event. */
  play?: GameEventPlay | null;
  /** The only colours paintable in the event's area (owned or not); null or absent: any colour. */
  paintColors?: number[] | null;
}

/** Most colours a colour-limited event allows (server game-event-types.ts). */
export const MAX_EVENT_COLORS = 8;
/** The event types that can limit the colours of their area (a treasure hunt has none). */
export const COLOR_LIMIT_TYPES: readonly GameEventType[] = ["classic", "hill", "blind"];

/** A classic event's config: only its colour limit. */
export interface ClassicEventConfig {
  paintColors: number[];
}

export interface MosaicEventConfig {
  milestones: GameEventMilestone[];
  minPixels: number;
}

export interface StopEventConfig {
  title?: string | null;
  templateCode?: string | null;
  reward: number;
  /** Set by the server from the uploaded template. */
  tiles?: GameEventTile[];
  lat?: number;
  lng?: number;
}

export interface StopsEventConfig {
  stops: StopEventConfig[];
  completePercent: number;
}

export interface ClashEventConfig {
  /**
   * Stored teams. In a create request a team may name a `preset`
   * (game/clash.ts): the server then takes the colours and name from it.
   */
  teams: Array<{ colorId: number; colors?: number[]; name?: string | null; preset?: string }>;
  prize: number;
  participation: number;
  minPixels: number;
}

export interface TreasureSpotConfig {
  tileX: number;
  tileY: number;
  x: number;
  y: number;
  radius: number;
  clue: string;
  winners: number;
  droplets: number;
}

export interface TreasureEventConfig {
  spots: TreasureSpotConfig[];
}

/** King of the hill: the tile and the prize pool, shared by points. */
export interface HillEventConfig {
  tileX: number;
  tileY: number;
  prize: number;
  paintColors?: number[];
}

export interface BlindEventConfig {
  tileX: number;
  tileY: number;
  x: number;
  y: number;
  width: number;
  height: number;
  prize: number;
  minPixels: number;
  paintColors?: number[];
}

export type GameEventConfig = ClassicEventConfig | MosaicEventConfig | StopsEventConfig | ClashEventConfig | TreasureEventConfig | HillEventConfig | BlindEventConfig;

export interface AdminGameEvent extends ActiveGameEvent {
  endedAt: string | null;
  /** `noRewards`: an admin ended it without paying; the list is what it had already paid on the way. */
  payouts: { totalPixels: number; participants: GameEventPayout[]; noRewards?: boolean } | null;
  createdBy: number;
  createdAt: string;
  /** Admin only: the full settings (treasure coordinates included). */
  config?: GameEventConfig | null;
  state?: unknown;
}

export interface CreateGameEventRequest {
  type?: GameEventType;
  title: string;
  message?: string;
  /** Classic and colour clash: the picked tiles. */
  tiles?: GameEventTile[];
  endsAt: string;
  templateCode?: string;
  rewardDroplets: number;
  lowerCooldown: boolean;
  /** Whole seconds from 1 to 30, in ms; left out means 2000. */
  cooldownMs?: number;
  config?: GameEventConfig;
  /** Mosaic, tour, tile build: the id the template tiles were uploaded under. */
  uploadId?: string;
}

/** What an admin changes on a running event; anything left out stays. */
export interface EditGameEventRequest {
  title?: string;
  /** Empty clears the description. */
  message?: string;
  endsAt?: string;
  rewardDroplets?: number;
  lowerCooldown?: boolean;
  cooldownMs?: number;
  /** Classic and mosaic. Empty clears it. */
  templateCode?: string;
  /** Tour and tile build: the pool of every stop, in order. A completed stop keeps its pool. */
  stopRewards?: number[];
  /** Colour clash. */
  prize?: number;
  participation?: number;
}

/** The signed-in player's part in one running event. */
export interface MyGameEvent {
  id: number;
  team: number | null;
  teamColorId: number | null;
  /** Colour clash: every colour the player may paint in the area (absent from an older server). */
  teamColors?: number[] | null;
  teamName?: string | null;
  /** Droplets this event has paid the player so far. */
  droplets: number;
}

export type BanWaveStatus = "queued" | "executed" | "cancelled";

/**
 * FRONTEND EXTENSION — explicit queued ban wave (legacy /admin/ban-wave).
 * Safe rule: never infer a mass-ban list from reports/timeouts; a zero-user
 * execution must be labelled as such.
 */
export interface BanWave {
  id: number;
  userIds: number[];
  reason: BanReason;
  status: BanWaveStatus;
  createdById: number;
  createdByName: string;
  createdAt: string;
  executedAt?: string;
  executedCount?: number;
}

/* ------------------------------------------------------------------ */
/* Misc                                                               */
/* ------------------------------------------------------------------ */

export interface AutocompleteFeatureCollection {
  type: "FeatureCollection";
  features: Array<{
    type: "Feature";
    geometry: { type: "Point"; coordinates: [number, number] };
    properties: { id: number; name: string; label: string };
    bbox: [number, number, number, number];
  }>;
}

export interface CheckRobotsRules {
  isMultiAccountAllowed: boolean;
  isOffensiveContentAllowed: boolean;
  isExplicitContentAllowed: boolean;
  isGriefingAllowed: boolean;
  isKindGriefingAllowed: boolean;
  isPoliticalGriefingAllowed: boolean;
  isVPNAllowed: boolean;
  isBottingAllowed: boolean;
  extraRules?: string;
}

/* ------------------------------------------------------------------ */
/* Pixel moderation (recycle bin)                                     */
/* ------------------------------------------------------------------ */

/** Why a recycle-bin batch exists. */
export type PixelDeletionCause = "user-wipe" | "area-wipe" | "ban" | "erase" | "template-restore";

/** One staff deletion action (a group of binned pixels). */
export interface PixelDeletionBatch {
  batchId: string;
  cause: PixelDeletionCause | string;
  /** Pixels in the batch (for ?userId= queries: that user's pixels only). */
  count: number;
  /** Staff user id; 0 = automatic (ban). */
  deletedBy: number;
  deletedByName: string | null;
  deletedAt: string;
  /** End of the appeal window — the batch is unrecoverable after this. */
  expiresAt: string;
  /** Painters whose pixels are in the batch (top 3 by count). */
  owners?: Array<{ id: number; name: string | null; count: number }>;
  ownerCount?: number;
  /** Bounding box in global pixels — null for empty batches. */
  bbox?: { minX: number; minY: number; maxX: number; maxY: number } | null;
}

export interface PixelDeletionsResponse {
  batches: PixelDeletionBatch[];
  appealDays: number;
}

export interface PixelWipeResult {
  deleted: number;
  batchId: string;
  tiles: number;
}

export interface PixelRestoreResult {
  restored: number;
  /** Binned pixels dropped because the coordinate was painted over since. */
  skipped: number;
  tiles: number;
}

/** One painter inside a measured rectangle (selective area deletion). */
export interface AreaPainter {
  userId: number;
  name: string;
  banned: boolean;
  count: number;
}

/** Most painter ids one getAreaPixels call takes (server MAX_AREA_PIXEL_USERS). */
export const AREA_PIXELS_MAX_USERS = 1000;
/** Most pixels one getAreaPixels answer holds (server MAX_AREA_PIXELS). */
export const AREA_PIXELS_CAP = 250_000;

/** Where painters have live pixels inside a rectangle (the staff outline). */
export interface AreaPixels {
  painters: {
    userId: number;
    /** Flat [dx, dy, dx, dy, …]: offsets from the rectangle's (x0, y0). */
    xy: number[];
  }[];
  /** Pixels in `painters`. */
  count: number;
  /** The rectangle holds more pixels of these painters than one answer carries. */
  truncated: boolean;
}

/* ------------------------------------------------------------------ */
/* Ticket browser (staff)                                             */
/* ------------------------------------------------------------------ */

export interface BrowseTicketFilters {
  status?: "all" | "open" | "closed" | "waiting" | "mine";
  resolution?: "ignore" | "timeout" | "ban";
  reason?: string;
  reportedUserId?: number;
  reporterId?: number;
  ticketId?: string;
  page?: number;
  limit?: number;
}

/** A ticket row in the unified staff browser (open + closed). */
export interface BrowseTicket {
  id: string;
  reason: BanReason | string;
  notes: string;
  /** Only on the report of an alliance chat message. */
  chat?: ChatReportContext;
  severe: boolean;
  resolution: "ignore" | "timeout" | "ban" | null;
  createdAt: string;
  resolvedAt: string | null;
  latitude: number;
  longitude: number;
  zoom: number;
  author: { userId: number; name: string; record: ReporterRecord };
  /** Other open reports: about the same player, and about others at the same place. */
  related: { player: number; place: number };
  reportedUser: { userId: number; name: string; banned: boolean; timedOut: boolean };
  moderator: { userId: number; name: string } | null;
  /** Reported user's pixels currently in the recycle bin. */
  pixelsErased: number;
  /** When those binned pixels become unrecoverable (null = none binned). */
  appealExpiresAt: string | null;
  /** Messages and staff notes in the ticket's conversation. */
  messageCount: number;
  /** The player who reported wrote last. */
  waiting: boolean;
  claimedBy: TicketClaimant | null;
}

export interface BrowseTicketsResponse {
  tickets: BrowseTicket[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
  status: 200;
}

/* ------------------------------------------------------------------ */
/* Moderation audit log (admin)                                       */
/* ------------------------------------------------------------------ */

export interface ModerationLogEntry {
  id: number;
  /** 0 = automatic/system. */
  actorId: number;
  actorName: string | null;
  action: string;
  targetUserId: number | null;
  targetName: string | null;
  /** Action-specific payload (counts, coords, reasons, deltas, batch ids…). */
  details: Record<string, unknown>;
  /** True when a PNG preview of the affected pixels is attached. */
  hasImage: boolean;
  createdAt: string;
}

export interface ModerationLogsResponse {
  logs: ModerationLogEntry[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

/** The icon presets the server accepts for an admin notification. */
export type AdminNotificationIcon =
  | "info"
  | "warning"
  | "maintenance"
  | "moderation"
  | "gift";

export interface AdminNotificationRequest {
  target: "user" | "all";
  userId?: number;
  icon: AdminNotificationIcon;
  title: string;
  message: string;
}

export interface PasswordResetResult {
  delivery: "email" | "discord" | "notification" | "manual";
  /** Present only for manual delivery — the admin shares it themselves. */
  url?: string;
}

/** Staff view of a user's profile (incl. deleted picture history). */
export interface StaffUserProfile {
  userId: number;
  loginName: string;
  nickname: string | null;
  displayName: string;
  picture: string | null;
  banned: boolean;
  timedOut: boolean;
  role: UserRole;
  pictures: Array<{ id: number; url: string; deleted: boolean }>;
}

export interface ModerationLogFilters {
  page?: number;
  limit?: number;
  action?: string;
  actorId?: number;
  targetUserId?: number;
}

/* ------------------------------------------------------------------ */
/* Errors                                                             */
/* ------------------------------------------------------------------ */

/** Standard server error shapes. */
export interface ApiErrorBody {
  error?: string;
  status?: number;
  err?: string;
  suspension?: "ban" | "timeout";
  /** Anti-bot: "turnstile" (human check failed), "challenge" or "ticket" (paint 428). */
  code?: string;
  /** Anti-bot paint 428 "challenge": the Turnstile site key to show. */
  siteKey?: string | null;
}

export class ApiError extends Error {
  readonly status: number;
  readonly body: ApiErrorBody | null;

  constructor(status: number, message: string, body: ApiErrorBody | null = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }

  get isUnauthorized(): boolean {
    return this.status === 401;
  }

  get isForbidden(): boolean {
    return this.status === 403;
  }

  get isRateLimited(): boolean {
    return this.status === 429;
  }

  /** 451 — suspended account (paint endpoint). */
  get isSuspension(): boolean {
    return this.status === 451;
  }

  /** 428 "challenge" — the paint waits for a human check (anti-bot step-up). */
  get needsHumanCheck(): boolean {
    return this.status === 428 && this.body?.code === "challenge";
  }

  /** 428 "ticket" — the paint ticket expired; fetch a new one and send again. */
  get needsPaintTicket(): boolean {
    return this.status === 428 && this.body?.code === "ticket";
  }

  /** 403 "vpn_blocked": the request came from a VPN, proxy or Tor address. Not a suspension. */
  get vpnBlocked(): boolean {
    return this.status === 403 && this.body?.code === "vpn_blocked";
  }

  /** 403 "link_required": this action needs a linked account (Group F). */
  get needsLink(): boolean {
    return this.status === 403 && this.body?.code === "link_required";
  }

  get suspension(): PaintSuspension | null {
    if (this.status !== 451 || !this.body) return null;
    return {
      err: this.body.err ?? "other",
      suspension: this.body.suspension ?? "ban",
    };
  }
}

/** POST /discord/bot-link/code: the code the player types after `/link` in Discord. */
export interface DiscordLinkCode {
  /** Eight characters shown as "ABCD-EFGH". */
  code: string;
  /** ISO time the code stops working (10 minutes after it was made). */
  expiresAt: string;
}

/* ---------------- Account templates ---------------- */

/** A template saved to the account, without its image (GET /me/templates). */
export interface TemplateMeta {
  id: number;
  name: string;
  /** SHA-256 of the image bytes, hex. */
  imageHash: string;
  imageMime: string;
  naturalW: number;
  naturalH: number;
  /** World pixel of the top-left corner. */
  gx: number;
  gy: number;
  w: number;
  h: number;
  opacity: number;
  visible: boolean;
  locked: boolean;
  aspectLock: boolean;
  easyPaint: boolean;
  /** Palette colours left out of the template. */
  disabled: number[];
  sortOrder: number;
  updatedAt: string;
}

export interface TemplateLimits {
  maxTemplates: number;
  maxImageBytes: number;
  maxImagePixels: number;
  maxSide: number;
}

export interface TemplateListResponse {
  templates: TemplateMeta[];
  limits: TemplateLimits;
}

/** POST /me/templates body; PUT takes any part of it. `image` is a data URL. */
export interface TemplateWriteRequest {
  name: string;
  image: string;
  gx: number;
  gy: number;
  w: number;
  h: number;
  opacity: number;
  visible: boolean;
  locked: boolean;
  aspectLock: boolean;
  easyPaint: boolean;
  disabled: number[];
  sortOrder?: number;
}

/** One account behind the same-IP count (GET /admin/users/same-ip). The address is never sent. */
export interface SameIpAccount {
  id: number;
  name: string;
  login_name: string;
  role: UserRole;
  banned: boolean;
  ban_reason: BanReason | null;
  timeout_until: string | null;
  pixels_painted: number;
  /** Which of that account's addresses matched: its latest, its sign-up one, or both. */
  match: "last" | "registration" | "both";
}

export interface SameIpAccounts {
  /** All matching accounts; `accounts` holds the first 100. */
  total: number;
  accounts: SameIpAccount[];
}

/** One player found by GET /admin/users/search. */
export interface AdminUserSearchResult {
  id: number;
  name: string;
  login_name: string;
  role: UserRole;
  banned: boolean;
  timeout_until: string | null;
  pixels_painted: number;
}

/* Group D: profiles, friends, showcase, achievements, streak, wrap-up, report status. */
export * from "./types-social";

/* Group B: past events, event leaderboards, template polls. */
export * from "./types-events-extra";
