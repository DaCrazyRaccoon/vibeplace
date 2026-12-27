/**
 * Adapter contract (audit T-18, owner decision Q19): ONE assertion set runs
 * against both adapters.
 *
 * - mock adapter: createMockClient() on a freshly seeded mock world per test
 *   (resetMockDB). Seeded accounts: 1 admin, 2 demo, 3 moderator,
 *   4 griefer (banned, "griefing"), 5 timeout (2-day timeout), 8 botfarm1.
 *   Alliance 1 "Owls" holds admin (its leader) and demo. Tickets tkt-0001 to
 *   tkt-0003 are open (two against griefer); tkt-0004 is resolved.
 * - real client: createRealClient() with a stubbed fetch that answers like
 *   the backend. Every scripted answer names the backend file that sends it.
 *
 * When the mock drifts from the server, the mock half of a case fails.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMockClient, resetMockDB } from "@/api/mock";
import { createRealClient } from "@/api/client";
import type { OpenplaceApi } from "@/api/interface";
import { ApiError, type PaletteEntry, type ReportUserRequest } from "@/api/types";
import { builtInColors } from "../helpers/palette";

type Account = "admin" | "moderator" | "demo" | "griefer" | "timeout" | "owner";

/** One scripted server answer, matched on method and path (query ignored). */
interface Answer {
  method: "GET" | "POST" | "PATCH";
  path: string;
  status: number;
  body: unknown;
}

interface ContractCase {
  name: string;
  /** Mock world: the seeded account signed in before `run` (none = signed out). */
  as?: Account;
  /** Real client: what the server answers. */
  server: Answer[];
  run: (api: OpenplaceApi) => Promise<void>;
}

const PARIS_TILE = { tileX: 1037, tileY: 704 };

const REPORT: Omit<ReportUserRequest, "image"> = {
  reportedUserId: 8,
  latitude: -23.5475,
  longitude: -46.6361,
  zoom: 13,
  reason: "bot",
  notes: "Paints a perfect line every second.",
};

const MEMBER_KEYS = [
  "allianceJoinedAt",
  "allianceRole",
  "banned",
  "createdAt",
  "id",
  "name",
  "nickname",
  "pixelsPainted",
  "role",
];

async function rejection(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    return error as ApiError;
  }
  throw new Error("expected the call to reject with an ApiError, but it resolved");
}

function keysOf(value: object): string[] {
  return Object.keys(value).sort();
}

/** A GET /moderator/tickets row in the server's shape (src/routes/moderator.ts). */
function serverTicketRow(id: string, reportedUserId: number, authorId: number) {
  return {
    id,
    author: { userId: authorId, name: `user${authorId}`, discord: null, country: "US", banned: false, role: "user", reportedCount: 1, pixelsPainted: 0 },
    reportedUser: {
      userId: reportedUserId,
      id: reportedUserId,
      name: `user${reportedUserId}`,
      discord: null,
      country: "US",
      banned: false,
      role: "user",
      picture: null,
      reportedCount: 2,
      timeoutCount: 0,
      pixelsPainted: 120,
      lastTimeoutReason: null,
    },
    createdAt: "2026-09-26T08:00:00.000Z",
    reports: [
      {
        id,
        reportedLatitude: 48.85,
        reportedLongitude: 2.35,
        zoom: 14,
        reason: "griefing",
        notes: "Scribbles over the flag.",
        imageUrl: "",
        createdAt: "2026-09-26T08:00:00.000Z",
        userId: reportedUserId,
        reportedByName: `user${authorId}`,
        reportedByPicture: null,
        reportedBy: authorId,
        reportedCount: 2,
        timeoutCount: 0,
        lastTimeoutReason: null,
        sameIpAccounts: 0,
        pixelsPainted: 120,
        allianceId: 0,
        allianceName: "",
      },
    ],
  };
}

const cases: ContractCase[] = [
  {
    name: "a banned player signs in and sees the suspension",
    server: [
      // src/routes/auth.ts POST /login: "Banned users MAY sign in"; only deleted/disabled get 403.
      { method: "POST", path: "/login", status: 200, body: { success: true } },
      // src/routes/me.ts GET /me (services/user.ts getUserProfile).
      { method: "GET", path: "/me", status: 200, body: { id: 4, name: "Suspended Griefer", role: "user", banned: true, suspensionReason: "griefing" } },
    ],
    run: async (api) => {
      expect(await api.login({ username: "griefer", password: "any-password" })).toEqual({ success: true });
      const me = await api.getMe();
      expect(me.banned).toBe(true);
      expect(me.suspensionReason).toBe("griefing");
    },
  },
  {
    name: "a favourite folder with a blank name answers 400",
    as: "demo",
    server: [
      // src/routes/favorite-folders.ts POST /favorite-folder: favoriteFolderName refuses it.
      { method: "POST", path: "/favorite-folder", status: 400, body: { error: "Invalid folder name", status: 400 } },
    ],
    run: async (api) => {
      const error = await rejection(api.createFavoriteFolder("   "));
      expect(error.status).toBe(400);
      expect(error.message).toBe("Invalid folder name");
    },
  },
  {
    name: "importing an unknown gallery template answers 404",
    as: "demo",
    server: [
      // src/routes/template-gallery.ts POST /gallery/:id/import: hidden or missing entry.
      { method: "POST", path: "/gallery/999/import", status: 404, body: { error: "Gallery template not found", status: 404 } },
    ],
    run: async (api) => {
      const error = await rejection(api.importGalleryTemplate(999));
      expect(error.status).toBe(404);
      expect(error.message).toBe("Gallery template not found");
    },
  },
  {
    name: "the author's own gallery import is not counted",
    as: "demo",
    server: [
      // src/services/template-gallery.ts countImport: never the author.
      { method: "POST", path: "/gallery/3/import", status: 200, body: { imports: 5, counted: false } },
    ],
    run: async (api) => {
      expect(await api.importGalleryTemplate(3)).toEqual({ imports: 5, counted: false });
    },
  },
  {
    name: "a banned player's paint answers 451 with the ban suspension",
    as: "griefer",
    server: [
      // src/routes/pixel.ts POST /:season/pixel/:tileX/:tileY: banned → 451 { err, suspension: "ban" }.
      { method: "POST", path: `/s0/pixel/${PARIS_TILE.tileX}/${PARIS_TILE.tileY}`, status: 451, body: { err: "griefing", suspension: "ban" } },
    ],
    run: async (api) => {
      const error = await rejection(api.paint("s0", PARIS_TILE.tileX, PARIS_TILE.tileY, { colors: [5], coords: [10, 10] }));
      expect(error.status).toBe(451);
      expect(error.suspension).toEqual({ err: "griefing", suspension: "ban" });
    },
  },
  {
    name: "a timed-out player's paint answers 451 with the timeout suspension",
    as: "timeout",
    server: [
      // src/routes/pixel.ts: timeoutUntil in the future → 451 { err, suspension: "timeout" }.
      { method: "POST", path: `/s0/pixel/${PARIS_TILE.tileX}/${PARIS_TILE.tileY}`, status: 451, body: { err: "multi-accounting", suspension: "timeout" } },
    ],
    run: async (api) => {
      const error = await rejection(api.paint("s0", PARIS_TILE.tileX, PARIS_TILE.tileY, { colors: [5], coords: [10, 10] }));
      expect(error.status).toBe(451);
      expect(error.suspension?.suspension).toBe("timeout");
    },
  },
  {
    name: "a report without an image answers 400",
    as: "demo",
    server: [
      // src/routes/report-user.ts makeTicket: no uploaded file → 400 "Image is required".
      { method: "POST", path: "/report-user", status: 400, body: { error: "Image is required", status: 400 } },
    ],
    run: async (api) => {
      const error = await rejection(api.reportUser({ ...REPORT, image: undefined as unknown as Blob }));
      expect(error.status).toBe(400);
      expect(error.message).toBe("Image is required");
    },
  },
  {
    name: "resolving an unknown ticket answers 404",
    as: "moderator",
    server: [
      // src/routes/moderator.ts POST /moderator/set-ticket-status: no row → 404.
      { method: "POST", path: "/moderator/set-ticket-status", status: 404, body: { error: "Ticket not found", status: 404 } },
    ],
    run: async (api) => {
      const error = await rejection(api.setTicketStatus({ ticketId: "no-such-ticket", status: "ignore" }));
      expect(error.status).toBe(404);
      expect(error.message).toBe("Ticket not found");
    },
  },
  {
    name: "resolving a resolved ticket answers 409",
    as: "moderator",
    server: [
      // src/routes/moderator.ts POST /moderator/set-ticket-status: resolution set → 409.
      { method: "POST", path: "/moderator/set-ticket-status", status: 409, body: { error: "Ticket already resolved", status: 409 } },
    ],
    run: async (api) => {
      const error = await rejection(
        api.setTicketStatus({ ticketId: "tkt-0004-0000-4000-8000-000000000004", status: "ban" }),
      );
      expect(error.status).toBe(409);
      expect(error.message).toBe("Ticket already resolved");
    },
  },
  {
    name: "a moderator cannot punish an admin",
    as: "moderator",
    server: [
      // src/routes/moderator.ts POST /moderator/users/punish: admin target → 403.
      { method: "POST", path: "/moderator/users/punish", status: 403, body: { error: "Administrators cannot be banned or timed out", status: 403 } },
    ],
    run: async (api) => {
      const error = await rejection(api.staffPunish(1, "ban", "griefing"));
      expect(error.status).toBe(403);
      expect(error.message).toBe("Administrators cannot be banned or timed out");
    },
  },
  {
    name: "the moderator queue has one row per reported player",
    as: "moderator",
    server: [
      // src/routes/moderator.ts GET /moderator/tickets: one row per player with open reports.
      {
        method: "GET",
        path: "/moderator/tickets",
        status: 200,
        body: {
          tickets: [{ ...serverTicketRow("t-3", 4, 6), reports: [...serverTicketRow("t-3", 4, 6).reports, ...serverTicketRow("t-1", 4, 2).reports] }, serverTicketRow("t-2", 8, 7), serverTicketRow("t-4", 9, 7)],
          pagination: { page: 1, limit: 20, total: 3, totalPages: 1 },
          status: 200,
        },
      },
    ],
    run: async (api) => {
      const page = await api.getModeratorTickets(1, 20);
      expect(page.pagination.total).toBe(3);
      expect(page.tickets.map((row) => row.reportedUser?.userId).sort()).toEqual([4, 8, 9]);
      expect(page.tickets.find((row) => row.reportedUser?.userId === 4)?.reports).toHaveLength(2);
      for (const row of page.tickets) {
        expect(row.reports[0].id).toBe(row.id);
      }
    },
  },
  {
    name: "alliance search rows carry only id, name and pixelsPainted",
    as: "admin",
    server: [
      // src/routes/admin.ts GET /admin/alliances/search: select { id, name, pixelsPainted }.
      { method: "GET", path: "/admin/alliances/search", status: 200, body: { results: [{ id: 1, name: "Owls", pixelsPainted: 24000 }] } },
    ],
    run: async (api) => {
      const { results } = await api.searchAdminAlliances("Owls");
      expect(results.length).toBeGreaterThan(0);
      for (const row of results) expect(keysOf(row)).toEqual(["id", "name", "pixelsPainted"]);
    },
  },
  {
    name: "the full alliance view has the server's member projection and raw ban rows",
    as: "admin",
    server: [
      // src/routes/alliance.ts POST /alliance/ban (services/alliance.ts banUser).
      { method: "POST", path: "/alliance/ban", status: 200, body: { success: true } },
      // src/routes/admin.ts GET /admin/alliances/:id/full (audit B-64).
      {
        method: "GET",
        path: "/admin/alliances/1/full",
        status: 200,
        body: {
          id: 1,
          name: "Owls",
          description: "Night-shift painters.",
          hqLatitude: 52.52,
          hqLongitude: 13.405,
          pixelsPainted: 24000,
          members: [
            { id: 1, name: "admin", nickname: "Site Admin", role: "admin", allianceRole: "admin", allianceJoinedAt: null, pixelsPainted: 42000, banned: false, createdAt: "2026-06-28T00:00:00.000Z" },
          ],
          bannedUsers: [{ id: 7, userId: 2, allianceId: 1, createdAt: "2026-09-26T08:00:00.000Z" }],
          createdAt: "2026-07-08T00:00:00.000Z",
          updatedAt: "2026-09-24T00:00:00.000Z",
          membersCount: 1,
          ownerId: 1,
          ownerName: "Site Admin",
        },
      },
    ],
    run: async (api) => {
      await api.banAllianceMember(2);
      const full = await api.getAdminAllianceFull(1);
      const members = full.members ?? [];
      expect(members.length).toBeGreaterThan(0);
      for (const member of members) expect(keysOf(member)).toEqual(MEMBER_KEYS);
      expect(full.membersCount).toBe(members.length);
      const owner = members.find((m) => m.allianceRole === "admin") ?? members[0];
      expect(full.ownerId).toBe(owner.id);
      expect(full.ownerName).toBe(owner.nickname || owner.name);
      const bans = full.bannedUsers ?? [];
      expect(bans.map((row) => row.userId)).toEqual([2]);
      for (const row of bans) expect(keysOf(row)).toEqual(["allianceId", "createdAt", "id", "userId"]);
    },
  },
  {
    name: "banning an alliance's members answers success, banned, skipped and failed",
    as: "admin",
    server: [
      // src/routes/admin.ts POST /admin/alliances/ban-all: staff are skipped; success = no failures.
      { method: "POST", path: "/admin/alliances/ban-all", status: 200, body: { success: true, banned: 1, skipped: 1, failed: [] } },
    ],
    run: async (api) => {
      expect(await api.banAllianceMembers(1)).toEqual({ success: true, banned: 1, skipped: 1, failed: [] });
    },
  },
  {
    name: "a player cannot read the pixel-area painter map",
    as: "demo",
    server: [
      // src/middleware/auth.ts requireRole (moderatorMiddleware on src/routes/moderator.ts pixel-area): 403.
      { method: "GET", path: `/moderator/pixel-area/s0/${PARIS_TILE.tileX}/${PARIS_TILE.tileY}`, status: 403, body: { error: "Forbidden", status: 403 } },
    ],
    run: async (api) => {
      const error = await rejection(api.getPixelArea("s0", PARIS_TILE.tileX, PARIS_TILE.tileY, 0, 0, 9, 9));
      expect(error.status).toBe(403);
    },
  },
  {
    name: "link codes for the Discord bot are off where the server has no bot key",
    as: "demo",
    server: [
      // src/routes/bot.ts GET /discord/bot-link: always 200; enabled only with BOT_API_KEY.
      { method: "GET", path: "/discord/bot-link", status: 200, body: { enabled: false } },
      // src/routes/bot.ts POST /discord/bot-link/code: 503 while off, before any other check.
      { method: "POST", path: "/discord/bot-link/code", status: 503, body: { error: "Discord linking is not configured", status: 503 } },
    ],
    run: async (api) => {
      expect(await api.getDiscordBotLink()).toEqual({ enabled: false });
      const error = await rejection(api.createDiscordLinkCode());
      expect(error.status).toBe(503);
      expect(error.message).toBe("Discord linking is not configured");
    },
  },
  {
    name: "signup refuses a password shorter than 8 characters",
    server: [
      // src/routes/auth.ts POST /register: password.length < 8 → 400.
      { method: "POST", path: "/register", status: 400, body: { error: "Password must be at least 8 characters long" } },
    ],
    run: async (api) => {
      const error = await rejection(
        api.register({ username: "newpainter", password: "short", email: "new@example.test", rulesAccepted: true, ageConfirmed: true }),
      );
      expect(error.status).toBe(400);
      expect(error.message).toBe("Password must be at least 8 characters long");
    },
  },
  {
    name: "the palette lists the 63 built-in colours, 32..63 premium at 2000 droplets",
    server: [
      // src/routes/palette.ts GET /palette: public, the stored list or the built-in colours.
      { method: "GET", path: "/palette", status: 200, body: { version: 1, colors: builtInColors() } },
    ],
    run: async (api) => {
      const palette = await api.getPalette();
      expect(typeof palette.version).toBe("number");
      expect(palette.colors.map((c) => c.id)).toEqual(Array.from({ length: 63 }, (_, i) => i + 1));
      expect(keysOf(palette.colors[0])).toEqual(["custom", "enabled", "hex", "id", "name", "paid", "price"]);
      expect(palette.colors[0]).toEqual({ id: 1, name: "Black", hex: "#000000", paid: false, price: 0, enabled: true, custom: false });
      expect(palette.colors[31]).toEqual({ id: 32, name: "Medium Gray", hex: "#AAAAAA", paid: true, price: 2000, enabled: true, custom: false });
    },
  },
  {
    name: "the owner adds a colour and gets it back with the next free id",
    as: "owner",
    server: [
      // src/routes/palette.ts POST /owner/palette: the new colour, id = last id + 1, custom and enabled.
      {
        method: "POST",
        path: "/owner/palette",
        status: 200,
        body: { color: { id: 64, name: "Mint", hex: "#AAFFCC", paid: true, price: 500, enabled: true, custom: true } satisfies PaletteEntry },
      },
    ],
    run: async (api) => {
      expect(await api.addPaletteColor({ name: "Mint", hex: "#AAFFCC", paid: true, price: 500 })).toEqual({
        color: { id: 64, name: "Mint", hex: "#AAFFCC", paid: true, price: 500, enabled: true, custom: true },
      });
    },
  },
  {
    name: "an admin who is not the owner cannot change the palette",
    as: "admin",
    server: [
      // src/routes/palette.ts: the owner routes answer 403 to every other role.
      { method: "POST", path: "/owner/palette", status: 403, body: { error: "Forbidden", status: 403 } },
      { method: "PATCH", path: "/owner/palette/32", status: 403, body: { error: "Forbidden", status: 403 } },
    ],
    run: async (api) => {
      expect((await rejection(api.addPaletteColor({ name: "Mint", hex: "#AAFFCC", paid: false, price: 0 }))).status).toBe(403);
      expect((await rejection(api.updatePaletteColor(32, { paid: false }))).status).toBe(403);
    },
  },
  {
    name: "a built-in colour keeps its colour value",
    as: "owner",
    server: [
      // src/routes/palette.ts PATCH /owner/palette/:id: hex and enabled are for custom colours only.
      {
        method: "PATCH",
        path: "/owner/palette/7",
        status: 400,
        body: { error: "A built-in colour keeps its colour value and cannot be retired", status: 400 },
      },
    ],
    run: async (api) => {
      const error = await rejection(api.updatePaletteColor(7, { hex: "#010203" }));
      expect(error.status).toBe(400);
      expect(error.message).toBe("A built-in colour keeps its colour value and cannot be retired");
    },
  },
  {
    name: "my alliance carries its treasury, its images, the prices and the headquarters bonus",
    as: "demo",
    server: [
      // src/routes/alliance.ts GET /alliance (alliance additions contract: constants are sent, never hard-coded).
      {
        method: "GET",
        path: "/alliance",
        status: 200,
        body: {
          id: 1,
          name: "Owls",
          description: "",
          hq: { latitude: 52.52, longitude: 13.405 },
          members: 2,
          pixelsPainted: 124000,
          role: "member",
          createdAt: "2026-07-08T00:00:00.000Z",
          updatedAt: "2026-09-24T00:00:00.000Z",
          treasury: 12500,
          hqPublic: false,
          avatarHash: "abc",
          bannerHash: null,
          // Group A: 124,000 pixels are level 3, which pays 10% less.
          costs: { avatar: 4500, banner: 9000, hqShow: 9000, hqMove: 4500 },
          baseCosts: { avatar: 5000, banner: 10000, hqShow: 10000, hqMove: 5000 },
          discountPercent: 10,
          level: 3,
          levelStart: 50000,
          nextLevelAt: 150000,
          levels: [
            { level: 1, pixels: 0, discountPercent: 0, paybackMultiplier: 1, crest: false },
            { level: 2, pixels: 10000, discountPercent: 5, paybackMultiplier: 1, crest: false },
            { level: 3, pixels: 50000, discountPercent: 10, paybackMultiplier: 1, crest: false },
          ],
          acceptRequests: true,
          chatLatestId: 4,
          hqBonus: { radius: 500, pixelsPerDroplet: 20 },
        },
      },
    ],
    run: async (api) => {
      const alliance = await api.getMyAlliance();
      expect(Number.isInteger(alliance.treasury)).toBe(true);
      expect(typeof alliance.hqPublic).toBe("boolean");
      expect(alliance.bannerHash).toBeNull();
      expect(typeof alliance.avatarHash).toBe("string");
      expect(alliance.costs).toEqual({ avatar: 4500, banner: 9000, hqShow: 9000, hqMove: 4500 });
      expect(alliance.baseCosts).toEqual({ avatar: 5000, banner: 10000, hqShow: 10000, hqMove: 5000 });
      expect(alliance).toMatchObject({ level: 3, levelStart: 50000, nextLevelAt: 150000, discountPercent: 10, acceptRequests: true });
      expect(alliance.levels?.slice(0, 3)).toEqual([
        { level: 1, pixels: 0, discountPercent: 0, paybackMultiplier: 1, crest: false },
        { level: 2, pixels: 10000, discountPercent: 5, paybackMultiplier: 1, crest: false },
        { level: 3, pixels: 50000, discountPercent: 10, paybackMultiplier: 1, crest: false },
      ]);
      expect(Number.isInteger(alliance.chatLatestId)).toBe(true);
      // A member is not told how many players ask to join.
      expect(alliance.requests).toBeUndefined();
      expect(alliance.hqBonus).toEqual({ radius: 500, pixelsPerDroplet: 20 });
    },
  },
  {
    name: "the alliance chat, its activity and the public page have the same shape (group A)",
    as: "demo",
    server: [
      // src/routes/alliance-social.ts
      {
        method: "GET",
        path: "/alliance/chat",
        status: 200,
        body: {
          messages: [{ id: 2, userId: 1, name: "Site Admin", body: "Welcome.", createdAt: "2026-09-25T00:00:00.000Z" }],
          hasMore: false,
          canModerate: false,
        },
      },
      {
        method: "GET",
        path: "/alliance/activity",
        status: 200,
        body: {
          entries: [{ id: 3, kind: "join", userId: 2, name: "Demo Painter", data: {}, createdAt: "2026-09-25T00:00:00.000Z" }],
          hasMore: false,
        },
      },
      {
        method: "GET",
        path: "/alliances/1",
        status: 200,
        body: {
          id: 1,
          name: "Owls",
          description: "",
          avatarHash: "abc",
          bannerHash: null,
          level: 3,
          members: 2,
          pixelsPainted: 124000,
          rank: 2,
          createdAt: "2026-07-08T00:00:00.000Z",
          hq: null,
          acceptRequests: true,
          topMembers: [{ id: 1, name: "Site Admin", pixelsPainted: 90000 }],
        },
      },
    ],
    run: async (api) => {
      const chat = await api.getAllianceChat();
      expect(keysOf(chat)).toEqual(["canModerate", "hasMore", "messages"]);
      expect(chat.canModerate).toBe(false);
      expect(chat.messages.length).toBeGreaterThan(0);
      for (const message of chat.messages) {
        expect(keysOf(message).filter((key) => key !== "picture")).toEqual(["body", "createdAt", "id", "name", "userId"]);
      }
      const activity = await api.getAllianceActivity();
      expect(keysOf(activity)).toEqual(["entries", "hasMore"]);
      for (const entry of activity.entries) {
        expect(keysOf(entry).filter((key) => key !== "byId" && key !== "byName")).toEqual(["createdAt", "data", "id", "kind", "name", "userId"]);
      }
      const page = await api.getPublicAlliance(1);
      // "regions" is optional (older servers send none).
      expect(keysOf(page).filter((key) => key !== "regions")).toEqual([
        "acceptRequests",
        "avatarHash",
        "bannerHash",
        "createdAt",
        "description",
        "hq",
        "id",
        "level",
        "members",
        "name",
        "pixelsPainted",
        "rank",
        "topMembers",
      ]);
      // The Owls do not show their headquarters on the map: the page does not say where it is.
      expect(page).toMatchObject({ id: 1, name: "Owls", level: 3, hq: null, acceptRequests: true });
      for (const member of page.topMembers) expect(keysOf(member)).toEqual(["id", "name", "pixelsPainted"]);
    },
  },
  {
    name: "the treasury lists its entries newest first, gifts positive and spending negative",
    as: "demo",
    server: [
      // src/routes/alliance.ts GET /alliance/treasury: 50 entries at most.
      {
        method: "GET",
        path: "/alliance/treasury",
        status: 200,
        body: {
          treasury: 12500,
          entries: [
            { id: 3, userId: 2, name: "Demo Painter", kind: "donate", amount: 2500, createdAt: "2026-09-25T00:00:00.000Z" },
            { id: 2, userId: 1, name: "Site Admin", kind: "avatar", amount: -5000, createdAt: "2026-09-20T00:00:00.000Z" },
          ],
        },
      },
    ],
    run: async (api) => {
      const { treasury, entries } = await api.getAllianceTreasury();
      expect(treasury).toBe(12500);
      expect(entries.length).toBeGreaterThan(1);
      for (const entry of entries) {
        expect(keysOf(entry)).toEqual(["amount", "createdAt", "id", "kind", "name", "userId"]);
        expect(entry.amount > 0).toBe(entry.kind === "donate");
      }
      const times = entries.map((entry) => new Date(entry.createdAt).getTime());
      expect(times).toEqual([...times].sort((a, b) => b - a));
    },
  },
  {
    name: "a gift of more droplets than I have answers 403",
    as: "demo",
    server: [
      // src/routes/alliance.ts POST /alliance/treasury/donate: integer 1..own droplets.
      { method: "POST", path: "/alliance/treasury/donate", status: 403, body: { error: "Not enough droplets", status: 403 } },
    ],
    run: async (api) => {
      expect((await rejection(api.donateToAllianceTreasury(10_000_000))).status).toBe(403);
    },
  },
  {
    name: "a gift that is not a whole number of droplets answers 400",
    as: "demo",
    server: [
      { method: "POST", path: "/alliance/treasury/donate", status: 400, body: { error: "Bad amount", status: 400 } },
    ],
    run: async (api) => {
      expect((await rejection(api.donateToAllianceTreasury(1.5))).status).toBe(400);
    },
  },
  {
    name: "the goals are nine achievements and a daily and a weekly mission",
    as: "demo",
    server: [
      // src/routes/alliance.ts GET /alliance/progress.
      {
        method: "GET",
        path: "/alliance/progress",
        status: 200,
        body: {
          achievements: ["pixels-100k", "pixels-1m", "pixels-10m", "members-10", "members-25", "members-50", "active-5", "active-15", "active-30"].map(
            (key) => ({ key, kind: key.split("-")[0], goal: 10, progress: 2, reward: 100, done: false, claimed: false }),
          ),
          missions: [
            { key: "daily-2k", period: "daily", goal: 2000, progress: 2000, reward: 50, myPixels: 180, minPixels: 50, done: true, claimed: false, endsAt: "2026-09-27T00:00:00.000Z" },
            { key: "weekly-20k", period: "weekly", goal: 20000, progress: 6000, reward: 300, myPixels: 330, minPixels: 300, done: false, claimed: false, endsAt: "2026-09-28T00:00:00.000Z" },
          ],
        },
      },
    ],
    run: async (api) => {
      const { achievements, missions } = await api.getAllianceProgress();
      expect(achievements.map((row) => row.key)).toEqual([
        "pixels-100k", "pixels-1m", "pixels-10m", "members-10", "members-25", "members-50", "active-5", "active-15", "active-30",
      ]);
      for (const row of achievements) {
        expect(keysOf(row)).toEqual(["claimed", "done", "goal", "key", "kind", "progress", "reward"]);
        expect(row.progress).toBeLessThanOrEqual(row.goal);
      }
      expect(missions.map((row) => [row.key, row.period, row.goal, row.minPixels])).toEqual([
        ["daily-2k", "daily", 2000, 50],
        ["weekly-20k", "weekly", 20000, 300],
      ]);
      for (const row of missions) {
        expect(keysOf(row)).toEqual(["claimed", "done", "endsAt", "goal", "key", "minPixels", "myPixels", "period", "progress", "reward"]);
        expect(row.progress).toBeLessThanOrEqual(row.goal);
        expect(Number.isNaN(new Date(row.endsAt).getTime())).toBe(false);
      }
    },
  },
  {
    name: "claiming an unknown reward answers 400",
    as: "demo",
    server: [
      // src/routes/alliance.ts POST /alliance/progress/claim: unknown key or not done → 400.
      { method: "POST", path: "/alliance/progress/claim", status: 400, body: { error: "Unknown reward", status: 400 } },
    ],
    run: async (api) => {
      expect((await rejection(api.claimAllianceReward("no-such-goal"))).status).toBe(400);
    },
  },
  {
    name: "a member cannot show the headquarters on the map",
    as: "demo",
    server: [
      // src/routes/alliance.ts POST /alliance/hq/show: leader only.
      { method: "POST", path: "/alliance/hq/show", status: 403, body: { error: "Forbidden", status: 403 } },
    ],
    run: async (api) => {
      expect((await rejection(api.showAllianceHeadquarters())).status).toBe(403);
    },
  },
  {
    name: "the public headquarters list needs no sign-in and carries id, name, place and avatar",
    server: [
      // src/routes/alliance.ts GET /alliances/hq (public, cached 60 s).
      { method: "GET", path: "/alliances/hq", status: 200, body: [{ id: 2, name: "Foxes", latitude: 35.6812, longitude: 139.7671, avatarHash: null }] },
    ],
    run: async (api) => {
      const rows = await api.getAllianceHqs();
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) expect(keysOf(row)).toEqual(["avatarHash", "id", "latitude", "longitude", "name"]);
    },
  },
  {
    name: "an admin deletes an alliance image",
    as: "admin",
    server: [
      // src/routes/admin.ts POST /admin/alliances/image-delete (logged, no refund).
      { method: "POST", path: "/admin/alliances/image-delete", status: 200, body: { success: true } },
    ],
    run: async (api) => {
      expect(await api.deleteAllianceImage(1, "avatar")).toEqual({ success: true });
    },
  },
  /* ---------------- Group D: profiles, friends, streak, wrap-up, report status ---------------- */
  {
    name: "a public profile needs no sign-in and carries no private field",
    server: [
      // src/routes/users.ts GET /users/:id (services/profile.ts publicProfile).
      {
        method: "GET",
        path: "/users/2",
        status: 200,
        body: {
          id: 2, name: "demo", equippedFlag: 0, level: 12, pixelsPainted: 1500, rank: 4, milestone: 1000, alliance: { id: 1, name: "Owls" },
          memberSince: "2026-01", streak: { current: 4, best: 4 },
          achievements: [{ code: "pixels", tiers: [1000, 10000], tier: 1, unlockedAt: "2026-02-01T00:00:00.000Z" }],
          showcase: [], acceptsFriendRequests: true,
        },
      },
    ],
    run: async (api) => {
      const profile = await api.getUserProfile(2);
      if (profile.suspended) throw new Error("expected a shown profile");
      expect(profile.id).toBe(2);
      expect(profile.alliance).toEqual({ id: 1, name: "Owls" });
      expect(profile.streak).toEqual({ current: expect.any(Number), best: expect.any(Number) });
      expect(profile.own).toBeUndefined();
      expect(profile.friend).toBeUndefined();
      for (const item of profile.achievements) expect(item.progress).toBeUndefined();
      for (const key of ["email", "role", "country", "discord", "droplets", "banned"]) expect(Object.keys(profile)).not.toContain(key);
    },
  },
  {
    name: "the profile of a banned account is its name and nothing else",
    server: [
      // src/services/profile.ts publicProfile: banned → { id, name, suspended }.
      { method: "GET", path: "/users/4", status: 200, body: { id: 4, name: "griefer", suspended: true } },
    ],
    run: async (api) => {
      const profile = await api.getUserProfile(4);
      expect(keysOf(profile)).toEqual(["id", "name", "suspended"]);
    },
  },
  {
    name: "an unknown profile answers 404",
    server: [{ method: "GET", path: "/users/99999", status: 404, body: { error: "User not found", status: 404 } }],
    run: async (api) => {
      expect((await rejection(api.getUserProfile(99_999))).status).toBe(404);
    },
  },
  {
    name: "the friends list has friends, both request lists and the limits",
    as: "demo",
    server: [
      // src/routes/users.ts GET /friends (services/friends.ts friendsView).
      {
        method: "GET",
        path: "/friends",
        status: 200,
        body: {
          friends: [{ id: 6, name: "Pixel Pro", equippedFlag: 110, online: true, since: "2026-01-01T00:00:00.000Z" }],
          incoming: [{ id: 10, name: "Newbie", equippedFlag: 0, createdAt: "2026-01-02T00:00:00.000Z" }],
          outgoing: [],
          limits: { friends: 200, outgoing: 50 },
        },
      },
    ],
    run: async (api) => {
      const view = await api.getFriends();
      expect(keysOf(view)).toEqual(["friends", "incoming", "limits", "outgoing"]);
      expect(view.limits).toEqual({ friends: 200, outgoing: 50 });
      expect(view.friends.length).toBeGreaterThan(0);
      // Online friends first.
      expect(view.friends.map((f) => f.online)).toEqual([...view.friends.map((f) => f.online)].sort((a, b) => Number(b) - Number(a)));
      expect(view.incoming.map((r) => r.id)).toContain(10);
    },
  },
  {
    name: "a friend request to oneself answers 400",
    as: "demo",
    server: [{ method: "POST", path: "/friends/request", status: 400, body: { error: "You cannot add yourself", status: 400 } }],
    run: async (api) => {
      expect((await rejection(api.requestFriend(2))).status).toBe(400);
    },
  },
  {
    name: "the streak reward needs a pixel painted today",
    as: "moderator",
    server: [{ method: "POST", path: "/me/streak/claim", status: 400, body: { error: "Paint a pixel today to claim", status: 400 } }],
    run: async (api) => {
      expect((await rejection(api.claimStreak())).status).toBe(400);
    },
  },
  {
    name: "my reports carry a status and never the moderator",
    as: "demo",
    server: [
      // src/routes/report-user.ts GET /report-user/mine (services/ticket.ts listMine).
      {
        method: "GET",
        path: "/report-user/mine",
        status: 200,
        body: { reports: [{ id: "t1", createdAt: "2026-01-01T00:00:00.000Z", reportedUserId: 4, reportedName: "griefer", reason: "griefing", status: "review", messages: [], canAnswer: true }], page: 1, pageSize: 20, total: 1 },
      },
    ],
    run: async (api) => {
      const list = await api.getMyReports();
      expect(keysOf(list)).toEqual(["page", "pageSize", "reports", "total"]);
      expect(list.pageSize).toBe(20);
      for (const report of list.reports) {
        expect(keysOf(report)).toEqual(["canAnswer", "createdAt", "id", "messages", "reason", "reportedName", "reportedUserId", "status"]);
        expect(["review", "action", "none"]).toContain(report.status);
      }
    },
  },
  /* Group F: account linking (src/routes/link.ts, services/link.ts). */
  {
    name: "the link form shows its questions and the caller's own state",
    as: "demo",
    server: [
      {
        method: "GET",
        path: "/me/link-form",
        status: 200,
        body: {
          enabled: true,
          questions: ["Who are you and how did you find this server?"],
          maxAnswerLength: 500,
          linked: false,
          linkMethods: { email: false, discord: false, form: false },
          offered: { email: false, discord: false, form: true },
          paintRequiresLink: false,
          status: "none",
          request: null,
          retryAt: null,
        },
      },
    ],
    run: async (api) => {
      const view = await api.getLinkForm();
      expect(keysOf(view)).toEqual(["enabled", "linkMethods", "linked", "maxAnswerLength", "offered", "paintRequiresLink", "questions", "request", "retryAt", "status"]);
      expect(view.enabled).toBe(true);
      expect(view.questions.length).toBeGreaterThan(0);
      expect(view.maxAnswerLength).toBe(500);
      expect(view.linked).toBe(false);
      expect(view.status).toBe("none");
      expect(view.request).toBeNull();
    },
  },
  {
    name: "an admin lists the pending link requests with the player's answers",
    as: "admin",
    server: [
      {
        method: "GET",
        path: "/admin/link-requests",
        status: 200,
        body: {
          requests: [
            {
              id: 3, userId: 10, name: "Newbie", username: "newbie", accountCreatedAt: "2026-01-01T00:00:00.000Z", pixelsPainted: 5, banned: false, discord: null, discordUserId: null, formLinked: false,
              answers: [{ question: "Who are you and how did you find this server?", answer: "A friend" }],
              status: "pending", staffNote: null, decidedBy: null, decidedByName: null, createdAt: "2026-12-01T00:00:00.000Z", decidedAt: null,
            },
          ],
          page: 1,
          pageSize: 20,
          total: 1,
          pending: 1,
        },
      },
    ],
    run: async (api) => {
      const list = await api.getAdminLinkRequests();
      expect(keysOf(list)).toEqual(["page", "pageSize", "pending", "requests", "total"]);
      expect(list.pageSize).toBe(20);
      expect(list.pending).toBe(1);
      expect(list.requests).toHaveLength(1);
      for (const request of list.requests) {
        expect(keysOf(request)).toEqual([
          "accountCreatedAt", "answers", "banned", "createdAt", "decidedAt", "decidedBy", "decidedByName", "discord", "discordUserId", "formLinked", "id", "name", "pixelsPainted", "staffNote", "status", "userId", "username",
        ]);
        expect(request.status).toBe("pending");
        expect(keysOf(request.answers[0])).toEqual(["answer", "question"]);
      }
    },
  },
  {
    name: "link requests are for admins only",
    as: "moderator",
    server: [{ method: "GET", path: "/admin/link-requests", status: 403, body: { error: "Forbidden", status: 403 } }],
    run: async (api) => {
      expect((await rejection(api.getAdminLinkRequests())).status).toBe(403);
    },
  },
  {
    name: "approving an unknown link request answers 404",
    as: "admin",
    server: [{ method: "POST", path: "/admin/link-requests/9999/approve", status: 404, body: { error: "Request not found", status: 404 } }],
    run: async (api) => {
      expect((await rejection(api.approveLinkRequest(9999))).status).toBe(404);
    },
  },
  /* Group B: past events, event leaderboards, template polls (src/routes/event-extra.ts). */
  {
    name: "past events come as a page, newest first, each with its winners",
    server: [
      {
        method: "GET",
        path: "/event/history",
        status: 200,
        body: {
          events: [
            {
              id: 7, title: "Winter mosaic", type: "mosaic", startsAt: "2026-12-01T00:00:00.000Z", endedAt: "2026-12-05T00:00:00.000Z", rewardDroplets: 50000, noRewards: false,
              totalPixels: 10, participants: 1, winners: [{ rank: 1, userId: 2, name: "demo", pixels: 10, percent: 100, droplets: 5 }], result: { kind: "mosaic", percent: 50, correct: 10, total: 20 },
              hasImage: true, imageUrl: "/event/history/7/image.png?v=abc", imageWidth: 64, imageHeight: 64, hasTimelapse: false, timelapseUrl: null,
            },
          ],
          nextBefore: null,
        },
      },
    ],
    run: async (api) => {
      const page = await api.getEventHistory();
      expect(keysOf(page)).toEqual(["events", "nextBefore"]);
      expect(page.events.length).toBeGreaterThan(0);
      for (const event of page.events) {
        expect(keysOf(event)).toEqual([
          "endedAt", "hasImage", "hasTimelapse", "id", "imageHeight", "imageUrl", "imageWidth", "noRewards", "participants",
          "result", "rewardDroplets", "startsAt", "timelapseUrl", "title", "totalPixels", "type", "winners",
        ]);
        expect(event.winners.length).toBeLessThanOrEqual(3);
        for (const row of event.winners) expect(keysOf(row)).toEqual(["droplets", "name", "percent", "pixels", "rank", "userId"]);
      }
      expect(page.events.map((event) => event.endedAt)).toEqual([...page.events.map((event) => event.endedAt)].sort().reverse());
    },
  },
  {
    name: "an unknown past event answers 404",
    server: [{ method: "GET", path: "/event/history/424242", status: 404, body: { error: "Event not found", status: 404 } }],
    run: async (api) => {
      expect((await rejection(api.getEventHistoryDetail(424242))).status).toBe(404);
    },
  },
  {
    name: "the leaderboard of an event that is not running answers 404",
    server: [{ method: "GET", path: "/event/424242/leaderboard", status: 404, body: { error: "This event is not running", status: 404 } }],
    run: async (api) => {
      expect((await rejection(api.getEventLeaderboard(424242))).status).toBe(404);
    },
  },
  {
    name: "a poll hides its counts from a player who has not voted",
    as: "demo",
    server: [
      {
        method: "GET",
        path: "/event/polls",
        status: 200,
        body: {
          polls: [
            {
              id: 1, title: "Next mosaic", createdAt: "2026-12-08T00:00:00.000Z", closesAt: "2026-12-11T00:00:00.000Z", closedAt: null, open: true, winnerOptionId: null, totalVotes: null, myVote: null,
              options: [
                { id: 1, title: "Fox", imageUrl: "/event/polls/1/options/1/image.png?v=a", width: 64, height: 64, votes: null, percent: null },
                { id: 2, title: "Tree", imageUrl: "/event/polls/1/options/2/image.png?v=b", width: 64, height: 64, votes: null, percent: null },
              ],
            },
          ],
          voteBlock: null,
          rules: { minAccountAgeHours: 24, minPixels: 100 },
        },
      },
    ],
    run: async (api) => {
      const list = await api.getEventPolls();
      expect(keysOf(list)).toEqual(["polls", "rules", "voteBlock"]);
      expect(list.voteBlock).toBeNull();
      expect(list.rules).toEqual({ minAccountAgeHours: 24, minPixels: 100 });
      const poll = list.polls[0];
      expect(keysOf(poll)).toEqual(["closedAt", "closesAt", "createdAt", "id", "myVote", "open", "options", "title", "totalVotes", "winnerOptionId"]);
      expect(poll.open).toBe(true);
      expect(poll.myVote).toBeNull();
      expect(poll.totalVotes).toBeNull();
      expect(poll.options.length).toBeGreaterThanOrEqual(2);
      for (const option of poll.options) {
        expect(keysOf(option)).toEqual(["height", "id", "imageUrl", "percent", "title", "votes", "width"]);
        expect(option.votes).toBeNull();
        expect(option.percent).toBeNull();
      }
    },
  },
  {
    name: "a suspended account cannot vote in a poll",
    as: "griefer",
    server: [{ method: "POST", path: "/event/polls/1/vote", status: 403, body: { error: "Suspended accounts cannot vote", status: 403 } }],
    run: async (api) => {
      const error = await rejection(api.voteEventPoll(1, 1));
      expect(error.status).toBe(403);
      expect(error.message).toBe("Suspended accounts cannot vote");
    },
  },
  {
    name: "only an admin lists the polls with their counts",
    as: "demo",
    server: [{ method: "GET", path: "/admin/event-polls", status: 403, body: { error: "Forbidden", status: 403 } }],
    run: async (api) => {
      expect((await rejection(api.getAdminEventPolls())).status).toBe(403);
    },
  },
];

/* ---------------- The two adapters ---------------- */

let unscripted: string[] = [];

function scriptServer(answers: Answer[]) {
  unscripted = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://openplace.test");
      const method = (init?.method ?? "GET").toUpperCase();
      const answer = answers.find((a) => a.method === method && a.path === url.pathname);
      if (!answer) unscripted.push(`${method} ${url.pathname}`);
      return new Response(JSON.stringify(answer ? answer.body : { error: "unscripted request" }), {
        status: answer ? answer.status : 418,
        headers: { "content-type": "application/json" },
      });
    }),
  );
}

const adapters: Array<{ name: string; setup: (c: ContractCase) => Promise<OpenplaceApi> }> = [
  {
    name: "mock adapter",
    setup: async (c) => {
      resetMockDB();
      const api = createMockClient();
      if (c.as) await api.login({ username: c.as, password: "any-password" });
      return api;
    },
  },
  {
    name: "real client",
    setup: async (c) => {
      scriptServer(c.server);
      return createRealClient();
    },
  },
];

afterEach(() => {
  expect(unscripted, "requests the scripted server does not answer").toEqual([]);
  unscripted = [];
});

describe.each(adapters)("adapter contract: $name", ({ setup }) => {
  it.each(cases)("$name", async (c) => {
    const api = await setup(c);
    await c.run(api);
  });
});
