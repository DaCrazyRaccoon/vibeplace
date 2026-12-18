/**
 * Mock-only checks of the server rules the mock adapter follows (audit T-18),
 * for flows that need several calls or seeded state and would be awkward in
 * the two-adapter contract (adapter-contract.test.ts). Each test starts from a
 * freshly seeded mock world; the comments name the backend file of each rule.
 *
 * Seeded accounts: 1 admin, 2 demo, 3 moderator ("Mod Raven"), 4 griefer
 * (banned, pending appeal), 5 timeout, 8 botfarm1, 9 botfarm2, 10 newbie.
 * Open tickets: tkt-0001 (demo → griefer), tkt-0002 (→ griefer),
 * tkt-0003 (→ botfarm1, reason "bot"); tkt-0004 (→ botfarm2) is a timeout
 * resolved by the moderator.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockClient, MOCK_LINK_AFTER_MS, resetMockDB, setMockDiscordMode } from "@/api/mock";
import type { OpenplaceApi } from "@/api/interface";
import { ApiError, type ModeratorStats, type ReportUserRequest } from "@/api/types";
import { lngLatToTilePixel } from "@/game/coords";

const TKT_BOTFARM1 = "tkt-0003-0000-4000-8000-000000000003";

let api: OpenplaceApi;

beforeEach(() => {
  resetMockDB();
  api = createMockClient();
});

async function signIn(username: string) {
  await api.logout();
  await api.login({ username, password: "any-password" });
}

async function rejection(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    return error as ApiError;
  }
  throw new Error("expected the call to reject with an ApiError, but it resolved");
}

async function expectError(promise: Promise<unknown>, status: number, message?: string) {
  const error = await rejection(promise);
  expect(error.status).toBe(status);
  if (message !== undefined) expect(error.message).toBe(message);
}

function report(reportedUserId: number, overrides: Partial<ReportUserRequest> = {}): ReportUserRequest {
  return {
    reportedUserId,
    latitude: 48.85,
    longitude: 2.35,
    zoom: 14,
    reason: "griefing",
    notes: "Scribbles over the flag.",
    image: new Blob(["png"], { type: "image/png" }),
    ...overrides,
  };
}

async function openTicketId(reportedUserId: number): Promise<string> {
  const { tickets } = await api.getModeratorTickets(1, 100);
  const row = tickets.find((t) => t.reportedUser?.userId === reportedUserId);
  if (!row) throw new Error(`no open ticket against user ${reportedUserId}`);
  return row.id;
}

describe("sign-in and suspensions (routes/auth.ts, routes/pixel.ts, services/user.ts)", () => {
  it("lets a banned player in to appeal, but keeps the name, picture and reports locked", async () => {
    await signIn("griefer");
    expect((await api.getMyAppeals()).map((a) => a.status)).toEqual(["pending"]);
    await expectError(api.updateMe({ name: "New Name" }), 403, "Suspended accounts cannot change their name");
    await expect(api.updateMe({ name: "Suspended Griefer", showLastPixel: true })).resolves.toEqual({ success: true });
    await expect(api.updateMe({ showLastPixel: false })).resolves.toEqual({ success: true });
    await expectError(api.changeProfilePicture(null), 403, "Suspended accounts cannot change their picture");
    await expectError(api.reportUser(report(8)), 403, "Banned accounts cannot report players");
  });

  it("a delete request signs out and gives the deletion date; signing in again keeps the account", async () => {
    await signIn("demo");
    const result = await api.deleteMe("Demo Painter", "pw");
    expect(Date.parse(result.deletesAt!) - Date.now()).toBeGreaterThan(6 * 24 * 60 * 60 * 1000);
    await expect(api.getMe()).rejects.toBeInstanceOf(ApiError);
    await api.login({ username: "demo", password: "any-password" });
    expect((await api.getMe()).role).not.toBe("deleted");
  });

  it("takes the staff tools from suspended staff (middleware/auth.ts requireRole)", async () => {
    await signIn("admin");
    await api.staffPunish(3, "timeout");
    await signIn("moderator");
    await expectError(api.getModeratorTickets(1, 20), 403, "Forbidden");
  });
});

describe("ticket resolution (routes/moderator.ts set-ticket-status)", () => {
  it("refuses sanctions on admins, and on staff unless an admin resolves", async () => {
    await signIn("admin");
    await api.setAdminUserRole(10, "moderator");
    await signIn("demo");
    await api.reportUser(report(1));
    await api.reportUser(report(10));
    await signIn("moderator");
    const againstAdmin = await openTicketId(1);
    const againstStaff = await openTicketId(10);
    await expectError(
      api.setTicketStatus({ ticketId: againstAdmin, status: "ban" }),
      403,
      "Administrators cannot be banned or timed out",
    );
    await expectError(api.setTicketStatus({ ticketId: againstStaff, status: "timeout" }), 403, "Only admins can punish staff");
    await expect(api.setTicketStatus({ ticketId: againstAdmin, status: "ignore" })).resolves.toEqual({});
    await expectError(
      api.setTicketStatus({ ticketId: TKT_BOTFARM1, status: "ban", assignedReason: "nonsense" }),
      400,
      "Invalid ban reason",
    );
    await signIn("admin");
    await api.setTicketStatus({ ticketId: againstStaff, status: "ban" });
    const { users } = await api.getModeratorUsers([10]);
    expect(users[0].banned).toBe(true);
  });

  it("writes the assigned reason onto the ban", async () => {
    await signIn("moderator");
    await api.setTicketStatus({ ticketId: TKT_BOTFARM1, status: "ban", assignedReason: "multi-accounting" });
    await signIn("botfarm1");
    const me = await api.getMe();
    expect(me.banned).toBe(true);
    expect(me.suspensionReason).toBe("multi-accounting");
  });

  it("counts the reported user's timeouts in the queue (timeoutCount)", async () => {
    await signIn("demo");
    await api.reportUser(report(9, { reason: "multi-accounting" }));
    await signIn("moderator");
    const { tickets } = await api.getModeratorTickets(1, 20);
    const row = tickets.find((t) => t.reportedUser?.userId === 9);
    expect(row?.reportedUser?.timeoutCount).toBe(1);
    expect(row?.reports[0].timeoutCount).toBe(1);
  });
});

describe("staff punish and pixel wipes (routes/moderator.ts, utils/roles.ts mayActOn)", () => {
  it("lets moderators act on players only and never punishes an admin", async () => {
    await signIn("admin");
    await api.setAdminUserRole(10, "moderator");
    await signIn("moderator");
    await expectError(api.staffPunish(10, "timeout"), 403, "Only admins can punish staff");
    await expectError(api.wipeUserPixels(10), 403, "Only admins can wipe staff pixels");
    await expectError(api.staffResetName(1), 403, "Only admins can moderate staff profiles");
    await expectError(api.wipeUserPixels(999), 404, "User not found");
    await signIn("admin");
    await expectError(api.staffPunish(1, "ban", "griefing"), 403, "Administrators cannot be banned or timed out");
    await expectError(api.staffPunish(2, "ban", "nonsense"), 400, "Invalid ban reason");
    await expect(api.staffPunish(10, "timeout")).resolves.toEqual({ success: true });
    await expect(api.wipeUserPixels(3)).resolves.toMatchObject({ deleted: 0 });
  });

  it("keeps staff pixels in a moderator's area wipe", async () => {
    await signIn("admin");
    await api.paint("s0", 0, 0, { colors: [5], coords: [1, 1] });
    await signIn("demo");
    await api.paint("s0", 0, 0, { colors: [5], coords: [2, 2] });
    await signIn("moderator");
    await expectError(api.clearPixelArea("s0", 0, 0, 10, 10, [1]), 403, "Only admins can wipe staff pixels");
    await expect(api.clearPixelArea("s0", 0, 0, 10, 10)).resolves.toMatchObject({ cleared: 1, keptStaffPixels: 1 });
  });

  // Server routes/moderator.ts /moderator/pixels/area-pixels.
  it("gives staff the positions of the asked painters, matching the painter counts", async () => {
    await signIn("demo");
    await api.paint("s0", 0, 0, { colors: [5, 5], coords: [999, 3, 998, 4] });
    await api.paint("s0", 1, 0, { colors: [5], coords: [0, 3] });
    await expectError(api.getAreaPixels("s0", 990, 0, 1010, 10, [2]), 403, "Forbidden");
    await signIn("admin");
    await api.paint("s0", 1, 0, { colors: [5], coords: [1, 3] });
    await signIn("moderator");
    const { painters } = await api.getAreaPainters("s0", 990, 0, 1010, 10);
    expect(painters.map((p) => [p.userId, p.count])).toEqual([[2, 3], [1, 1]]);
    const all = await api.getAreaPixels("s0", 990, 0, 1010, 10, [1, 2]);
    expect(all).toMatchObject({ count: 4, truncated: false });
    const byUser = new Map(all.painters.map((p) => [p.userId, p.xy]));
    // Offsets from (990, 0), across the seam between tiles 0 and 1.
    expect(byUser.get(2)).toEqual([9, 3, 8, 4, 10, 3]);
    expect(byUser.get(1)).toEqual([11, 3]);
    await expect(api.getAreaPixels("s0", 990, 0, 1010, 10, [1])).resolves.toEqual({ painters: [{ userId: 1, xy: [11, 3] }], count: 1, truncated: false });
    await expect(api.getAreaPixels("s0", 990, 0, 997, 10, [1, 2])).resolves.toEqual({ painters: [], count: 0, truncated: false });
    for (const ids of [[], [0], [1.5], Array.from({ length: 1001 }, (_, i) => i + 1)]) {
      await expectError(api.getAreaPixels("s0", 990, 0, 1010, 10, ids), 400, "Bad userIds");
    }
    await expectError(api.getAreaPixels("s0", 10, 0, 5, 10, [1]), 400, "Rectangle corners are inverted");
    await expectError(api.getAreaPixels("s0", 999, 0, 4000, 10, [1]), 400, "Area spans too many tiles (5 × 1; max 4 × 4 tiles)");
  });

  it("seeds a one-colour block by three painters and transparent pixels for the outline", async () => {
    await signIn("moderator");
    const { tileX, tileY, x, y } = lngLatToTilePixel(2.3488, 48.8534);
    const gx = tileX * 1000 + x;
    const gy = tileY * 1000 + y;
    const box = [gx - 50, gy - 12, gx + 72, gy + 12] as const;
    const { painters } = await api.getAreaPainters("s0", ...box);
    const pixels = await api.getAreaPixels("s0", ...box, painters.map((p) => p.userId));
    for (const painter of painters) {
      expect(pixels.painters.find((p) => p.userId === painter.userId)?.xy).toHaveLength(painter.count * 2);
    }
    expect(painters.map((p) => p.userId)).toEqual(expect.arrayContaining([7, 8, 9]));
  });

  // Server services/pixel-moderation.ts validateClearArea (audit P-40, owner
  // decision Q8t): the pixel cap first, then at most 4 × 4 touched tiles.
  it("refuses an area tool request over 1,000,000 pixels or over 4 × 4 tiles, as the server does", async () => {
    await signIn("admin");
    await api.paint("s0", 0, 0, { colors: [5], coords: [1, 1] });
    await signIn("moderator");
    // 4 tiles across (x 999 to 3000 touches tiles 0-3) and 1 down: allowed.
    await expect(api.getAreaPainters("s0", 999, 0, 3000, 10)).resolves.toEqual({ painters: [] });
    await expect(api.clearPixelArea("s0", 999, 0, 3000, 10)).resolves.toMatchObject({ cleared: 0 });
    // One pixel further touches a fifth tile.
    const fiveAcross = "Area spans too many tiles (5 × 1; max 4 × 4 tiles)";
    await expectError(api.getAreaPainters("s0", 999, 0, 4000, 10), 400, fiveAcross);
    await expectError(api.clearPixelArea("s0", 999, 0, 4000, 10), 400, fiveAcross);
    await expectError(api.clearPixelArea("s0", 0, 999, 10, 4000), 400, "Area spans too many tiles (1 × 5; max 4 × 4 tiles)");
    // 1,001 × 1,000 pixels: the pixel cap answers first.
    await expectError(api.clearPixelArea("s0", 0, 0, 1000, 999), 400, "Area too large (max 1000000 pixels)");
    // Nothing was cleared by the refused requests: the admin pixel at (1, 1) is still there.
    await signIn("admin");
    await expect(api.clearPixelArea("s0", 0, 0, 10, 10)).resolves.toMatchObject({ cleared: 1 });
  });
});

describe("reports (routes/report-user.ts, services/ticket.ts limits)", () => {
  it("allows one open report per pair and ten reports per hour", async () => {
    await signIn("demo");
    // tkt-0001 is demo's open report about griefer.
    await expectError(api.reportUser(report(4)), 409, "You already have an open report about this player");
    for (const target of [1, 3, 5, 6, 7, 8, 9, 10]) await api.reportUser(report(target));
    await signIn("moderator");
    await api.setTicketStatus({ ticketId: await openTicketId(5), status: "ignore" });
    await api.setTicketStatus({ ticketId: await openTicketId(6), status: "ignore" });
    await signIn("demo");
    await api.reportUser(report(5));
    await api.reportUser(report(6));
    await expectError(api.reportUser(report(7)), 429, "Too many reports. Please try again later.");
  });
});

describe("appeals (routes/appeal.ts serializeAppeals)", () => {
  it("gives staff the ticket that caused the suspension, not the player", async () => {
    await signIn("moderator");
    await api.setTicketStatus({ ticketId: TKT_BOTFARM1, status: "ban" });
    await signIn("botfarm1");
    await api.submitAppeal("Please review my ban, it was a mistake.");
    expect((await api.getMyAppeals())[0]).not.toHaveProperty("ticket");
    await signIn("moderator");
    const appeals = await api.getAppeals("pending");
    // The pending queue is oldest first: the seeded griefer appeal leads.
    expect(appeals.map((a) => a.userId)).toEqual([4, 8]);
    expect(appeals[0].ticket).toBeNull();
    expect(appeals[1].ticket).toMatchObject({
      id: TKT_BOTFARM1,
      reason: "bot",
      resolution: "ban",
      moderatorName: "Mod Raven",
      latitude: -23.5475,
      longitude: -46.6361,
      zoom: 13,
    });
  });
});

describe("recycle bin (services/pixel-moderation.ts listDeletionBatches)", () => {
  it("lists the owners, the owner count and the bounds of a batch", async () => {
    await signIn("admin");
    const { deleted } = await api.wipeUserPixels(4);
    expect(deleted).toBeGreaterThan(0);
    const [batch] = (await api.getPixelDeletions()).batches;
    expect(batch).toMatchObject({
      cause: "user-wipe",
      count: deleted,
      deletedByName: "Site Admin",
      owners: [{ id: 4, name: "Suspended Griefer", count: deleted }],
      ownerCount: 1,
    });
    const { minX, minY, maxX, maxY } = batch.bbox!;
    expect(maxX - minX).toBeGreaterThanOrEqual(0);
    expect(maxX - minX).toBeLessThanOrEqual(40);
    expect(maxY - minY).toBeLessThanOrEqual(40);
    expect((await api.getPixelDeletions(4)).batches[0].count).toBe(deleted);
    expect((await api.getPixelDeletions(2)).batches).toEqual([]);
  });
});

describe("site events (routes/game-event.ts)", () => {
  const future = () => new Date(Date.now() + 86_400_000).toISOString();

  it("starts ids at 1, puts the location at the tile centre and broadcasts the start", async () => {
    await signIn("admin");
    const created = await api.createGameEvent({
      title: "Paint Paris",
      message: "Fill the flag.",
      tiles: [{ x: 1037, y: 704 }, { x: 1038, y: 704 }],
      endsAt: future(),
      templateCode: "ABC123XYZ0",
      rewardDroplets: 500,
      lowerCooldown: true,
    });
    expect(created).toEqual({ success: true, id: 1 });
    const [event] = (await api.getAdminGameEvents()).events;
    expect(event.locationLng).toBeCloseTo(2.4609375, 6);
    expect(event.locationLat).toBeCloseTo(48.864715, 5);
    await signIn("demo");
    const [notification] = (await api.getNotificationPage()).notifications;
    expect(notification).toMatchObject({
      icon: "event",
      title: "Event started: Paint Paris",
      isSystem: true,
      location: { lat: event.locationLat, lng: event.locationLng, zoom: 12 },
      templateCode: "ABC123XYZ0",
    });
  });

  it("refuses bad input and a second end", async () => {
    await signIn("admin");
    const base = { title: "Event", tiles: [{ x: 1, y: 1 }], endsAt: future(), rewardDroplets: 0, lowerCooldown: false };
    await expectError(api.createGameEvent({ ...base, endsAt: "2000-01-01T00:00:00.000Z" }), 400, "The end date must be in the future");
    await expectError(api.createGameEvent({ ...base, tiles: [] }), 400, "Pick between 1 and 100 valid tiles");
    const { id } = await api.createGameEvent(base);
    await expect(api.endGameEvent(id)).resolves.toEqual({ success: true });
    await expectError(api.endGameEvent(id), 400, "This event has already ended");
  });
});

describe("notifications (routes/admin.ts; sticky events removed, audit R-71)", () => {
  it("refuses the icon 'event' and pins nothing", async () => {
    await signIn("admin");
    await expectError(
      api.sendAdminNotification({ target: "all", icon: "event" as never, title: "Party", message: "Now" }),
      400,
      "Bad Request",
    );
    await api.sendAdminNotification({ target: "all", icon: "info", title: " Hello ", message: " World " });
    await signIn("demo");
    const { notifications } = await api.getNotificationPage();
    expect(notifications[0]).toMatchObject({ title: "Hello", message: "World", icon: "info" });
    for (const n of notifications) {
      expect(n).not.toHaveProperty("pinned");
      expect(n).not.toHaveProperty("endsAt");
    }
  });
});

describe("profile, signup and email (routes/me.ts, routes/auth.ts)", () => {
  it("a display name follows the username rule; a stored older name stays until it changes", async () => {
    const RULE = "The display name must be 3 to 16 letters, digits, _ or -";
    await signIn("demo");
    // The seeded "Demo Painter" is older than the rule: unchanged, it passes with another setting.
    await expect(api.updateMe({ name: "Demo Painter", showLastPixel: false })).resolves.toEqual({ success: true });
    expect((await api.getMe()).name).toBe("Demo Painter");
    for (const name of ["Tom & Jerry", "Demo Paint", "Zo\u00E9", "a.b.c", "ab", "a".repeat(17), "", "<b>x</b>", "smile\u{1F600}"]) {
      await expectError(api.updateMe({ name }), 400, RULE);
    }
    expect((await api.getMe()).name).toBe("Demo Painter");
    await expect(api.updateMe({ name: "  Descripta_1-2 " })).resolves.toEqual({ success: true });
    expect((await api.getMe()).name).toBe("Descripta_1-2");
    await expectError(api.updateMe({ name: "Demo Painter" }), 400, RULE);
  });

  it("the admin display name change follows the same rule and names stay shareable", async () => {
    const RULE = "The display name must be 3 to 16 letters, digits, _ or -";
    await signIn("admin");
    for (const name of ["Art Fan 2", "ab", "a".repeat(17), "n\u00E4me"]) {
      await expectError(api.setAdminUserName(7, name), 400, RULE);
    }
    await expect(api.setAdminUserName(7, " Newbie ")).resolves.toEqual({ success: true, name: "Newbie" });
  });

  it("refuses an email another account holds, at signup and on link", async () => {
    await api.register({ username: "newpainter", password: "long-enough", email: "Taken@Example.test", rulesAccepted: true, ageConfirmed: true });
    await api.logout();
    await expectError(
      api.register({ username: "another1", password: "long-enough", email: "taken@example.test ", rulesAccepted: true, ageConfirmed: true }),
      409,
      "This email address is already linked to another account",
    );
    await signIn("demo");
    await expectError(api.setMyEmail("taken@example.test"), 409, "This email is already linked to another account");
  });

  it("sends one verification mail per minute and allows five link attempts per hour", async () => {
    await api.register({ username: "newpainter", password: "long-enough", email: "new@example.test", rulesAccepted: true, ageConfirmed: true });
    await expectError(
      api.resendEmailVerification(),
      429,
      "Please wait a minute before requesting another verification email",
    );
    await signIn("demo");
    for (let attempt = 0; attempt < 5; attempt++) {
      await expectError(api.setMyEmail("not-an-email"), 400, "Invalid email address");
    }
    await expectError(api.setMyEmail("demo@example.test"), 429, "Too many attempts. Please try again later.");
  });
});

describe("store and admin stats (routes/store.ts, routes/admin.ts)", () => {
  it("records no purchase row and leaves isCustomer alone", async () => {
    await signIn("demo");
    await api.purchase({ product: { id: 70, amount: 1 } });
    expect((await api.getMe()).isCustomer).toBe(false);
    expect(await api.getMyPurchases()).toEqual([]);
  });

  it("counts only moderator resolutions in the closed-ticket stats", async () => {
    await signIn("admin");
    await api.setTicketStatus({ ticketId: TKT_BOTFARM1, status: "ignore" });
    const stats = (await api.getAdminClosedTickets({ start: "2000-01-01", end: "2100-01-01" })) as ModeratorStats;
    expect(stats.items).toEqual([
      expect.objectContaining({ user: { id: 3, name: "Mod Raven", role: "moderator" }, total: 1, timeout: 1 }),
    ]);
    await expectError(api.getAdminClosedTickets({ start: "not-a-date", end: "2100-01-01" }), 400, "Invalid date range");
  });
});

describe("pixel area (routes/moderator.ts pixel-area)", () => {
  it("needs a session and a staff role", async () => {
    await expectError(api.getPixelArea("s0", 1037, 704, 0, 0, 9, 9), 401);
    await signIn("moderator");
    expect(await api.getPixelArea("s0", 1037, 704, 0, 0, 9, 9)).toHaveLength(100);
  });
});

describe("Discord link codes (backend src/routes/bot.ts, src/services/bot-link.ts)", () => {
  afterEach(() => {
    setMockDiscordMode("oauth");
    vi.useRealTimers();
  });

  it("the default mock server has Discord OAuth and no link codes", async () => {
    await signIn("newbie");
    expect(await api.getDiscordConfigured()).toEqual({ configured: true });
    expect(await api.getDiscordBotLink()).toEqual({ enabled: false });
    await expectError(api.createDiscordLinkCode(), 503, "Discord linking is not configured");
  });

  it("with link codes on, OAuth answers 503 as the server does without it", async () => {
    setMockDiscordMode("code");
    await signIn("newbie");
    await expectError(api.getDiscordConfigured(), 503, "Discord OAuth is not configured");
    expect(await api.getDiscordBotLink()).toEqual({ enabled: true });
    setMockDiscordMode("off");
    await expectError(api.getDiscordConfigured(), 503);
    expect(await api.getDiscordBotLink()).toEqual({ enabled: false });
  });

  it("makes a code like ABCD-EFGH that is valid for 10 minutes, 5 an hour", async () => {
    setMockDiscordMode("code");
    await signIn("newbie");
    expect((await api.getMe()).discordUserId).toBeNull();
    const before = Date.now();
    const first = await api.createDiscordLinkCode();
    expect(first.code).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    const validFor = Date.parse(first.expiresAt) - before;
    expect(validFor).toBeGreaterThan(9.9 * 60 * 1000);
    expect(validFor).toBeLessThan(10.1 * 60 * 1000);
    for (let i = 0; i < 4; i++) await api.createDiscordLinkCode();
    await expectError(api.createDiscordLinkCode(), 429, "Too many codes. Try again in an hour.");
  });

  it("the mock bot links the account a few seconds after the code, and a linked account gets no code", async () => {
    setMockDiscordMode("code");
    await signIn("newbie");
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await api.createDiscordLinkCode();
    expect((await api.getMe()).discordUserId).toBeNull();
    await vi.advanceTimersByTimeAsync(MOCK_LINK_AFTER_MS + 100);
    const me = await api.getMe();
    expect(me.discordUserId).toBe(`mock-discord-${me.id}`);
    expect(me.discord).toBe("newbie_dc");
    await expectError(api.createDiscordLinkCode(), 400, "Discord account is already linked");
    // Unlinking works as before.
    await api.unlinkDiscord();
    expect((await api.getMe()).discordUserId).toBeNull();
  });
});
