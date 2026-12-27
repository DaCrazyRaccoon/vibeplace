/**
 * Mock server rules of Group F: account linking by a form that an admin
 * approves, and the rule that only linked accounts paint. mock.ts owns the
 * world, sign-in and persistence and hands this file the parts it needs
 * (LinkWorld). Server: services/link.ts, routes/link.ts.
 *
 * Dev server only: `?linking=required` in the URL turns the paint rule on,
 * `?linking=noform` turns the form off, `?linking=required-noform` does both
 * and `?linking=default` goes back (form on, rule off). The choice is kept.
 */
import { ApiError } from "./types";
import type { OpenplaceApi } from "./interface";
import { MOCK_DATASET } from "./mock-dataset";
import {
  LINK_REQUIRED_CODE,
  type AdminLinkRequest,
  type LinkAnswer,
  type LinkFormStatus,
  type LinkFormView,
  type LinkMethods,
  type MeLinkFields,
} from "./types-link";

const DAY_MS = 86_400_000;
export const MOCK_LINK_QUESTIONS = ["Who are you and how did you find this server?", "Who invited you?"];
export const MOCK_MAX_ANSWER = 500;
export const MOCK_MAX_STAFF_NOTE = 200;
export const MOCK_LINK_PAGE = 20;
const LINK_REQUIRED_MESSAGE = "Link your account to paint on this server.";

/** Server limits (services/link.ts): 5 questions of 120 characters. */
const MAX_QUESTIONS = 5;
const MAX_QUESTION = 120;
/** The server cuts a question at its limit, mid-word if it has to. */
const cutQuestion = (text: string) => text.slice(0, MAX_QUESTION).trim();

/** Stress data (?data=worst): five questions, each at the limit. */
const WORST_QUESTIONS = [
  "Who are you, how did you find this server, and which community, school, club, stream or friend sent you here? Tell us in full.",
  "Donaudampfschifffahrtsgesellschaftskapitänsmützenabzeichenherstellerverbandsvorsitzendenstellvertreterwahlordnungsparagraph?",
  "Kto Cię zaprosił na serwer i czy znasz zasady dotyczące malowania flag, logotypów oraz współpracy z innymi sojuszami na mapie?",
  "من دعاك إلى هذا الخادم وهل قرأت قواعد الرسم على الخريطة والتعاون مع التحالفات الأخرى قبل أن ترسل هذا الطلب إلى فريق الإدارة اليوم؟ شكرا",
  "Have you read https://example.com/rules/painting/alliances-and-templates?lang=en&section=linked-accounts-only and do you agree?",
]
  .map(cutQuestion)
  .slice(0, MAX_QUESTIONS);

/** The questions of this page load's dataset. Tests and the demo get MOCK_LINK_QUESTIONS. */
const QUESTIONS: string[] =
  MOCK_DATASET === "worst" ? WORST_QUESTIONS : MOCK_DATASET === "one" ? ["Who are you?"] : MOCK_LINK_QUESTIONS;

export interface MockLinkSettings {
  /** LINK_FORM_ENABLED */
  formEnabled: boolean;
  /** REQUIRE_LINKED_TO_PAINT */
  required: boolean;
  /** REQUIRE_LINKED_FOR_SOCIAL */
  social: boolean;
}

const LINK_MODES = {
  default: { formEnabled: true, required: false, social: false },
  required: { formEnabled: true, required: true, social: false },
  social: { formEnabled: true, required: false, social: true },
  noform: { formEnabled: false, required: false, social: false },
  "required-noform": { formEnabled: false, required: true, social: false },
} as const satisfies Record<string, MockLinkSettings>;
type LinkMode = keyof typeof LINK_MODES;
const LINK_MODE_KEY = "openplace:mock:linking";

/** ?linking= in the URL wins and is remembered; otherwise the stored choice (dev server only). */
function readLinkMode(): LinkMode {
  if (!import.meta.env.DEV || import.meta.env.MODE === "test") return "default";
  try {
    const fromUrl = new URLSearchParams(window.location.search).get("linking");
    if (fromUrl && fromUrl in LINK_MODES) {
      window.localStorage.setItem(LINK_MODE_KEY, fromUrl);
      return fromUrl as LinkMode;
    }
    const stored = window.localStorage.getItem(LINK_MODE_KEY);
    if (stored && stored in LINK_MODES) return stored as LinkMode;
  } catch {
    /* storage blocked */
  }
  return "default";
}

let settings: MockLinkSettings = { ...LINK_MODES[readLinkMode()] };

export function getMockLinkSettings(): MockLinkSettings {
  return settings;
}

/** Tests: switch the form and the paint rule. No argument = the defaults. */
export function setMockLinkSettings(next: Partial<MockLinkSettings> = LINK_MODES.default): void {
  settings = { ...settings, ...next };
}

interface MockLinkRequest {
  id: number;
  userId: number;
  answers: LinkAnswer[];
  status: "pending" | "approved" | "declined";
  staffNote: string | null;
  decidedBy: number | null;
  createdAt: string;
  decidedAt: string | null;
}

/** What the mock world keeps for this group (MockDB.linkForm; absent in older stored worlds). */
export interface MockLinkState {
  requests: MockLinkRequest[];
  /** Accounts with a form link (the server's UserLink rows). */
  linked: number[];
  nextId: number;
  /** The stress dataset this state was seeded for (absent in the demo). */
  dataset?: string;
}

/** The fields of a mock account this file reads. */
export interface LinkUser {
  id: number;
  username: string;
  nickname: string | null;
  role: string;
  banned: boolean;
  timeoutUntil: string | null;
  pixelsPainted: number;
  discordUserId: string | null;
  discord?: string | null;
  email?: string | null;
  emailVerified?: boolean;
  createdAt: string;
}

export interface LinkWorld {
  state(): MockLinkState;
  users(): LinkUser[];
  /** The signed-in account, or a 401. */
  me(): LinkUser;
  /** The signed-in admin, or a 403. */
  admin(): LinkUser;
  notify(userId: number, title: string, message: string): void;
  audit(action: string, userId: number, notes: string): void;
  save(): void;
  delay(): Promise<void>;
}

function fail(status: number, message: string, extra: Record<string, unknown> = {}): never {
  throw new ApiError(status, message, { error: message, status, ...extra });
}

/** The state of a fresh world. `demo` seeds one request of each kind. */
export function seedLinkState(demo: boolean, now = Date.now()): MockLinkState {
  const state: MockLinkState = { requests: [], linked: [], nextId: 1 };
  if (!demo) return MOCK_DATASET === "demo" ? state : seedStressState(state, now);
  const at = (daysAgo: number) => new Date(now - daysAgo * DAY_MS).toISOString();
  const answers = (first: string, second: string): LinkAnswer[] => [
    { question: MOCK_LINK_QUESTIONS[0], answer: first },
    { question: MOCK_LINK_QUESTIONS[1], answer: second },
  ];
  state.requests.push(
    {
      id: state.nextId++,
      userId: 6,
      answers: answers("Pixel Pro from the art club.", "The owner."),
      status: "approved",
      staffNote: null,
      decidedBy: 1,
      createdAt: at(9),
      decidedAt: at(8),
    },
    {
      id: state.nextId++,
      userId: 7,
      answers: answers("hi", "nobody"),
      status: "declined",
      staffNote: "Tell us who invited you.",
      decidedBy: 1,
      createdAt: at(3),
      decidedAt: at(2),
    },
    {
      id: state.nextId++,
      userId: 10,
      answers: answers("I am Newbie. I found the server on the school forum.\nI want to paint the school logo.", "Pixel Pro"),
      status: "pending",
      staffNote: null,
      decidedBy: null,
      createdAt: at(0.2),
      decidedAt: null,
    },
  );
  state.linked.push(6);
  return state;
}

const LONG_ANSWER =
  "Nazywam się Aleksandra Wiśniewska-Kowalczyk i od trzech lat prowadzę szkolne koło pikseli w Szczebrzeszynie. Serwer znalazłam przez forum naszej szkoły, a zaprosił mnie kolega z sojuszu. Chcemy razem namalować herb miasta, logo szkoły i flagę klasy, zawsze zgodnie z zasadami. ";
const LONG_LINK =
  "https://example.com/invite/szkolne-kolo-pikseli/2026/aleksandra.wisniewska-kowalczyk?ref=forum&campaign=herb-miasta-i-logo-szkoly&token=9f8e7d6c5b4a4c3d8e2f1a0b9c8d7e6f9f8e7d6c5b4a4c3d8e2f1a0b9c8d7e6f";
const UNBROKEN = "Donaudampfschifffahrtsgesellschaftskapitänsmützenabzeichenherstellerverband";

/** The worlds of ?data=worst|empty|one|huge. Every value is at a server limit or a realistic extreme. */
function seedStressState(state: MockLinkState, now: number): MockLinkState {
  state.dataset = MOCK_DATASET;
  const at = (daysAgo: number) => new Date(now - daysAgo * DAY_MS).toISOString();
  const full = (text: string) => text.repeat(Math.ceil(MOCK_MAX_ANSWER / text.length)).slice(0, MOCK_MAX_ANSWER).trim();
  const add = (userId: number, answers: LinkAnswer[], daysAgo: number, decided?: { approve: boolean; note?: string; by?: number; daysAgo: number }) => {
    state.requests.push({
      id: state.nextId++,
      userId,
      answers,
      status: decided ? (decided.approve ? "approved" : "declined") : "pending",
      staffNote: decided?.note ?? null,
      decidedBy: decided ? (decided.by ?? 1) : null,
      createdAt: at(daysAgo),
      decidedAt: decided ? at(decided.daysAgo) : null,
    });
    if (decided?.approve && !state.linked.includes(userId)) state.linked.push(userId);
  };
  const ask = (...answers: string[]): LinkAnswer[] => answers.map((answer, i) => ({ question: QUESTIONS[i % QUESTIONS.length]!, answer }));

  if (MOCK_DATASET === "one") {
    // One request, one question, a two-letter answer.
    add(4, ask("Jo"), 0);
    return state;
  }

  if (MOCK_DATASET === "huge") {
    // 45 approved, 45 declined, 300 waiting: 15 pages of pending, 20 of all.
    const sets = [
      () => ask("I am a friend of the owner.", "Pixel Pro"),
      () => ask(full(LONG_ANSWER), "Nobody"),
      () => ask("hi", LONG_LINK),
      () => ask("Line one\nLine two\n\nLine four", UNBROKEN),
    ];
    for (let i = 0; i < 45; i++) add(311 + i, sets[i % sets.length]!(), 60 - i, { approve: true, daysAgo: 59 - i });
    for (let i = 0; i < 45; i++) {
      add(356 + i, sets[i % sets.length]!(), 40 - (i % 30), { approve: false, note: i % 3 ? "Tell us who invited you." : undefined, daysAgo: 39 - (i % 30) });
    }
    for (let i = 0; i < 300; i++) add(11 + i, sets[i % sets.length]!(), 30 - i / 10);
    return state;
  }

  if (MOCK_DATASET !== "worst") return state; // "empty": no request at all

  const note = (text: string) => text.repeat(Math.ceil(MOCK_MAX_STAFF_NOTE / text.length)).slice(0, MOCK_MAX_STAFF_NOTE).trim();
  // Decided: a link that stands, a decline with a note at its limit (the player may
  // ask again), and a fresh decline by a staff account that is gone.
  add(6, ask("Pixel Pro from the art club.", "The owner.", "Tak.", "نعم", "Yes"), 9, { approve: true, daysAgo: 8 });
  add(
    10,
    ask("hi", "nobody", "-", "-", "no"),
    3,
    { approve: false, note: note("Podaj proszę, kto Cię zaprosił, i przeczytaj zasady: https://example.com/rules/painting/alliances-and-templates?lang=pl. "), daysAgo: 2 },
  );
  add(8, ask("?", "?", "?", "?", "?"), 0.2, { approve: false, note: note(UNBROKEN), by: 2_147_483_000, daysAgo: 0.1 });
  // Waiting: every answer at 500 characters (prose, one URL, one unbroken word, line breaks, RTL).
  add(
    4,
    ask(
      full(LONG_ANSWER),
      full(LONG_LINK),
      full(UNBROKEN),
      full("Tak.\nNie.\n\nMoże.\n"),
      full("نعم قرأت القواعد وأوافق عليها وسأرسم مع تحالفي فقط. "),
    ),
    0.3,
  );
  add(2, ask("J", "J", "J", "J", "J"), 0.25);
  add(5, ask("أنا محمد عبد الرحمن الفلاني من نادي الرسم.", "صديقي", "نعم", "نعم", "نعم"), 0.2);
  add(7, ask("👩‍👩‍👧‍👦🏳️‍🌈 Zoë 🦊🦊🦊", "🦊", "<b>bold</b> &amp; **stars**", "<script>alert(1)</script>", "  spaced   out  "), 0.15);
  add(2_147_483_647, ask("My account is gone.", "-", "-", "-", "-"), 0.12);
  // Linked by an older request, and asking again.
  add(6, ask(LONG_LINK, "The owner.", "Tak.", "نعم", "Yes"), 0.1);
  add(3, ask("Mod Raven.", "Staff", "Tak", "نعم", "Yes"), 0.08);
  add(9, ask("O'Neil", "Seán O'Brien-Ó Súilleabháin", "Tak", "نعم", "Yes"), 0.05);
  add(12, ask("Ólafur Darri Ólafsson", "dana", "Tak", "نعم", "Yes"), 0.02);
  add(13, ask("dana", "Ólafur", "tak", "نعم", "yes"), 0);
  return state;
}

/** A stored stress world from before this file had stress data gets it now. */
function stateOf(world: LinkWorld): MockLinkState {
  const state = world.state();
  if (MOCK_DATASET !== "demo" && state.dataset !== MOCK_DATASET) {
    Object.assign(state, seedStressState({ requests: [], linked: [], nextId: 1 }, Date.now()));
  }
  return state;
}

const nameOf = (user: LinkUser) => user.nickname || user.username;
const suspended = (user: LinkUser) => user.banned || (user.timeoutUntil != null && Date.parse(user.timeoutUntil) > Date.now());
const isStaff = (role: string) => role === "moderator" || role === "admin" || role === "owner";

function methodsOf(world: LinkWorld, user: LinkUser): LinkMethods {
  return {
    email: Boolean(user.email) && user.emailVerified === true,
    discord: user.discordUserId != null,
    form: stateOf(world).linked.includes(user.id),
  };
}

function latestOf(world: LinkWorld, userId: number): MockLinkRequest | undefined {
  return stateOf(world).requests.filter((row) => row.userId === userId).sort((a, b) => b.id - a.id)[0];
}

function statusOf(latest: MockLinkRequest | undefined, formLinked: boolean): LinkFormStatus {
  if (formLinked) return "approved";
  return latest?.status === "pending" || latest?.status === "declined" ? latest.status : "none";
}

function retryAtOf(latest: MockLinkRequest | undefined): string | null {
  if (latest?.status !== "declined" || !latest.decidedAt) return null;
  const at = Date.parse(latest.decidedAt) + DAY_MS;
  return at > Date.now() ? new Date(at).toISOString() : null;
}

/** What GET /me adds (server services/link.ts meLinkFields). */
export function mockMeLinkFields(world: LinkWorld, user: LinkUser): Required<MeLinkFields> {
  const methods = methodsOf(world, user);
  return {
    linked: methods.email || methods.discord || methods.form,
    linkMethods: methods,
    linkForm: { enabled: settings.formEnabled, status: settings.formEnabled || methods.form ? statusOf(latestOf(world, user.id), methods.form) : "none" },
    paintRequiresLink: settings.required,
    socialRequiresLink: settings.social,
    heldDroplets: settings.social && !(methods.email || methods.discord || methods.form) ? MOCK_HELD_DROPLETS : 0,
  };
}

/** What waits for an account that is not linked, with the social rule on. */
const MOCK_HELD_DROPLETS = 1250;
const SOCIAL_LINK_MESSAGE = "Link your account to do this.";
const SOCIAL_ACTIONS = [
  "createAlliance", "donateToAllianceTreasury", "postAllianceChat", "giveKudos", "setShowcase",
  "requestFriend", "voteEventPoll", "publishGalleryTemplate", "uploadProfilePicture",
] as const satisfies readonly (keyof OpenplaceApi)[];

/** Server middleware/linked.ts: these actions answer 403 "link_required" while the social rule holds the account back. */
export function lockSocialActions(api: OpenplaceApi, world: LinkWorld): OpenplaceApi {
  const locked: Partial<Record<keyof OpenplaceApi, unknown>> = {};
  for (const name of SOCIAL_ACTIONS) {
    const run = api[name] as (...args: unknown[]) => Promise<unknown>;
    locked[name] = async (...args: unknown[]) => {
      if (settings.social) {
        const user = world.me();
        const methods = methodsOf(world, user);
        if (!isStaff(user.role) && !methods.email && !methods.discord && !methods.form) {
          await world.delay();
          throw new ApiError(403, SOCIAL_LINK_MESSAGE, { error: SOCIAL_LINK_MESSAGE, code: LINK_REQUIRED_CODE, status: 403 });
        }
      }
      return run(...args);
    };
  }
  return { ...api, ...(locked as Partial<OpenplaceApi>) };
}

/** The paint 403 of an account that must link first, or null (server routes/pixel.ts). */
export function mockLinkRequiredError(world: LinkWorld, user: LinkUser): ApiError | null {
  if (!settings.required || isStaff(user.role)) return null;
  const methods = methodsOf(world, user);
  if (methods.email || methods.discord || methods.form) return null;
  return new ApiError(403, LINK_REQUIRED_MESSAGE, { error: LINK_REQUIRED_MESSAGE, code: LINK_REQUIRED_CODE, status: 403 });
}

/** True for an account with a form link (the admin user card). */
export function mockFormLinked(world: LinkWorld, userId: number): boolean {
  return stateOf(world).linked.includes(userId);
}

function view(world: LinkWorld, user: LinkUser): LinkFormView {
  const methods = methodsOf(world, user);
  const latest = latestOf(world, user.id);
  const status = statusOf(latest, methods.form);
  const shown = latest && latest.status === status ? latest : null;
  return {
    enabled: settings.formEnabled,
    questions: settings.formEnabled ? [...QUESTIONS] : [],
    maxAnswerLength: MOCK_MAX_ANSWER,
    linked: methods.email || methods.discord || methods.form,
    linkMethods: methods,
    offered: { email: true, discord: true, form: settings.formEnabled },
    paintRequiresLink: settings.required,
    status,
    request: shown
      ? {
          id: shown.id,
          status: shown.status,
          answers: shown.answers.map((row) => ({ ...row })),
          staffNote: shown.status === "declined" ? shown.staffNote : null,
          createdAt: shown.createdAt,
          decidedAt: shown.decidedAt,
        }
      : null,
    retryAt: methods.form ? null : retryAtOf(latest),
  };
}

// eslint-disable-next-line no-control-regex -- control characters are what this looks for
const CONTROL = /[\x00-\x1F\x7F-\x9F]/;
// eslint-disable-next-line no-control-regex -- the same, but a line break is fine in an answer
const CONTROL_BUT_NEWLINE = /[\x00-\x09\x0B-\x1F\x7F-\x9F]/;

function cleanAnswers(raw: unknown): LinkAnswer[] {
  if (!Array.isArray(raw) || raw.length !== QUESTIONS.length) fail(400, "Answer every question");
  return QUESTIONS.map((question, index) => {
    const value: unknown = (raw as unknown[])[index];
    if (typeof value !== "string") fail(400, "Answer every question");
    const answer = (value as string).replaceAll("\r\n", "\n").trim();
    if (!answer) fail(400, "Answer every question");
    if (answer.length > MOCK_MAX_ANSWER) fail(400, `An answer can have ${MOCK_MAX_ANSWER} characters at most`);
    if (CONTROL_BUT_NEWLINE.test(answer)) fail(400, "An answer has characters that cannot be used");
    return { question, answer };
  });
}

function cleanNote(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw !== "string") fail(400, "The note must be text");
  const note = (raw as string).trim();
  if (!note) return null;
  if (note.length > MOCK_MAX_STAFF_NOTE) fail(400, `The note can have ${MOCK_MAX_STAFF_NOTE} characters at most`);
  if (CONTROL.test(note)) fail(400, "The note has characters that cannot be used");
  return note;
}

type LinkApi = Pick<
  OpenplaceApi,
  | "getLinkForm"
  | "submitLinkForm"
  | "getAdminLinkRequests"
  | "getAdminLinkRequestsPending"
  | "approveLinkRequest"
  | "declineLinkRequest"
  | "removeFormLink"
>;

export function createLinkFormMock(world: LinkWorld): LinkApi {
  const byId = (id: number) => world.users().find((u) => u.id === id);
  const pendingCount = () => stateOf(world).requests.filter((row) => row.status === "pending").length;

  const adminRow = (row: MockLinkRequest): AdminLinkRequest => {
    const user = byId(row.userId);
    const staff = row.decidedBy == null ? undefined : byId(row.decidedBy);
    return {
      id: row.id,
      userId: row.userId,
      name: user ? nameOf(user) : null,
      username: user?.username ?? null,
      accountCreatedAt: user?.createdAt ?? null,
      pixelsPainted: user?.pixelsPainted ?? 0,
      banned: user?.banned ?? false,
      discord: user?.discordUserId ? (user.discord ?? null) : null,
      discordUserId: user?.discordUserId ?? null,
      formLinked: stateOf(world).linked.includes(row.userId),
      answers: row.answers.map((answer) => ({ ...answer })),
      status: row.status,
      staffNote: row.staffNote,
      decidedBy: row.decidedBy,
      decidedByName: staff ? nameOf(staff) : null,
      createdAt: row.createdAt,
      decidedAt: row.decidedAt,
    };
  };

  const decide = (id: number, approve: boolean, note: string | null) => {
    const admin = world.admin();
    if (!Number.isInteger(id) || id <= 0) fail(400, "Bad request id");
    const row = stateOf(world).requests.find((r) => r.id === id);
    if (!row) fail(404, "Request not found");
    if (row.status !== "pending") fail(409, "This request was decided already");
    row.status = approve ? "approved" : "declined";
    row.staffNote = approve ? null : note;
    row.decidedBy = admin.id;
    row.decidedAt = new Date().toISOString();
    if (approve) {
      if (!stateOf(world).linked.includes(row.userId)) stateOf(world).linked.push(row.userId);
      world.notify(row.userId, "Your account is linked", "Staff approved your link request.");
    } else {
      world.notify(
        row.userId,
        "Your link request was declined",
        note ? `Staff note: ${note} You can send a new request after 24 hours.` : "You can send a new request after 24 hours.",
      );
    }
    world.audit(approve ? "link-approve" : "link-decline", row.userId, note ?? "");
    world.save();
    return { success: true as const, userId: row.userId };
  };

  return {
    getLinkForm: async () => {
      await world.delay();
      return view(world, world.me());
    },

    submitLinkForm: async (answers) => {
      await world.delay();
      const user = world.me();
      if (suspended(user)) fail(403, "Suspended accounts cannot do this");
      if (!settings.formEnabled) fail(404, "The link form is not available on this server");
      const clean = cleanAnswers(answers);
      const methods = methodsOf(world, user);
      if (methods.email || methods.discord || methods.form) fail(409, "Your account is linked already");
      const latest = latestOf(world, user.id);
      if (latest?.status === "pending") fail(409, "Your request is waiting for review");
      const retryAt = retryAtOf(latest);
      if (retryAt) fail(409, "Your last request was declined. You can send a new one later.", { retryAt });
      const state = stateOf(world);
      state.requests.push({
        id: state.nextId++,
        userId: user.id,
        answers: clean,
        status: "pending",
        staffNote: null,
        decidedBy: null,
        createdAt: new Date().toISOString(),
        decidedAt: null,
      });
      world.save();
      return { success: true, ...view(world, user) };
    },

    getAdminLinkRequests: async (status = "pending", page = 1) => {
      await world.delay();
      world.admin();
      if (!["pending", "approved", "declined", "all"].includes(status)) fail(400, "Unknown status");
      if (!Number.isInteger(page) || page < 1) fail(400, "Bad page");
      const rows = world
        .state()
        .requests.filter((row) => status === "all" || row.status === status)
        .sort((a, b) => (status === "pending" ? a.id - b.id : b.id - a.id));
      return {
        requests: rows.slice((page - 1) * MOCK_LINK_PAGE, page * MOCK_LINK_PAGE).map(adminRow),
        page,
        pageSize: MOCK_LINK_PAGE,
        total: rows.length,
        pending: pendingCount(),
      };
    },

    getAdminLinkRequestsPending: async () => {
      await world.delay();
      world.admin();
      return { count: pendingCount() };
    },

    approveLinkRequest: async (id) => {
      await world.delay();
      return decide(id, true, null);
    },

    declineLinkRequest: async (id, note) => {
      await world.delay();
      world.admin();
      return decide(id, false, cleanNote(note));
    },

    removeFormLink: async (userId) => {
      await world.delay();
      const admin = world.admin();
      void admin;
      if (!Number.isInteger(userId) || userId <= 0) fail(400, "Bad user id");
      const state = stateOf(world);
      if (!state.linked.includes(userId)) fail(404, "This account has no form link");
      state.linked = state.linked.filter((id) => id !== userId);
      world.notify(userId, "Your account link was removed", "Staff removed the link of your account.");
      world.audit("link-remove", userId, "");
      world.save();
      return { success: true };
    },
  };
}
