/**
 * Mock server rules for the alliance social features (group A): chat,
 * activity feed, contribution table, levels, join requests, invite link
 * limits, the public alliance page and the alliance template on the member's
 * map. mock.ts owns the world and calls `createAllianceSocialMock` for the
 * API methods and the small helpers below from its own alliance methods.
 */
import { ApiError, BAN_REASON_MESSAGES } from "./types";
import type {
  AllianceActivityEntry,
  AllianceChatMessage,
  BanReason,
  ChatReportContext,
  AllianceContribution,
  AllianceInviteInfo,
  AllianceInviteLimits,
  AllianceLevelStep,
  SuccessResponse,
} from "./types";
import type { OpenplaceApi } from "./interface";
import { ALLIANCE_CHAT_MAX, ALLIANCE_LEVELS, ALLIANCE_REQUEST_MESSAGE_MAX, allianceLevel, levelDiscount } from "@/game/alliance";
import { MOCK_DATASET } from "./mock-dataset";

const CHAT_PAGE = 50;
const CHAT_KEEP = 500;
const ACTIVITY_PAGE = 50;
const ACTIVITY_KEEP = 500;
const REQUEST_MAX_OPEN = 3;
const DAY_MS = 86_400_000;

interface SocialInvite {
  createdAt: string;
  expiresAt: string | null;
  maxUses: number | null;
  uses: number;
}

/** Everything these rules keep; absent in older persisted worlds (seeded on first use). */
export interface AllianceSocialState {
  nextId: number;
  messages: { id: number; allianceId: number; userId: number; body: string; createdAt: string }[];
  activity: { id: number; allianceId: number; kind: string; userId: number | null; by?: number; data: Record<string, string | number>; createdAt: string }[];
  requests: { allianceId: number; userId: number; message: string | null; createdAt: string }[];
  /** Limits and uses by invite code. */
  invites: Record<string, SocialInvite>;
  /** Alliances that turned join requests off. */
  requestsOff: number[];
  /** Players who hid the alliance template on their map. */
  templateHidden: number[];
}

export interface SocialUser {
  id: number;
  username: string;
  nickname: string | null;
  picture: string | null;
  pixelsPainted: number;
  banned: boolean;
  timeoutUntil: string | null;
  allianceId: number | null;
  allianceRole: "admin" | "member";
  allianceJoinedAt?: string | null;
  paintDays?: Record<string, number>;
}

export interface SocialAlliance {
  id: number;
  name: string;
  description: string;
  hqLatitude: number | null;
  hqLongitude: number | null;
  hqPublic?: boolean;
  pixelsPainted: number;
  invites: string[];
  bannedUserIds: number[];
  treasuryLog?: { userId: number; kind: string; amount: number }[];
  avatar?: { hash: string } | null;
  banner?: { hash: string } | null;
  template?: { name: string; image: string; imageHash: string; imageMime: string; naturalW: number; naturalH: number; gx: number; gy: number; w: number; h: number; setAt: string } | null;
  createdAt: string;
}

export interface SocialDb {
  users: SocialUser[];
  alliances: SocialAlliance[];
  allianceSocial?: AllianceSocialState;
}

export interface SocialContext {
  db: () => SocialDb;
  currentUser: () => SocialUser;
  delay: () => Promise<void>;
  save: () => void;
  uuid: () => string;
  /** The template of an alliance as the mock world reads it (seeded on first read). */
  templateOf: (alliance: SocialAlliance) => SocialAlliance["template"];
  /** Files a player report (the limits of a player report apply) about a chat message. */
  fileChatReport: (report: { reportedUserId: number; reason: BanReason; notes: string; latitude: number; longitude: number }) => void;
  /** The notes of the chat reports the player filed. */
  chatReportNotesOf: (userId: number) => string[];
}

/** Server services/alliance-social.ts chatReportNotes: the message of a chat report, in the notes of its ticket. */
export function chatReportNotes(context: ChatReportContext): string {
  const lines = [
    `Alliance chat #${context.messageId} in alliance #${context.allianceId} "${context.allianceName.replace(/[\r\n]+/g, " ")}"`,
    `Message: ${JSON.stringify(context.body)}`,
  ];
  if (context.notes !== "") lines.push(`Notes: ${context.notes}`);
  return lines.join("\n");
}

/** Server chatReportContext: the chat message a ticket without an image is about, or null. */
export function chatReportContext(notes: string): ChatReportContext | null {
  const [head = "", message = "", ...rest] = notes.split("\n");
  const match = /^Alliance chat #(\d+) in alliance #(\d+) "(.*)"$/u.exec(head);
  if (!match || !message.startsWith("Message: ")) return null;
  let body: unknown;
  try {
    body = JSON.parse(message.slice("Message: ".length));
  } catch {
    return null;
  }
  if (typeof body !== "string") return null;
  const own = rest.join("\n");
  return {
    messageId: Number(match[1]),
    allianceId: Number(match[2]),
    allianceName: match[3] ?? "",
    body,
    notes: own.startsWith("Notes: ") ? own.slice("Notes: ".length) : "",
  };
}

const CHAT_REPORT_NOTES_MAX = 500;

function fail(status: number, error: string): never {
  throw new ApiError(status, error, { error, status });
}

const nameOf = (user: SocialUser | undefined) => (user ? user.nickname || user.username : "Unknown");
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

/** The social rows of the world, seeded with a little life for the first alliance. */
export function socialState(db: SocialDb): AllianceSocialState {
  if (db.allianceSocial) return db.allianceSocial;
  const state: AllianceSocialState = { nextId: 1, messages: [], activity: [], requests: [], invites: {}, requestsOff: [], templateHidden: [] };
  const first = db.alliances[0];
  if (first && MOCK_DATASET !== "demo") {
    seedStress(db, state, first);
  } else if (first) {
    const members = db.users.filter((u) => u.allianceId === first.id);
    const leader = members.find((u) => u.allianceRole === "admin") ?? members[0];
    const other = members.find((u) => u !== leader);
    if (leader) {
      state.activity.push({ id: state.nextId++, allianceId: first.id, kind: "level", userId: null, data: { level: allianceLevel(first.pixelsPainted) }, createdAt: ago(3 * DAY_MS) });
      state.messages.push({ id: state.nextId++, allianceId: first.id, userId: leader.id, body: "Welcome. The template is on the map, start at the top left.", createdAt: ago(5 * 3_600_000) });
    }
    if (leader && other) {
      state.activity.push({ id: state.nextId++, allianceId: first.id, kind: "join", userId: other.id, data: {}, createdAt: ago(2 * DAY_MS) });
      state.activity.push({ id: state.nextId++, allianceId: first.id, kind: "treasury", userId: leader.id, data: { kind: "avatar", amount: 5000 }, createdAt: ago(6 * DAY_MS / 7) });
      state.messages.push({ id: state.nextId++, allianceId: first.id, userId: other.id, body: "On it. I take the left edge.", createdAt: ago(4 * 3_600_000) });
      state.messages.push({ id: state.nextId++, allianceId: first.id, userId: leader.id, body: "Daily mission is almost done, 100 pixels to go.", createdAt: ago(40 * 60_000) });
    }
    const asking = db.users.find((u) => u.allianceId == null && u.username === "newbie");
    if (asking) state.requests.push({ allianceId: first.id, userId: asking.id, message: "I paint every evening. Can I join?", createdAt: ago(3 * 3_600_000) });
  }
  db.allianceSocial = state;
  return state;
}

/* Dev-only stress datasets (mock-dataset.ts). Every text is at most as long as the server takes. */

const STRESS_URL = "https://example.com/workspaces/vibeplace/alliances/wisniewska-kowalczyk/templates/q3-banner-final-v12?tab=comments&filter=unresolved";
const STRESS_PROSE =
  "Proszę wszystkich o pomoc przy lewym górnym rogu szablonu: ktoś co noc zamalowuje go na czarno, a my co rano odbudowujemy to samo miejsce. Zaczynamy od współrzędnych podanych w szablonie i idziemy w prawo, rząd po rzędzie, bez przerw. ";
const STRESS_MESSAGES = [
  "ok",
  STRESS_PROSE.repeat(2).slice(0, ALLIANCE_CHAT_MAX).trim(),
  `Template notes are here ${STRESS_URL}`,
  "هل يمكن لأحد أن يساعدني في الزاوية اليسرى العليا؟ شكرا لكم جميعا",
  "<script>alert(1)</script> &amp; **bold** <b>not bold</b>",
  "👩‍👩‍👧‍👦🏳️‍🌈🦊🔥🔥🔥 LET'S GOOOOO 🎉🎉🎉",
  "東京都渋谷区のピクセルアート共同制作プロジェクトは今夜二十一時に始まります。左上の角から右へ進んでください。",
  "k",
  // The longest message without a place to break.
  (STRESS_URL + "&").repeat(4).slice(0, ALLIANCE_CHAT_MAX),
  "A".repeat(ALLIANCE_CHAT_MAX),
];
const STRESS_REQUESTS = [
  STRESS_PROSE.slice(0, ALLIANCE_REQUEST_MESSAGE_MAX).trim(),
  (STRESS_URL + "&").repeat(2).slice(0, ALLIANCE_REQUEST_MESSAGE_MAX),
  null,
  "Hi",
  "أرسم كل مساء منذ ثلاث سنوات وأريد الانضمام إلى تحالفكم، هل يمكنني ذلك؟",
];
/** An account that is gone: the server answers "Unknown" for its name. */
const STRESS_GONE_USER = 999_999;

function seedStress(db: SocialDb, state: AllianceSocialState, alliance: SocialAlliance) {
  const members = db.users.filter((u) => u.allianceId === alliance.id);
  const me = members[0];
  const outside = db.users.filter((u) => u.allianceId == null);
  if (alliance.invites.length === 0) alliance.invites.push("9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f");
  const code = alliance.invites[0]!;
  if (!me) return;

  if (MOCK_DATASET === "one") {
    // One of each: a message, a feed row, a request, and a link used once of once.
    state.messages.push({ id: state.nextId++, allianceId: alliance.id, userId: me.id, body: "k", createdAt: ago(0) });
    state.activity.push({ id: state.nextId++, allianceId: alliance.id, kind: "level", userId: null, data: { level: 1 }, createdAt: ago(0) });
    if (outside[0]) state.requests.push({ allianceId: alliance.id, userId: outside[0].id, message: null, createdAt: ago(0) });
    state.invites[code] = { createdAt: alliance.createdAt, expiresAt: new Date(Date.now() + DAY_MS - 60_000).toISOString(), maxUses: 1, uses: 1 };
    return;
  }

  if (MOCK_DATASET === "huge") {
    // A big quiet alliance: no message, no feed row, sixty requests, seven-digit weeks.
    members.slice(0, 120).forEach((member, i) => {
      (member.paintDays ??= {})[new Date().toISOString().slice(0, 10)] = i === 0 ? 9_999_999 : i === 1 ? 1 : (member.id * 7919) % 9_000_000;
    });
    outside.slice(0, 60).forEach((asking, i) => {
      state.requests.push({ allianceId: alliance.id, userId: asking.id, message: STRESS_REQUESTS[i % STRESS_REQUESTS.length]!, createdAt: ago(i * 5 * 3_600_000) });
    });
    state.invites[code] = { createdAt: alliance.createdAt, expiresAt: null, maxUses: null, uses: 1_284 };
    return;
  }

  if (MOCK_DATASET !== "worst") return;
  // Removed players and an account that is gone wrote too.
  const authors = [...members.map((u) => u.id), ...alliance.bannedUserIds, STRESS_GONE_USER];
  const ages = [11 * 30 * DAY_MS, 12 * DAY_MS, 2 * DAY_MS, DAY_MS, 3_600_000, 60_000, 0];
  for (let i = 0; i < CHAT_KEEP; i++) {
    const left = CHAT_KEEP - 1 - i;
    state.messages.push({
      id: state.nextId++,
      allianceId: alliance.id,
      // The last ten are every kind of text once, every third of them mine.
      userId: left % 3 === 1 ? me.id : authors[(i * 7) % authors.length]!,
      body: STRESS_MESSAGES[left < 10 ? 9 - left : (i * 3) % STRESS_MESSAGES.length]!,
      createdAt: ago(left < ages.length ? ages[ages.length - 1 - left]! : 11 * 30 * DAY_MS + left * 60_000),
    });
  }
  const kinds = ["join", "leave", "removed", "restored", "promoted", "claim", "level", "template-set", "template-removed", "request-approved", "treasury", "from-a-newer-server"];
  const treasuryKinds = ["avatar", "banner", "hq-show", "hq-move", "from-a-newer-server"];
  for (let i = 0; i < ACTIVITY_KEEP; i++) {
    const left = ACTIVITY_KEEP - 1 - i;
    const kind = kinds[left % kinds.length]!;
    state.activity.push({
      id: state.nextId++,
      allianceId: alliance.id,
      kind,
      userId: kind === "level" ? null : authors[(left * 5) % authors.length]!,
      ...(["removed", "restored", "promoted", "request-approved"].includes(kind) ? { by: authors[(left * 3 + 1) % authors.length]! } : {}),
      data:
        kind === "claim"
          ? { reward: left === 5 ? 1 : 5_000 }
          : kind === "level"
            ? { level: 10 }
            : kind === "template-set"
              ? { name: "Wiśniewska-Kowalczyk alliance banner, final version 12 (do not move it, ask Bartholomew Fitzgerald of Northwind Industries Holdings first)" }
              : kind === "treasury"
                ? { kind: treasuryKinds[Math.floor(left / kinds.length) % treasuryKinds.length]!, amount: left < kinds.length ? 2_000_000_000 : 10_000 }
                : {},
      // Inside the 90 days the feed keeps, the newest a few seconds old.
      createdAt: ago(left === 0 ? 5_000 : Math.min(89 * DAY_MS, left * 4 * 3_600_000)),
    });
  }
  outside.forEach((asking, i) => {
    state.requests.push({ allianceId: alliance.id, userId: asking.id, message: STRESS_REQUESTS[i % STRESS_REQUESTS.length]!, createdAt: ago(i === 0 ? 0 : i * 40 * DAY_MS) });
  });
  // Past its date and out of uses at once.
  state.invites[code] = { createdAt: alliance.createdAt, expiresAt: ago(2 * DAY_MS), maxUses: 50, uses: 50 };
}

/** One row of the activity feed (mock.ts calls this from join, leave, remove and so on). */
export function socialLog(db: SocialDb, allianceId: number, kind: string, userId: number | null, by?: number, data: Record<string, string | number> = {}) {
  const state = socialState(db);
  state.activity.push({ id: state.nextId++, allianceId, kind, userId, ...(by != null ? { by } : {}), data, createdAt: new Date().toISOString() });
  const mine = state.activity.filter((row) => row.allianceId === allianceId);
  if (mine.length > ACTIVITY_KEEP) {
    const drop = new Set(mine.slice(0, mine.length - ACTIVITY_KEEP).map((row) => row.id));
    state.activity = state.activity.filter((row) => !drop.has(row.id));
  }
}

function inviteOf(db: SocialDb, alliance: SocialAlliance, uuid: () => string): { code: string; invite: SocialInvite } {
  const state = socialState(db);
  if (alliance.invites.length === 0) alliance.invites.push(uuid());
  const code = alliance.invites[0]!;
  const invite = (state.invites[code] ??= { createdAt: alliance.createdAt, expiresAt: null, maxUses: null, uses: 0 });
  return { code, invite };
}

/** A join by invite link: refuses a link past its date or out of uses (410), else counts the use. */
export function consumeMockInvite(db: SocialDb, code: string) {
  const state = socialState(db);
  const invite = (state.invites[code] ??= { createdAt: new Date().toISOString(), expiresAt: null, maxUses: null, uses: 0 });
  if (invite.expiresAt && Date.parse(invite.expiresAt) <= Date.now()) fail(410, "This invite link has expired");
  if (invite.maxUses != null && invite.uses >= invite.maxUses) fail(410, "This invite link has no uses left");
  invite.uses += 1;
}

/** A player joined an alliance: the feed row, and their open requests go. */
export function socialJoined(db: SocialDb, allianceId: number, userId: number, approvedBy?: number) {
  const state = socialState(db);
  state.requests = state.requests.filter((row) => row.userId !== userId);
  socialLog(db, allianceId, approvedBy == null ? "join" : "request-approved", userId, approvedBy);
}

/** An alliance is gone: its rows go. */
export function socialDissolved(db: SocialDb, allianceId: number) {
  const state = socialState(db);
  state.messages = state.messages.filter((row) => row.allianceId !== allianceId);
  state.activity = state.activity.filter((row) => row.allianceId !== allianceId);
  state.requests = state.requests.filter((row) => row.allianceId !== allianceId);
}

function levelFields(pixels: number) {
  const level = allianceLevel(pixels);
  const top = (step: number) => step >= ALLIANCE_LEVELS.length;
  const levels: AllianceLevelStep[] = ALLIANCE_LEVELS.map((needed, index) => ({
    level: index + 1,
    pixels: needed,
    discountPercent: levelDiscount(index + 1),
    paybackMultiplier: top(index + 1) ? 2 : 1,
    crest: top(index + 1),
  }));
  return { level, levelStart: ALLIANCE_LEVELS[level - 1]!, nextLevelAt: ALLIANCE_LEVELS[level] ?? null, discountPercent: levelDiscount(level), paybackMultiplier: top(level) ? 2 : 1, levels };
}

/** What GET /alliance adds for these features. */
export function allianceSocialExtras(db: SocialDb, user: SocialUser, alliance: SocialAlliance) {
  const state = socialState(db);
  const latest = state.messages.filter((row) => row.allianceId === alliance.id).at(-1);
  return {
    ...levelFields(alliance.pixelsPainted),
    acceptRequests: !state.requestsOff.includes(alliance.id),
    chatLatestId: latest?.id ?? 0,
    ...(user.allianceRole === "admin" ? { requests: state.requests.filter((row) => row.allianceId === alliance.id).length } : {}),
  };
}

function cleanText(value: unknown, max: number, what: string): string {
  if (typeof value !== "string") fail(400, `${what} must be text`);
  const text = value.trim();
  if (text.length === 0) fail(400, `${what} is empty`);
  if ([...text].length > max) fail(400, `${what} too long (max ${max} characters)`);
  if ([...text].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)) fail(400, `${what} contains characters that are not allowed`);
  return text;
}

const EXPIRY_DAYS: unknown[] = [null, 1, 7];
const MAX_USES: unknown[] = [null, 1, 10, 50];

type SocialMethods = Pick<
  OpenplaceApi,
  | "getAllianceChat"
  | "postAllianceChat"
  | "deleteAllianceChatMessage"
  | "reportAllianceChatMessage"
  | "getAllianceActivity"
  | "getAllianceContributions"
  | "getAllianceInvite"
  | "updateAllianceInvite"
  | "regenerateAllianceInvite"
  | "getAllianceJoinRequests"
  | "approveAllianceJoinRequest"
  | "declineAllianceJoinRequest"
  | "setAllianceAcceptRequests"
  | "getMyAllianceJoinRequests"
  | "requestToJoinAlliance"
  | "withdrawAllianceJoinRequest"
  | "getAllianceTemplatePlacement"
  | "setAllianceTemplateHidden"
  | "getPublicAlliance"
>;

export function createAllianceSocialMock(ctx: SocialContext): SocialMethods {
  const member = () => {
    const user = ctx.currentUser();
    const db = ctx.db();
    const alliance = db.alliances.find((a) => a.id === user.allianceId);
    if (!alliance) fail(403, "Forbidden");
    return { user, alliance, db, state: socialState(db) };
  };
  const leader = () => {
    const mine = member();
    if (mine.user.allianceRole !== "admin") fail(403, "Forbidden");
    return mine;
  };
  const ok: SuccessResponse = { success: true };
  const userById = (db: SocialDb, id: number) => db.users.find((u) => u.id === id);
  const reportedIds = (userId: number) => new Set(ctx.chatReportNotesOf(userId).map((notes) => chatReportContext(notes)?.messageId));
  const messageView = (db: SocialDb, row: AllianceSocialState["messages"][number], reported?: Set<number | undefined>): AllianceChatMessage => {
    const author = userById(db, row.userId);
    return {
      id: row.id,
      userId: row.userId,
      name: nameOf(author),
      ...(author?.picture ? { picture: author.picture } : {}),
      body: row.body,
      createdAt: row.createdAt,
      ...(reported?.has(row.id) ? { reported: true } : {}),
    };
  };
  const inviteView = (code: string, invite: SocialInvite): AllianceInviteInfo => ({ code, ...invite });
  const limitsOf = (limits: AllianceInviteLimits | undefined) => {
    const days = limits?.expiresInDays ?? null;
    const maxUses = limits?.maxUses ?? null;
    if (!EXPIRY_DAYS.includes(days) || !MAX_USES.includes(maxUses)) fail(400, "Bad Request");
    return { expiresAt: days == null ? null : new Date(Date.now() + days * DAY_MS).toISOString(), maxUses };
  };

  return {
    getAllianceChat: async (before) => {
      await ctx.delay();
      const { user, alliance, db, state } = member();
      const rows = state.messages.filter((row) => row.allianceId === alliance.id && (before == null || row.id < before));
      const reported = reportedIds(user.id);
      return {
        messages: rows.slice(-CHAT_PAGE).map((row) => messageView(db, row, reported)),
        hasMore: rows.length > CHAT_PAGE,
        canModerate: user.allianceRole === "admin",
      };
    },

    postAllianceChat: async (body) => {
      await ctx.delay();
      const { user, alliance, db, state } = member();
      const suspended = user.banned || (!!user.timeoutUntil && Date.parse(user.timeoutUntil) > Date.now());
      if (suspended) fail(403, "Suspended accounts cannot post in the chat");
      const text = cleanText(body, ALLIANCE_CHAT_MAX, "Message");
      const row = { id: state.nextId++, allianceId: alliance.id, userId: user.id, body: text, createdAt: new Date().toISOString() };
      state.messages.push(row);
      const mine = state.messages.filter((entry) => entry.allianceId === alliance.id);
      if (mine.length > CHAT_KEEP) {
        const drop = new Set(mine.slice(0, mine.length - CHAT_KEEP).map((entry) => entry.id));
        state.messages = state.messages.filter((entry) => !drop.has(entry.id));
      }
      ctx.save();
      return { message: messageView(db, row) };
    },

    deleteAllianceChatMessage: async (id) => {
      await ctx.delay();
      const { user, alliance, state } = member();
      const row = state.messages.find((entry) => entry.id === id && entry.allianceId === alliance.id);
      if (!row) fail(404, "Not Found");
      if (user.allianceRole !== "admin" && row.userId !== user.id) fail(403, "Forbidden");
      state.messages = state.messages.filter((entry) => entry !== row);
      ctx.save();
      return ok;
    },

    reportAllianceChatMessage: async (id, report) => {
      await ctx.delay();
      const { user, alliance, state } = member();
      const suspended = user.banned || (!!user.timeoutUntil && Date.parse(user.timeoutUntil) > Date.now());
      if (suspended) fail(403, "Suspended accounts cannot report messages");
      const reason = report?.reason ?? "inappropriate-content";
      if (reason === "ip-list" || !(reason in BAN_REASON_MESSAGES)) fail(400, "Invalid reason");
      if (report?.notes !== undefined && typeof report.notes !== "string") fail(400, "Invalid notes");
      const notes = (report?.notes ?? "").replace(/\s+/g, " ").trim();
      if ([...notes].length > CHAT_REPORT_NOTES_MAX) fail(400, `Notes must be at most ${CHAT_REPORT_NOTES_MAX} characters`);
      const row = state.messages.find((entry) => entry.id === id && entry.allianceId === alliance.id);
      if (!row) fail(404, "Not Found");
      if (row.userId === user.id) fail(400, "You cannot report your own message");
      if (reportedIds(user.id).has(id)) fail(409, "You already reported this message");
      ctx.fileChatReport({
        reportedUserId: row.userId,
        reason,
        latitude: alliance.hqLatitude ?? 0,
        longitude: alliance.hqLongitude ?? 0,
        notes: chatReportNotes({ messageId: id, allianceId: alliance.id, allianceName: alliance.name, body: row.body, notes }),
      });
      return ok;
    },

    getAllianceActivity: async (before) => {
      await ctx.delay();
      const { alliance, db, state } = member();
      const rows = state.activity
        .filter((row) => row.allianceId === alliance.id && (before == null || row.id < before) && Date.now() - Date.parse(row.createdAt) < 90 * DAY_MS)
        .sort((a, b) => b.id - a.id);
      const entries: AllianceActivityEntry[] = rows.slice(0, ACTIVITY_PAGE).map((row) => ({
        id: row.id,
        kind: row.kind,
        userId: row.userId,
        name: row.userId == null ? null : nameOf(userById(db, row.userId)),
        ...(row.by != null ? { byId: row.by, byName: nameOf(userById(db, row.by)) } : {}),
        data: { ...row.data },
        createdAt: row.createdAt,
      }));
      return { entries, hasMore: rows.length > ACTIVITY_PAGE };
    },

    getAllianceContributions: async (sort) => {
      await ctx.delay();
      const { alliance, db } = member();
      const order = sort === "donated" ? "donated" : "week";
      const from = new Date(Math.floor(Date.now() / DAY_MS) * DAY_MS - 7 * DAY_MS).toISOString().slice(0, 10);
      const members: AllianceContribution[] = db.users
        .filter((u) => u.allianceId === alliance.id)
        .map((u) => ({
          userId: u.id,
          name: nameOf(u),
          ...(u.picture ? { picture: u.picture } : {}),
          role: u.allianceRole,
          joinedAt: u.allianceJoinedAt ?? null,
          weekPixels: Object.entries(u.paintDays ?? {}).reduce((sum, [day, count]) => (day >= from ? sum + count : sum), 0),
          donated: (alliance.treasuryLog ?? []).reduce((sum, row) => (row.userId === u.id && row.kind === "donate" ? sum + row.amount : sum), 0),
        }));
      const [first, second] = order === "donated" ? (["donated", "weekPixels"] as const) : (["weekPixels", "donated"] as const);
      members.sort((a, b) => b[first] - a[first] || b[second] - a[second] || a.userId - b.userId);
      return { sort: order, members: members.slice(0, 100) };
    },

    getAllianceInvite: async () => {
      await ctx.delay();
      const { alliance, db } = leader();
      const { code, invite } = inviteOf(db, alliance, ctx.uuid);
      ctx.save();
      return inviteView(code, invite);
    },

    updateAllianceInvite: async (limits) => {
      await ctx.delay();
      const { alliance, db } = leader();
      const next = limitsOf(limits);
      const { code, invite } = inviteOf(db, alliance, ctx.uuid);
      Object.assign(invite, next);
      ctx.save();
      return inviteView(code, invite);
    },

    regenerateAllianceInvite: async (limits) => {
      await ctx.delay();
      const { alliance, state } = leader();
      const next = limitsOf(limits);
      for (const old of alliance.invites) delete state.invites[old];
      const code = ctx.uuid();
      alliance.invites = [code];
      const invite: SocialInvite = { createdAt: new Date().toISOString(), ...next, uses: 0 };
      state.invites[code] = invite;
      ctx.save();
      return inviteView(code, invite);
    },

    getAllianceJoinRequests: async () => {
      await ctx.delay();
      const { alliance, db, state } = leader();
      return {
        acceptRequests: !state.requestsOff.includes(alliance.id),
        requests: state.requests
          .filter((row) => row.allianceId === alliance.id)
          .map((row) => {
            const asking = userById(db, row.userId);
            return {
              userId: row.userId,
              name: nameOf(asking),
              ...(asking?.picture ? { picture: asking.picture } : {}),
              pixelsPainted: asking?.pixelsPainted ?? 0,
              message: row.message,
              createdAt: row.createdAt,
            };
          }),
      };
    },

    approveAllianceJoinRequest: async (userId) => {
      await ctx.delay();
      const { user, alliance, db, state } = leader();
      const row = state.requests.find((entry) => entry.allianceId === alliance.id && entry.userId === userId);
      const asking = userById(db, userId);
      if (!row || !asking) fail(404, "Not Found");
      if (alliance.bannedUserIds.includes(userId)) fail(409, "This player was removed from the alliance. Allow them back first");
      if (asking.allianceId != null) {
        state.requests = state.requests.filter((entry) => entry !== row);
        ctx.save();
        fail(409, "This player joined another alliance");
      }
      asking.allianceId = alliance.id;
      asking.allianceRole = "member";
      asking.allianceJoinedAt = new Date().toISOString();
      socialJoined(db, alliance.id, userId, user.id);
      ctx.save();
      return ok;
    },

    declineAllianceJoinRequest: async (userId) => {
      await ctx.delay();
      const { alliance, state } = leader();
      const before = state.requests.length;
      state.requests = state.requests.filter((entry) => !(entry.allianceId === alliance.id && entry.userId === userId));
      if (state.requests.length === before) fail(404, "Not Found");
      ctx.save();
      return ok;
    },

    setAllianceAcceptRequests: async (acceptRequests) => {
      await ctx.delay();
      const { alliance, state } = leader();
      if (typeof acceptRequests !== "boolean") fail(400, "Bad Request");
      state.requestsOff = state.requestsOff.filter((id) => id !== alliance.id);
      if (!acceptRequests) state.requestsOff.push(alliance.id);
      ctx.save();
      return { success: true, acceptRequests };
    },

    getMyAllianceJoinRequests: async () => {
      await ctx.delay();
      const user = ctx.currentUser();
      const db = ctx.db();
      const requests = socialState(db)
        .requests.filter((row) => row.userId === user.id)
        .flatMap((row) => {
          const alliance = db.alliances.find((a) => a.id === row.allianceId);
          return alliance ? [{ allianceId: alliance.id, name: alliance.name, message: row.message, createdAt: row.createdAt }] : [];
        });
      return { requests, max: REQUEST_MAX_OPEN };
    },

    requestToJoinAlliance: async (allianceId, message) => {
      await ctx.delay();
      const user = ctx.currentUser();
      const db = ctx.db();
      const state = socialState(db);
      if (user.banned || (!!user.timeoutUntil && Date.parse(user.timeoutUntil) > Date.now())) fail(403, "Suspended accounts cannot ask to join an alliance");
      const text = message == null || message.trim() === "" ? null : cleanText(message, ALLIANCE_REQUEST_MESSAGE_MAX, "Message");
      const alliance = db.alliances.find((a) => a.id === allianceId);
      if (!alliance) fail(404, "Not Found");
      if (state.requestsOff.includes(allianceId)) fail(403, "This alliance does not accept join requests");
      if (alliance.bannedUserIds.includes(user.id)) fail(403, "You cannot ask to join this alliance");
      if (user.allianceId != null) fail(409, "You are already in an alliance");
      const open = state.requests.filter((row) => row.userId === user.id);
      if (open.some((row) => row.allianceId === allianceId)) fail(409, "Already requested");
      if (open.length >= REQUEST_MAX_OPEN) fail(409, `You have ${REQUEST_MAX_OPEN} open join requests. Withdraw one first`);
      state.requests.push({ allianceId, userId: user.id, message: text, createdAt: new Date().toISOString() });
      ctx.save();
      return ok;
    },

    withdrawAllianceJoinRequest: async (allianceId) => {
      await ctx.delay();
      const user = ctx.currentUser();
      const state = socialState(ctx.db());
      const before = state.requests.length;
      state.requests = state.requests.filter((row) => !(row.allianceId === allianceId && row.userId === user.id));
      if (state.requests.length === before) fail(404, "Not Found");
      ctx.save();
      return ok;
    },

    getAllianceTemplatePlacement: async () => {
      await ctx.delay();
      const { user, alliance, state } = member();
      const template = ctx.templateOf(alliance);
      if (!template) return { template: null, hidden: state.templateHidden.includes(user.id) };
      const { name, imageHash, imageMime, naturalW, naturalH, gx, gy, w, h, setAt } = template;
      return { template: { name, imageHash, imageMime, naturalW, naturalH, gx, gy, w, h, setAt }, hidden: state.templateHidden.includes(user.id) };
    },

    setAllianceTemplateHidden: async (hidden) => {
      await ctx.delay();
      const { user, state } = member();
      if (typeof hidden !== "boolean") fail(400, "Bad Request");
      state.templateHidden = state.templateHidden.filter((id) => id !== user.id);
      if (hidden) state.templateHidden.push(user.id);
      ctx.save();
      return { success: true, hidden };
    },

    getPublicAlliance: async (id) => {
      await ctx.delay();
      const db = ctx.db();
      const alliance = db.alliances.find((a) => a.id === id);
      if (!alliance) fail(404, "Not Found");
      const members = db.users.filter((u) => u.allianceId === alliance.id);
      const shown = alliance.hqPublic === true && alliance.hqLatitude != null && alliance.hqLongitude != null;
      return {
        id: alliance.id,
        name: alliance.name,
        description: alliance.description,
        avatarHash: alliance.avatar?.hash ?? null,
        bannerHash: alliance.banner?.hash ?? null,
        level: allianceLevel(alliance.pixelsPainted),
        members: members.length,
        pixelsPainted: alliance.pixelsPainted,
        rank: db.alliances.filter((a) => a.pixelsPainted > alliance.pixelsPainted).length + 1,
        createdAt: alliance.createdAt,
        hq: shown ? { latitude: alliance.hqLatitude!, longitude: alliance.hqLongitude! } : null,
        acceptRequests: !socialState(db).requestsOff.includes(alliance.id),
        topMembers: [...members]
          .sort((a, b) => b.pixelsPainted - a.pixelsPainted || a.id - b.id)
          .slice(0, 10)
          .map((u) => ({ id: u.id, name: nameOf(u), pixelsPainted: u.pixelsPainted })),
        // The mock: the alliance with the most pixels holds two cities.
        regions:
          db.alliances.filter((a) => a.pixelsPainted >= 2000).sort((a, b) => b.pixelsPainted - a.pixelsPainted)[0]?.id === alliance.id
            ? [
                { cityId: 1, name: "Paris", since: new Date(Date.now() - 5 * 86_400_000).toISOString(), share: 41, latitude: 48.8566, longitude: 2.3522 },
                { cityId: 2, name: "Lyon", since: new Date(Date.now() - 2 * 86_400_000).toISOString(), share: 28, latitude: 45.764, longitude: 4.8357 },
              ]
            : [],
      };
    },
  };
}
