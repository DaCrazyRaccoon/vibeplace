import type TestAgent from "supertest/lib/agent.js";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { agent } from "../helpers/app.js";
import { solidPng } from "../helpers/png.js";
import { closeDuePolls, POLL_IMAGE_MAX_BYTES, VOTE_MIN_PIXELS } from "../../src/services/event-poll.js";
import { settleDueEvents } from "../../src/services/game-event.js";
import { UserService } from "../../src/services/user.js";
import { clearSystemNotifications, createUser, isPng, prisma, setupDb, staffAgent, UserRole, waitForLog } from "./helpers.js";

/*
 * Template polls: an admin uploads the option pictures and creates the
 * poll; players vote once and may move their vote; counts show after a vote
 * or once the poll is closed; closing stores the winner and tells everyone.
 */

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const PRIVATE_KEYS = /email|password|recovery|banned|role|discord|createdBy|userId/i;

let colour = 0;
/** A PNG no other option has. */
function picture(): Buffer {
	colour += 1;
	return solidPng(4, 3, [colour % 256, (colour >> 8) % 256, 9, 255]);
}

function uploadImage(a: TestAgent, body: Buffer, type = "image/png") {
	return a.post("/admin/event-polls/images")
		.set("Content-Type", type)
		.send(body);
}

async function imageIds(admin: TestAgent, count: number): Promise<number[]> {
	const ids: number[] = [];
	for (let i = 0; i < count; i++) {
		const res = await uploadImage(admin, picture());
		expect(res.status).toBe(200);
		ids.push(res.body.imageId as number);
	}
	return ids;
}

async function makePoll(admin: TestAgent, options = 2, closesAt = new Date(Date.now() + HOUR), title = "Next mosaic"): Promise<{ id: number; optionIds: number[] }> {
	const ids = await imageIds(admin, options);
	const res = await admin.post("/admin/event-polls")
		.send({ title, closesAt: closesAt.toISOString(), options: ids.map((imageId, index) => ({ title: `Option ${index + 1}`, imageId })) });
	expect(res.status, JSON.stringify(res.body)).toBe(200);
	return { id: res.body.id as number, optionIds: ids };
}

/** A signed-in player old enough and with enough pixels to vote. */
async function voter(name: string) {
	const signed = await staffAgent(UserRole.User, { name, pixelsPainted: VOTE_MIN_PIXELS });
	await prisma.user.update({ where: { id: signed.user.id }, data: { createdAt: new Date(Date.now() - 2 * DAY) } });
	return signed;
}

const vote = (a: TestAgent, pollId: number, optionId: unknown) => a.post(`/event/polls/${pollId}/vote`)
	.send({ optionId });

interface PollView {
	id: number;
	open: boolean;
	totalVotes: number | null;
	myVote: number | null;
	winnerOptionId: number | null;
	closedAt: string | null;
	options: { id: number; title: string; imageUrl: string; votes: number | null; percent: number | null }[];
}

async function pollFor(a: TestAgent, pollId: number): Promise<PollView> {
	const res = await a.get("/event/polls");
	expect(res.status).toBe(200);
	return (res.body.polls as PollView[]).find(poll => poll.id === pollId)!;
}

describe("event polls", () => {
	let admin: TestAgent;
	let adminId: number;

	beforeAll(async () => {
		await setupDb();
		const staff = await staffAgent(UserRole.Admin, { name: "poll_admin" });
		admin = staff.agent;
		adminId = staff.user.id;
	});

	beforeEach(async () => {
		await prisma.eventPollVote.deleteMany();
		await prisma.eventPollOption.deleteMany();
		await prisma.eventPoll.deleteMany();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe("who may do what", () => {
		it("the admin routes refuse visitors (401) and players and moderators (403)", async () => {
			const { agent: player } = await staffAgent(UserRole.User, { name: "poll_plain" });
			const { agent: mod } = await staffAgent(UserRole.Moderator, { name: "poll_mod" });
			const routes: ["get" | "post", string][] = [
				["get", "/admin/event-polls"],
				["post", "/admin/event-polls"],
				["post", "/admin/event-polls/images"],
				["post", "/admin/event-polls/1/close"],
				["post", "/admin/event-polls/1/delete"]
			];
			const anonymous = await agent();
			for (const [method, url] of routes) {
				expect((await anonymous[method](url)).status, url).toBe(401);
				expect((await player[method](url)).body, url).toEqual({ error: "Forbidden", status: 403 });
				expect((await mod[method](url)).body, url).toEqual({ error: "Forbidden", status: 403 });
			}
			expect((await anonymous.post("/event/polls/1/vote")
				.send({ optionId: 1 })).status).toBe(401);
		});
	});

	describe("admin: pictures and polls", () => {
		it("takes a PNG up to 512 KiB and refuses other files", async () => {
			const ok = await uploadImage(admin, picture());
			expect(ok.body).toMatchObject({ success: true, width: 4, height: 3 });
			expect(ok.body.imageId).toBeGreaterThan(0);
			expect((await uploadImage(admin, picture(), "image/jpeg")).status).toBe(400);
			expect((await uploadImage(admin, Buffer.from("not a picture at all"))).status).toBe(400);
			// The PNG signature with nothing readable after it.
			expect((await uploadImage(admin, Buffer.concat([picture()
				.subarray(0, 8), Buffer.alloc(40, 1)]))).status).toBe(400);
			expect((await uploadImage(admin, Buffer.alloc(POLL_IMAGE_MAX_BYTES + 1, 1))).status).toBe(413);
			expect(await prisma.eventPollOption.count()).toBe(1);
		});

		it("creates a poll from 2 to 6 uploaded pictures and validates every field", async () => {
			const ids = await imageIds(admin, 7);
			const closesAt = new Date(Date.now() + HOUR).toISOString();
			const options = (list: number[]) => list.map((imageId, index) => ({ title: `Option ${index + 1}`, imageId }));
			const create = (body: object) => admin.post("/admin/event-polls")
				.send(body);
			const bad: object[] = [
				{ closesAt, options: options(ids.slice(0, 2)) },
				{ title: "   ", closesAt, options: options(ids.slice(0, 2)) },
				{ title: "x".repeat(121), closesAt, options: options(ids.slice(0, 2)) },
				{ title: "Bad\u0007title", closesAt, options: options(ids.slice(0, 2)) },
				{ title: "T", closesAt: "soon", options: options(ids.slice(0, 2)) },
				{ title: "T", closesAt: new Date(Date.now() - 1000).toISOString(), options: options(ids.slice(0, 2)) },
				{ title: "T", closesAt: new Date(Date.now() + 61 * DAY).toISOString(), options: options(ids.slice(0, 2)) },
				{ title: "T", closesAt, options: options(ids.slice(0, 1)) },
				{ title: "T", closesAt, options: options(ids) },
				{ title: "T", closesAt, options: "two" },
				{ title: "T", closesAt, options: [{ title: "A", imageId: ids[0] }, { title: "", imageId: ids[1] }] },
				{ title: "T", closesAt, options: [{ title: "A", imageId: ids[0] }, { title: "B", imageId: ids[0] }] },
				{ title: "T", closesAt, options: [{ title: "A", imageId: ids[0] }, { title: "B", imageId: 999_999 }] },
				{ title: "T", closesAt, options: [{ title: "A", imageId: ids[0] }, { title: "B", imageId: "2" }] }
			];
			for (const body of bad) {
				expect((await create(body)).status, JSON.stringify(body)
					.slice(0, 80)).toBe(400);
			}
			// A refused poll leaves nothing behind and keeps the pictures free.
			expect(await prisma.eventPoll.count()).toBe(0);
			expect(await prisma.eventPollOption.count({ where: { pollId: 0 } })).toBe(7);

			const res = await create({ title: "  Six  ", closesAt, options: options(ids.slice(0, 6)) });
			expect(res.status).toBe(200);
			const poll = await prisma.eventPoll.findUniqueOrThrow({ where: { id: res.body.id } });
			expect(poll).toMatchObject({ title: "Six", createdBy: adminId, closedAt: null, winnerOptionId: null });
			const stored = await prisma.eventPollOption.findMany({ where: { pollId: poll.id }, orderBy: { position: "asc" } });
			expect(stored.map(option => [option.id, option.position, option.title])).toEqual(ids.slice(0, 6)
				.map((id, index) => [id, index, `Option ${index + 1}`]));
			// A picture in a poll cannot be used by a second poll.
			expect((await create({ title: "Again", closesAt, options: options([ids[0]!, ids[6]!]) })).status).toBe(400);
			expect(await prisma.eventPoll.count()).toBe(1);
			const log = await waitForLog("event-poll", { actorId: adminId });
			expect(JSON.parse(log.details)).toMatchObject({ op: "create", pollId: poll.id, title: "  Six  " });
		});

		it("lists polls with live counts for admins", async () => {
			const { id, optionIds } = await makePoll(admin, 3);
			const a = await voter("poll_count_a");
			const b = await voter("poll_count_b");
			expect((await vote(a.agent, id, optionIds[1])).status).toBe(200);
			expect((await vote(b.agent, id, optionIds[1])).status).toBe(200);
			const res = await admin.get("/admin/event-polls");
			const poll = (res.body.polls as PollView[]).find(entry => entry.id === id)!;
			expect(poll).toMatchObject({ open: true, totalVotes: 2, winnerOptionId: null });
			expect(poll.options.map(option => [option.votes, option.percent])).toEqual([[0, 0], [2, 100], [0, 0]]);
		});
	});

	describe("players: voting", () => {
		it("hides counts until the player voted, lets them move the vote, and never names a voter", async () => {
			const { id, optionIds } = await makePoll(admin, 3);
			const a = await voter("poll_a");
			const b = await voter("poll_b");
			const visitor = await agent();

			const before = await pollFor(a.agent, id);
			expect(before).toMatchObject({ open: true, totalVotes: null, myVote: null, winnerOptionId: null });
			expect(before.options.map(option => [option.votes, option.percent])).toEqual([[null, null], [null, null], [null, null]]);
			expect(before.options[0]!.imageUrl).toMatch(new RegExp(`^/event/polls/${id}/options/${optionIds[0]}/image\\.png\\?v=[\\da-f]{12}$`));

			expect((await vote(a.agent, id, optionIds[0])).body).toEqual({ success: true });
			expect((await vote(b.agent, id, optionIds[2])).status).toBe(200);
			const after = await pollFor(a.agent, id);
			expect(after).toMatchObject({ totalVotes: 2, myVote: optionIds[0] });
			expect(after.options.map(option => [option.votes, option.percent])).toEqual([[1, 50], [0, 0], [1, 50]]);

			// A second vote moves the first: still one row per player.
			expect((await vote(a.agent, id, optionIds[2])).status).toBe(200);
			expect(await prisma.eventPollVote.count({ where: { pollId: id } })).toBe(2);
			const moved = await pollFor(a.agent, id);
			expect(moved.myVote).toBe(optionIds[2]);
			expect(moved.options.map(option => option.votes)).toEqual([0, 0, 2]);

			// A visitor sees the options and no counts.
			const open = await visitor.get("/event/polls");
			expect(open.body.voteBlock).toBeNull();
			expect(open.body.rules).toEqual({ minAccountAgeHours: 24, minPixels: 100 });
			const seen = (open.body.polls as PollView[]).find(poll => poll.id === id)!;
			expect(seen.totalVotes).toBeNull();
			expect(seen.options.every(option => option.votes === null)).toBe(true);
			expect(JSON.stringify(open.body)).not.toMatch(PRIVATE_KEYS);
			expect(JSON.stringify((await a.agent.get("/event/polls")).body)).not.toMatch(PRIVATE_KEYS);
		});

		it("two votes of one player at the same time leave one row", async () => {
			const { id, optionIds } = await makePoll(admin, 2);
			const a = await voter("poll_race");
			const results = await Promise.all([vote(a.agent, id, optionIds[0]), vote(a.agent, id, optionIds[1]), vote(a.agent, id, optionIds[0])]);
			expect(results.map(res => res.status)).toEqual([200, 200, 200]);
			expect(await prisma.eventPollVote.count({ where: { pollId: id, userId: a.user.id } })).toBe(1);
		});

		it("refuses a new account, an account with too few pixels and a suspended one, and says why", async () => {
			const { id, optionIds } = await makePoll(admin, 2);
			const fresh = await staffAgent(UserRole.User, { name: "poll_fresh", pixelsPainted: 5000 });
			const few = await staffAgent(UserRole.User, { name: "poll_few", pixelsPainted: VOTE_MIN_PIXELS - 1 });
			await prisma.user.update({ where: { id: few.user.id }, data: { createdAt: new Date(Date.now() - 2 * DAY) } });
			const timedOut = await voter("poll_timeout");
			await prisma.user.update({ where: { id: timedOut.user.id }, data: { timeoutUntil: new Date(Date.now() + HOUR) } });

			expect((await vote(fresh.agent, id, optionIds[0])).body).toEqual({ error: "Your account must be a day old to vote", status: 403 });
			expect((await vote(few.agent, id, optionIds[0])).body).toEqual({ error: "Paint 100 pixels to vote", status: 403 });
			expect((await vote(timedOut.agent, id, optionIds[0])).body).toEqual({ error: "Suspended accounts cannot vote", status: 403 });
			expect((await fresh.agent.get("/event/polls")).body.voteBlock).toBe("new");
			expect((await few.agent.get("/event/polls")).body.voteBlock).toBe("pixels");
			expect((await timedOut.agent.get("/event/polls")).body.voteBlock).toBe("suspended");
			expect(await prisma.eventPollVote.count()).toBe(0);

			// At exactly 100 pixels and a day old the vote counts.
			const ok = await voter("poll_edge");
			expect((await ok.agent.get("/event/polls")).body.voteBlock).toBeNull();
			expect((await vote(ok.agent, id, optionIds[0])).status).toBe(200);
		});

		it("refuses a bad option, an option of another poll, an unknown poll and a closed poll", async () => {
			const first = await makePoll(admin, 2);
			const other = await makePoll(admin, 2);
			const a = await voter("poll_bad");
			for (const optionId of [undefined, "1", 0, 1.5, null]) {
				expect((await vote(a.agent, first.id, optionId)).status, String(optionId)).toBe(400);
			}
			expect((await vote(a.agent, first.id, other.optionIds[0])).status).toBe(400);
			expect((await vote(a.agent, 999_999, first.optionIds[0])).status).toBe(404);
			expect((await vote(a.agent, first.id, first.optionIds[0])).status).toBe(200);

			// Past its time, before the sweep ran: closed for votes already.
			await prisma.eventPoll.update({ where: { id: first.id }, data: { closesAt: new Date(Date.now() - 1000) } });
			expect((await vote(a.agent, first.id, first.optionIds[1])).body).toEqual({ error: "This poll is closed", status: 409 });
			expect((await prisma.eventPollVote.findFirstOrThrow({ where: { pollId: first.id } })).optionId).toBe(first.optionIds[0]);
		});
	});

	describe("closing", () => {
		it("the sweep closes a poll whose time passed, stores the winner and tells every player once", async () => {
			await clearSystemNotifications();
			const { id, optionIds } = await makePoll(admin, 3, new Date(Date.now() + HOUR), "Winter mosaic");
			const voters = await Promise.all(["poll_w1", "poll_w2", "poll_w3"].map(voter));
			await vote(voters[0]!.agent, id, optionIds[1]);
			await vote(voters[1]!.agent, id, optionIds[1]);
			await vote(voters[2]!.agent, id, optionIds[2]);

			await closeDuePolls(prisma);
			expect((await prisma.eventPoll.findUniqueOrThrow({ where: { id } })).closedAt).toBeNull();

			await prisma.eventPoll.update({ where: { id }, data: { closesAt: new Date(Date.now() - 1000) } });
			// The event sweep runs the poll sweep.
			await settleDueEvents(prisma);
			await settleDueEvents(prisma);
			const closed = await prisma.eventPoll.findUniqueOrThrow({ where: { id } });
			expect(closed.closedAt).not.toBeNull();
			expect(closed.winnerOptionId).toBe(optionIds[1]);
			const notices = await prisma.systemNotification.findMany({ where: { title: "Vote closed: Winter mosaic" } });
			expect(notices).toHaveLength(1);
			expect(notices[0]!.message).toBe("The vote \"Winter mosaic\" is closed.\n\n**Winner** Option 2\n\n**Votes** 2 of 3 (66.7%)");

			// Everyone sees the result now, voter or not.
			const seen = await pollFor(await agent(), id);
			expect(seen).toMatchObject({ open: false, totalVotes: 3, winnerOptionId: optionIds[1] });
			expect(seen.options.map(option => [option.votes, option.percent])).toEqual([[0, 0], [2, 66.7], [1, 33.3]]);
		});

		it("an admin closes early; a tie goes to the earlier option; no votes means no winner", async () => {
			await clearSystemNotifications();
			const tie = await makePoll(admin, 3, new Date(Date.now() + HOUR), "Tie");
			const a = await voter("poll_t1");
			const b = await voter("poll_t2");
			await vote(a.agent, tie.id, tie.optionIds[2]);
			await vote(b.agent, tie.id, tie.optionIds[1]);
			expect((await admin.post(`/admin/event-polls/${tie.id}/close`)).body).toEqual({ success: true });
			expect((await prisma.eventPoll.findUniqueOrThrow({ where: { id: tie.id } })).winnerOptionId).toBe(tie.optionIds[1]);
			expect((await admin.post(`/admin/event-polls/${tie.id}/close`)).status).toBe(400);
			expect((await admin.post("/admin/event-polls/999999/close")).status).toBe(404);

			const empty = await makePoll(admin, 2, new Date(Date.now() + HOUR), "Empty");
			expect((await admin.post(`/admin/event-polls/${empty.id}/close`)).status).toBe(200);
			expect((await prisma.eventPoll.findUniqueOrThrow({ where: { id: empty.id } })).winnerOptionId).toBeNull();
			expect((await prisma.systemNotification.findFirstOrThrow({ where: { title: "Vote closed: Empty" } })).message).toBe("The vote \"Empty\" is closed. Nobody voted.");
			expect(await prisma.systemNotification.count({ where: { title: { startsWith: "Vote closed: " } } })).toBe(2);
		});

		it("closing twice at the same time closes once", async () => {
			await clearSystemNotifications();
			const { id } = await makePoll(admin, 2, new Date(Date.now() + HOUR), "Twice");
			const results = await Promise.all([admin.post(`/admin/event-polls/${id}/close`), admin.post(`/admin/event-polls/${id}/close`)]);
			expect(results.map(res => res.status)
				.sort()).toEqual([200, 400]);
			expect(await prisma.systemNotification.count({ where: { title: "Vote closed: Twice" } })).toBe(1);
		});

		it("a poll closed more than three days ago leaves the players' list; the sweep drops unused pictures after a day", async () => {
			const recent = await makePoll(admin, 2);
			const old = await makePoll(admin, 2);
			await prisma.eventPoll.update({ where: { id: recent.id }, data: { closedAt: new Date(Date.now() - 2 * DAY) } });
			await prisma.eventPoll.update({ where: { id: old.id }, data: { closedAt: new Date(Date.now() - 4 * DAY) } });
			const listed = (await (await agent()).get("/event/polls")).body.polls as PollView[];
			expect(listed.map(poll => poll.id)).toEqual([recent.id]);

			const [stale, fresh] = await imageIds(admin, 2);
			await prisma.eventPollOption.update({ where: { id: stale! }, data: { createdAt: new Date(Date.now() - 25 * HOUR) } });
			await closeDuePolls(prisma);
			expect(await prisma.eventPollOption.count({ where: { id: stale! } })).toBe(0);
			expect(await prisma.eventPollOption.count({ where: { id: fresh! } })).toBe(1);
			expect(await prisma.eventPollOption.count({ where: { pollId: recent.id } })).toBe(2);
		});
	});

	describe("pictures, deletion and account removal", () => {
		it("serves an option's picture to anyone, cached for good, with a download name on request", async () => {
			const bytes = picture();
			const upload = await uploadImage(admin, bytes);
			const [second] = await imageIds(admin, 1);
			const created = await admin.post("/admin/event-polls")
				.send({ title: "Pictures", closesAt: new Date(Date.now() + HOUR).toISOString(), options: [{ title: "Snow fox: v2", imageId: upload.body.imageId }, { title: "Other", imageId: second }] });
			const pollId = created.body.id as number;
			const a = await agent();
			const url = `/event/polls/${pollId}/options/${upload.body.imageId}/image.png`;
			const res = await a.get(url);
			expect(res.status).toBe(200);
			expect(res.headers["content-type"]).toBe("image/png");
			expect(res.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
			expect(isPng(res.body as Buffer)).toBe(true);
			expect((res.body as Buffer).equals(bytes)).toBe(true);
			expect((await a.get(url)
				.set("If-None-Match", res.headers["etag"] as string)).status).toBe(304);
			expect((await a.get(`${url}?download=1`)).headers["content-disposition"]).toBe("attachment; filename=\"Snow-fox-v2.png\"");
			// Not under another poll's address, and not before a poll holds it.
			expect((await a.get(`/event/polls/${pollId + 1}/options/${upload.body.imageId}/image.png`)).status).toBe(404);
			const [loose] = await imageIds(admin, 1);
			expect((await a.get(`/event/polls/0/options/${loose}/image.png`)).status).toBe(404);
			expect((await a.get(`/event/polls/x/options/1/image.png`)).status).toBe(404);
		});

		it("deleting a poll removes its options and votes; deleting an account removes its votes", async () => {
			const kept = await makePoll(admin, 2);
			const gone = await makePoll(admin, 2);
			const a = await voter("poll_del_a");
			const b = await voter("poll_del_b");
			await vote(a.agent, kept.id, kept.optionIds[0]);
			await vote(b.agent, kept.id, kept.optionIds[1]);
			await vote(a.agent, gone.id, gone.optionIds[0]);

			expect((await admin.post(`/admin/event-polls/${gone.id}/delete`)).body).toEqual({ success: true });
			expect(await prisma.eventPoll.count({ where: { id: gone.id } })).toBe(0);
			expect(await prisma.eventPollOption.count({ where: { pollId: gone.id } })).toBe(0);
			expect(await prisma.eventPollVote.count({ where: { pollId: gone.id } })).toBe(0);
			expect(await prisma.eventPollVote.count({ where: { pollId: kept.id } })).toBe(2);
			expect((await admin.post(`/admin/event-polls/${gone.id}/delete`)).status).toBe(404);

			await new UserService(prisma)
				.deleteAccount(a.user.id);
			expect(await prisma.eventPollVote.findMany({ where: { pollId: kept.id }, select: { userId: true } })).toEqual([{ userId: b.user.id }]);
		});
	});
});
