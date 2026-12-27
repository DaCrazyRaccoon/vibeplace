import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { agent } from "../helpers/app.js";
import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { login } from "../helpers/session.js";
import { NotificationService } from "../../src/services/notification.js";
import { clearTables } from "./helpers.js";

const service = new NotificationService(prisma);

beforeAll(async () => {
	await resetDb();
	await ensureSystemUsers();
	await ensureRegion();
});

// Broadcasts are global, so every test starts from an empty notification set.
beforeEach(async () => {
	await clearTables(["Notification", "SystemNotification", "SystemNotificationRead", "SystemNotificationHidden"]);
});

/**
 * Logged-in user with an empty inbox. The login route files a
 * "Verify your email" nudge asynchronously (services/account-security.ts)
 * for accounts without a verified email; that belongs to the auth area, so
 * these users count as verified first and never receive it.
 */
async function fresh() {
	const user = await createUser();
	await prisma.user.update({ where: { id: user.id }, data: { emailVerified: true } });
	const a = await agent();
	await login(a, user.name, user.password);
	return { user, agent: a };
}

async function personal(userId: number, title = "Hello", message = "hi there", sendingUserId?: number) {
	await service.create(userId, "report", title, message, sendingUserId);
	return prisma.notification.findFirstOrThrow({ where: { userId, title }, orderBy: { id: "desc" } });
}

async function broadcast(title = "News", options?: Parameters<NotificationService["createSystemNotification"]>[3]) {
	await service.createSystemNotification("megaphone", title, `**${title}**`, options);
	return prisma.systemNotification.findFirstOrThrow({ where: { title }, orderBy: { id: "desc" } });
}

describe("NotificationService.create", () => {
	it("stores the notification with the recipient as sender when none is given", async () => {
		const user = await createUser();
		const row = await personal(user.id, "T1", "m");
		expect(row).toMatchObject({ userId: user.id, sendingUserId: user.id, icon: "report", title: "T1", message: "m", read: false });
	});

	it("stores an explicit sender", async () => {
		const user = await createUser();
		const staff = await createUser();
		const row = await personal(user.id, "T2", "m", staff.id);
		expect(row.sendingUserId).toBe(staff.id);
	});
});

describe("NotificationService.createSystemNotification", () => {
	it("defaults to a broadcast with no attachments (the sticky columns stay at their defaults)", async () => {
		const row = await broadcast("Plain");
		expect(row).toMatchObject({
			icon: "megaphone", title: "Plain", message: "**Plain**", sticky: false, endsAt: null, endedAt: null, endedBy: null,
			locationLat: null, locationLng: null, locationZoom: null, templateCode: null
		});
	});


	it("hides the broadcast from the given users up front (duplicates ignored)", async () => {
		const u1 = await createUser();
		const u2 = await createUser();
		const row = await broadcast("Payout", { hideFromUserIds: [u1.id, u2.id, u1.id] });
		const hidden = await prisma.systemNotificationHidden.findMany({ where: { systemNotificationId: row.id } });
		expect(hidden.map(h => h.userId).sort()).toEqual([u1.id, u2.id].sort((x, y) => x - y));
	});
});

describe("GET /notification/count", () => {
	it("answers 401 without a session", async () => {
		expect((await (await agent()).get("/notification/count")).status).toBe(401);
	});

	it("is 0 for a fresh user with no broadcasts", async () => {
		const { agent: a } = await fresh();
		const res = await a.get("/notification/count");
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ count: 0 });
	});

	it("adds unread personal notifications and unread broadcasts, ignoring other users' rows", async () => {
		const { user, agent: a } = await fresh();
		const other = await createUser();
		await personal(user.id, "A");
		await personal(user.id, "B");
		await personal(other.id, "C");
		await broadcast("N1");
		await broadcast("N2");
		expect((await a.get("/notification/count")).body).toEqual({ count: 4 });
	});

	it("excludes read rows and hidden broadcasts (Batch 7: the sticky-event branch is gone)", async () => {
		const { user, agent: a } = await fresh();
		const read = await personal(user.id, "Read");
		await prisma.notification.update({ where: { id: read.id }, data: { read: true } });
		const readBroadcast = await broadcast("ReadB");
		await prisma.systemNotificationRead.create({ data: { systemNotificationId: readBroadcast.id, userId: user.id } });
		await broadcast("HiddenB", { hideFromUserIds: [user.id] });
		await broadcast("Visible");
		expect((await a.get("/notification/count")).body).toEqual({ count: 1 });
	});

});

describe("GET /notification/page", () => {
	it("answers 401 without a session", async () => {
		expect((await (await agent()).get("/notification/page")).status).toBe(401);
	});

	it("answers an empty list", async () => {
		const { agent: a } = await fresh();
		const res = await a.get("/notification/page");
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ notifications: [] });
	});

	it("renders a personal notification with markdown, an anonymous Admin team sender and isSystem false", async () => {
		const { user, agent: a } = await fresh();
		const staff = await createUser();
		const row = await personal(user.id, "Update", "hello *there*", staff.id);
		const res = await a.get("/notification/page");
		expect(res.body.notifications).toEqual([{
			id: row.id,
			read: false,
			createdAt: row.createdAt.toISOString(),
			type: "report_feedback",
			icon: "report",
			title: "Update",
			message: "<p>hello <em>there</em></p>\n",
			sendingUser: { id: 0, name: "Admin team" },
			isSystem: false
		}]);
	});

	it("names the asker on a friend request only, so it can be answered from the notice", async () => {
		const { user, agent: a } = await fresh();
		const asker = await createUser({ name: "askerOne" });
		await prisma.user.update({ where: { id: asker.id }, data: { nickname: "Asker" } });
		await prisma.notification.create({ data: { userId: user.id, icon: "friend", title: "Friend request", message: "Asker wants to be your friend.", sendingUserId: asker.id } });
		const staff = await createUser();
		await personal(user.id, "Update", "hello", staff.id);
		const res = await a.get("/notification/page");
		const byIcon = Object.fromEntries(res.body.notifications.map((n: { icon: string; sendingUser: unknown }) => [n.icon, n.sendingUser]));
		expect(byIcon["friend"])
			.toEqual({ id: asker.id, name: "Asker" });
		expect(byIcon["report"])
			.toEqual({ id: 0, name: "Admin team" });
	});

	it("renders a broadcast with a negative id, the System sender, isSystem true and null attachments", async () => {
		const { agent: a } = await fresh();
		const row = await broadcast("Global");
		const res = await a.get("/notification/page");
		expect(res.body.notifications).toEqual([{
			id: -row.id,
			read: false,
			createdAt: row.createdAt.toISOString(),
			type: "report_feedback",
			icon: "megaphone",
			title: "Global",
			message: "<p><strong>Global</strong></p>\n",
			sendingUser: { id: -1, name: "System" },
			isSystem: true,
			location: null,
			templateCode: null,
			eventId: null,
			updateNote: null
		}]);
	});

	it("includes location (zoom defaults to 13) and template code on broadcasts", async () => {
		const { agent: a } = await fresh();
		const row = await broadcast("Attach", { location: { lat: 3, lng: 4, zoom: 8 }, templateCode: "CODE123456" });
		await prisma.systemNotification.update({ where: { id: row.id }, data: { locationZoom: null } });
		const res = await a.get("/notification/page");
		expect(res.body.notifications[0]).toMatchObject({ location: { lat: 3, lng: 4, zoom: 13 }, templateCode: "CODE123456" });
	});

	it("merges personal and broadcast items newest first", async () => {
		const { user, agent: a } = await fresh();
		const p1 = await personal(user.id, "P1");
		const b1 = await broadcast("B1");
		const p2 = await personal(user.id, "P2");
		await prisma.notification.update({ where: { id: p1.id }, data: { createdAt: new Date(Date.now() - 3000) } });
		await prisma.systemNotification.update({ where: { id: b1.id }, data: { createdAt: new Date(Date.now() - 2000) } });
		await prisma.notification.update({ where: { id: p2.id }, data: { createdAt: new Date(Date.now() - 1000) } });
		const res = await a.get("/notification/page");
		expect(res.body.notifications.map((n: { title: string }) => n.title)).toEqual(["P2", "B1", "P1"]);
	});

	it("caps the page at 10 items", async () => {
		const { user, agent: a } = await fresh();
		for (let i = 0; i < 7; i++) await personal(user.id, `P${i}`);
		for (let i = 0; i < 7; i++) await broadcast(`B${i}`);
		const res = await a.get("/notification/page");
		expect(res.body.notifications).toHaveLength(10);
		expect(res.body).not.toHaveProperty("nextCursor");
	});


	it("omits hidden broadcasts entirely", async () => {
		const { user, agent: a } = await fresh();
		await broadcast("Hidden", { hideFromUserIds: [user.id] });
		const res = await a.get("/notification/page");
		expect(res.body.notifications).toEqual([]);
	});

	it("reports read=true for personal and broadcast items the user marked", async () => {
		const { user, agent: a } = await fresh();
		const p = await personal(user.id, "P");
		const b = await broadcast("B");
		await a.post("/notification/mark-read").send({ notificationIds: [p.id, -b.id] });
		const res = await a.get("/notification/page");
		expect(res.body.notifications.map((n: { read: boolean }) => n.read)).toEqual([true, true]);
	});
});

describe("POST /notification/mark-read", () => {
	it("answers 401 without a session", async () => {
		expect((await (await agent()).post("/notification/mark-read").send({ notificationIds: [] })).status).toBe(401);
	});

	it("answers 400 when notificationIds is not an array or holds non-numbers", async () => {
		const { agent: a } = await fresh();
		const notArray = await a.post("/notification/mark-read").send({ notificationIds: "1" });
		expect(notArray.status).toBe(400);
		expect(notArray.body).toEqual({ error: "notificationIds must be an array", status: 400 });
		const missing = await a.post("/notification/mark-read").send({});
		expect(missing.status).toBe(400);
		const bad = await a.post("/notification/mark-read").send({ notificationIds: [1, "2"] });
		expect(bad.status).toBe(400);
		expect(bad.body).toEqual({ error: "Invalid notification IDs", status: 400 });
	});

	it("marks own personal rows read, leaves other users' rows alone, accepts an empty list", async () => {
		const { user, agent: a } = await fresh();
		const other = await createUser();
		const mine = await personal(user.id, "Mine");
		const theirs = await personal(other.id, "Theirs");
		const empty = await a.post("/notification/mark-read").send({ notificationIds: [] });
		expect(empty.status).toBe(200);
		expect(empty.body).toEqual({ success: true });
		const res = await a.post("/notification/mark-read").send({ notificationIds: [mine.id, theirs.id] });
		expect(res.status).toBe(200);
		expect((await prisma.notification.findUniqueOrThrow({ where: { id: mine.id } })).read).toBe(true);
		expect((await prisma.notification.findUniqueOrThrow({ where: { id: theirs.id } })).read).toBe(false);
	});

	it("records broadcast reads per user (negative ids) and tolerates repeats", async () => {
		const { user, agent: a } = await fresh();
		const b = await broadcast("B");
		await a.post("/notification/mark-read").send({ notificationIds: [-b.id] });
		const again = await a.post("/notification/mark-read").send({ notificationIds: [-b.id] });
		expect(again.status).toBe(200);
		expect(await prisma.systemNotificationRead.count({ where: { systemNotificationId: b.id, userId: user.id } })).toBe(1);
		expect((await a.get("/notification/count")).body).toEqual({ count: 0 });
	});

	it("silently ignores a broadcast id that does not exist (INSERT IGNORE skips the foreign-key violation)", async () => {
		const { user, agent: a } = await fresh();
		const res = await a.post("/notification/mark-read").send({ notificationIds: [-987_654] });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		expect(await prisma.systemNotificationRead.count({ where: { userId: user.id } })).toBe(0);
	});
});

describe("POST /notification/mark-read/all", () => {
	it("answers 401 without a session", async () => {
		expect((await (await agent()).post("/notification/mark-read/all")).status).toBe(401);
	});

	it("marks every own personal row read and drops the unread count to 0", async () => {
		const { user, agent: a } = await fresh();
		const other = await createUser();
		await personal(user.id, "A");
		await personal(user.id, "B");
		const theirs = await personal(other.id, "C");
		await broadcast("N");
		const res = await a.post("/notification/mark-read/all");
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		expect(await prisma.notification.count({ where: { userId: user.id, read: false } })).toBe(0);
		expect((await prisma.notification.findUniqueOrThrow({ where: { id: theirs.id } })).read).toBe(false);
		expect((await a.get("/notification/count")).body).toEqual({ count: 0 });
	});

	it("records reads only for the broadcasts the user can see (Batch 3, BUG-34b)", async () => {
		const { user, agent: a } = await fresh();
		const visible = await broadcast("Visible");
		await broadcast("Hidden", { hideFromUserIds: [user.id] });
		await a.post("/notification/mark-read/all");
		const reads = await prisma.systemNotificationRead.findMany({ where: { userId: user.id } });
		expect(reads.map(r => r.systemNotificationId)).toEqual([visible.id]);
	});
});

describe("POST /notification/mark-read and /notification/delete without a body", () => {
	it("answer 400 'notificationIds must be an array', not a TypeError 500 (Batch 4, B-19)", async () => {
		const { agent: a } = await fresh();
		for (const path of ["/notification/mark-read", "/notification/delete"]) {
			// No Content-Type: the JSON parser is skipped and req.body stays undefined.
			const res = await a.post(path);
			expect(res.status, path).toBe(400);
			expect(res.body, path).toEqual({ error: "notificationIds must be an array", status: 400 });
		}
	});
});

describe("POST /notification/delete", () => {
	it("answers 401 without a session and 400 for a bad body", async () => {
		expect((await (await agent()).post("/notification/delete").send({ notificationIds: [] })).status).toBe(401);
		const { agent: a } = await fresh();
		expect((await a.post("/notification/delete").send({ notificationIds: 5 })).body).toEqual({ error: "notificationIds must be an array", status: 400 });
		expect((await a.post("/notification/delete").send({ notificationIds: [null] })).body).toEqual({ error: "Invalid notification IDs", status: 400 });
	});

	it("deletes own personal rows only", async () => {
		const { user, agent: a } = await fresh();
		const other = await createUser();
		const mine = await personal(user.id, "Mine");
		const theirs = await personal(other.id, "Theirs");
		const res = await a.post("/notification/delete").send({ notificationIds: [mine.id, theirs.id, 424_242] });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		expect(await prisma.notification.count({ where: { id: mine.id } })).toBe(0);
		expect(await prisma.notification.count({ where: { id: theirs.id } })).toBe(1);
	});

	it("hides a broadcast for this user instead of deleting the shared row", async () => {
		const { user, agent: a } = await fresh();
		const other = await createUser();
		const b = await broadcast("Shared");
		await a.post("/notification/delete").send({ notificationIds: [-b.id] });
		await a.post("/notification/delete").send({ notificationIds: [-b.id] });
		expect(await prisma.systemNotification.count({ where: { id: b.id } })).toBe(1);
		expect(await prisma.systemNotificationHidden.count({ where: { systemNotificationId: b.id, userId: user.id } })).toBe(1);
		expect(await prisma.systemNotificationHidden.count({ where: { userId: other.id } })).toBe(0);
		expect((await a.get("/notification/page")).body.notifications).toEqual([]);
		expect((await a.get("/notification/count")).body).toEqual({ count: 0 });
	});

});

describe("POST /notification/delete/all", () => {
	it("empties one inbox past the first page, and keeps the notices of running events", async () => {
		expect((await (await agent()).post("/notification/delete/all")).status).toBe(401);
		const { user, agent: a } = await fresh();
		const other = await createUser();
		for (let i = 0; i < 12; i++) await personal(user.id, `Mine ${i}`);
		const theirs = await personal(other.id, "Theirs");
		const event = (over: object) => prisma.gameEvent.create({ data: { title: "E", tiles: "[]", locationLat: 0, locationLng: 0, endsAt: new Date(Date.now() + 60_000), createdBy: user.id, ...over } });
		const running = await event({});
		const over = await event({ endedAt: new Date() });
		const shared = await broadcast("Shared");
		const kept = await service.createSystemNotification("event", "Running", "m", { eventId: running.id });
		const past = await service.createSystemNotification("event", "Over", "m", { eventId: over.id });
		expect((await a.post("/notification/delete/all")).body).toEqual({ success: true });
		expect((await a.get("/notification/page")).body.notifications.map((n: { id: number }) => n.id)).toEqual([-kept.id]);
		expect(await prisma.notification.count({ where: { id: theirs.id } })).toBe(1);
		expect(await prisma.systemNotification.count({ where: { id: { in: [shared.id, past.id] } } })).toBe(2);
		await prisma.systemNotification.deleteMany({ where: { id: { in: [kept.id] } } });
		await prisma.gameEvent.deleteMany({ where: { id: { in: [running.id, over.id] } } });
	});
});

describe("NotificationService.create — both users must exist", () => {
	it("rejects a sender id with no User row (foreign key) and stores nothing", async () => {
		const user = await createUser();
		await expect(service.create(user.id, "report", "T", "m", 999_999_999)).rejects.toThrow();
		expect(await prisma.notification.count({ where: { userId: user.id } })).toBe(0);
	});

	it("rejects a recipient id with no User row", async () => {
		await expect(service.create(999_999_999, "report", "T", "m")).rejects.toThrow();
		expect(await prisma.notification.count()).toBe(0);
	});
});

describe("POST /notification/mark-read and /delete — id edge values", () => {
	it("id 0 counts as a personal id and matches nothing", async () => {
		const { user, agent: a } = await fresh();
		const mine = await personal(user.id, "Keep");
		const res = await a.post("/notification/mark-read").send({ notificationIds: [0] });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		expect((await prisma.notification.findUniqueOrThrow({ where: { id: mine.id } })).read).toBe(false);
		expect(await prisma.systemNotificationRead.count({ where: { userId: user.id } })).toBe(0);
	});

	it("a non-integer id answers 400 instead of being truncated (Batch 9)", async () => {
		const { user, agent: a } = await fresh();
		const mine = await personal(user.id, "Untouched");
		const res = await a.post("/notification/mark-read").send({ notificationIds: [mine.id + 0.7] });
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Invalid notification IDs", status: 400 });
		expect((await prisma.notification.findUniqueOrThrow({ where: { id: mine.id } })).read).toBe(false);
	});

	it("an empty id list is a successful no-op for delete", async () => {
		const { user, agent: a } = await fresh();
		const mine = await personal(user.id, "Stay");
		const res = await a.post("/notification/delete").send({ notificationIds: [] });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		expect(await prisma.notification.count({ where: { id: mine.id } })).toBe(1);
	});

	it("delete with id 0 and the negative id of a missing broadcast changes nothing", async () => {
		const { user, agent: a } = await fresh();
		const mine = await personal(user.id, "Stay");
		const res = await a.post("/notification/delete").send({ notificationIds: [0, -424_242] });
		expect(res.status).toBe(200);
		expect(await prisma.notification.count({ where: { id: mine.id } })).toBe(1);
		expect(await prisma.systemNotificationHidden.count({ where: { userId: user.id } })).toBe(0);
	});

	it("mark-read on an already-read personal row is a no-op success", async () => {
		const { user, agent: a } = await fresh();
		const mine = await personal(user.id, "Twice");
		await a.post("/notification/mark-read").send({ notificationIds: [mine.id] });
		const again = await a.post("/notification/mark-read").send({ notificationIds: [mine.id] });
		expect(again.status).toBe(200);
		expect((await prisma.notification.findUniqueOrThrow({ where: { id: mine.id } })).read).toBe(true);
	});
});

describe("POST /notification/mark-read and /delete — at most 100 ids (Batch 2, X-30)", () => {
	it("101 ids answer 400 on both routes and change nothing", async () => {
		const { user, agent: a } = await fresh();
		const mine = await personal(user.id, "Capped");
		const ids = [mine.id, ...Array.from({ length: 100 }, (_, i) => 1_000_000 + i)];
		for (const path of ["/notification/mark-read", "/notification/delete"]) {
			const res = await a.post(path)
				.send({ notificationIds: ids });
			expect(res.status, path).toBe(400);
			expect(res.body, path).toEqual({ error: "At most 100 notification IDs per request", status: 400 });
		}
		expect((await prisma.notification.findUniqueOrThrow({ where: { id: mine.id } })).read).toBe(false);
	});

	it("exactly 100 ids are accepted", async () => {
		const { user, agent: a } = await fresh();
		const mine = await personal(user.id, "Hundred");
		const ids = [mine.id, ...Array.from({ length: 99 }, (_, i) => 1_000_000 + i)];
		const res = await a.post("/notification/mark-read")
			.send({ notificationIds: ids });
		expect(res.status).toBe(200);
		expect((await prisma.notification.findUniqueOrThrow({ where: { id: mine.id } })).read).toBe(true);
	});
});
