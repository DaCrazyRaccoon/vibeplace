import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import sharp from "sharp";
import type TestAgent from "supertest/lib/agent.js";
import { agent } from "../helpers/app.js";
import { deletePlayerMessages } from "../../src/services/ticket-message.js";
import { pruneDiscordTickets } from "../../src/services/discord-ticket.js";
import { createUser, prisma, setupDb, staffAgent, UserRole } from "./helpers.js";

const KEY = "k".repeat(40);
const OPENER = "111111111111111111";

describe("Discord tickets on the website", () => {
	let mod: TestAgent;
	let player: TestAgent;
	let bot: TestAgent;
	let linked: Awaited<ReturnType<typeof createUser>>;
	let media: string;
	const saved = process.env["BOT_API_KEY"];

	const call = (method: "get" | "post", path: string, body?: unknown) => {
		const request = bot[method](path)
			.set("Authorization", `Bearer ${KEY}`);
		return body === undefined ? request : request.send(body as object);
	};
	const ticket = (over = {}) => ({ id: 7, category: "Bug", site: "vibeplace.art", openerId: OPENER, openerName: "anna", siteUserId: linked.id, answers: [{ label: "What went wrong?", value: "It broke" }], status: "open", createdAt: "2026-12-20T10:00:00Z", ...over });
	const message = (id: number, over = {}) => ({ id: `22222222222222222${id}`, kind: "opener", authorName: "anna", body: `line ${id}`, files: [], createdAt: `2026-12-20T10:0${id}:00Z`, ...over });

	beforeAll(async () => {
		process.env["BOT_API_KEY"] = KEY;
		media = mkdtempSync(path.join(tmpdir(), "discord-files-"));
		process.env["EVENT_MEDIA_DIR"] = media;
		await setupDb();
		bot = await agent();
		({ agent: mod } = await staffAgent(UserRole.Moderator, { name: "dt_mod" }));
		await prisma.user.updateMany({ where: { name: "dt_mod" }, data: { nickname: "Raccoon" } });
		({ agent: player } = await staffAgent(UserRole.User, { name: "dt_player" }));
		linked = await createUser({ name: "dt_linked" });
	});

	afterAll(() => {
		delete process.env["EVENT_MEDIA_DIR"];
		rmSync(media, { recursive: true, force: true });
		if (saved === undefined) delete process.env["BOT_API_KEY"];
		else process.env["BOT_API_KEY"] = saved;
	});

	beforeEach(async () => {
		await prisma.discordTicketMessage.deleteMany();
		await prisma.discordTicket.deleteMany();
		const res = await call("post", "/bot/tickets/sync", { ticket: ticket(), messages: [message(1), message(2, { files: [{ key: "a-333333333333333331", name: "a.png", type: "image/png", size: 4, state: "ok", source: "https://cdn.test" }] })] });
		expect(res.status)
			.toBe(200);
	});

	it("shows a copied ticket with its form and messages; a repeated sync stores nothing twice", async () => {
		await call("post", "/bot/tickets/sync", { ticket: ticket({ claimedBy: "Bob" }), messages: [message(2, { files: [{ key: "a-333333333333333331", name: "a.png", type: "image/png", size: 4, state: "ok", source: "https://cdn.test" }] }), message(3, { kind: "staff", authorName: "Bob" })] });
		const { body } = await mod.get("/moderator/discord-tickets/7");
		expect(body.ticket)
			.toMatchObject({ id: 7, category: "Bug", claimedBy: "Bob", player: { userId: linked.id, name: "dt_linked" } });
		expect(body.answers)
			.toEqual([{ label: "What went wrong?", value: "It broke" }]);
		expect(body.messages.map((m: { body: string }) => m.body))
			.toEqual(["line 1", "line 2", "line 3"]);
		expect(body.messages[1].files)
			.toEqual([{ key: "a-333333333333333331", name: "a.png", type: "image/png", size: 4, state: "ok" }]);
		expect((await mod.get("/moderator/discord-tickets")).body.tickets)
			.toMatchObject([{ id: 7, messageCount: 3, waiting: false }]);
	});

	it("notes and pictures go to a bot that knows them, never to an older one", async () => {
		const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: "red" } })
			.png()
			.toBuffer();
		await mod.post("/moderator/discord-tickets/7/messages")
			.send({ body: "Alt of #5", note: true });
		const sent = await mod.post("/moderator/discord-tickets/7/messages")
			.field("body", "")
			.attach("pictures", png, "../my shot.exe.png");
		expect(sent.status)
			.toBe(200);
		expect(sent.body.messages.slice(-2))
			.toMatchObject([{ kind: "webnote", body: "Alt of #5" }, { kind: "web", body: "", files: [{ name: "my shot.exe.png", type: "image/png", state: "ok" }] }]);

		expect((await call("get", "/bot/tickets/outbox")).body.replies)
			.toEqual([]);
		const { replies } = (await call("get", "/bot/tickets/outbox?full=1")).body;
		expect(replies)
			.toMatchObject([{ note: true, body: "Alt of #5", files: [] }, { note: false, files: [{ name: "my shot.exe.png" }] }]);
		const file = await call("get", `/bot/tickets/files/${replies[1].files[0].key}`);
		expect(file.headers["content-type"])
			.toBe("image/png");

		const fake = await mod.post("/moderator/discord-tickets/7/messages")
			.field("body", "x")
			.attach("pictures", Buffer.from("<svg/>"), "a.png");
		expect(fake.status)
			.toBe(400);
		expect((await player.post("/moderator/discord-tickets/7/messages")
			.field("body", "x")).status)
			.toBe(403);
	});

	it("a copied staff note is no answer to the player", async () => {
		await call("post", "/bot/tickets/sync", { ticket: ticket(), messages: [message(5, { kind: "note", authorName: "Bob", body: "looks fine" })] });
		expect((await mod.get("/moderator/discord-tickets")).body.tickets[0])
			.toMatchObject({ waiting: true, messageCount: 3 });
		expect((await mod.get("/moderator/discord-tickets?ticket=7&status=closed")).body.tickets)
			.toMatchObject([{ id: 7 }]);
		expect((await mod.get("/moderator/discord-tickets/7/transcript")).body.text)
			.toContain("Bob (staff note): looks fine");
	});

	it("a website reply goes to the bot with the staff name and is confirmed once", async () => {
		const sent = await mod.post("/moderator/discord-tickets/7/messages")
			.send({ body: "We fixed it" });
		expect(sent.body.messages.at(-1))
			.toMatchObject({ kind: "web", author: "Raccoon", state: "pending" });
		const { replies } = (await call("get", "/bot/tickets/outbox")).body;
		expect(replies)
			.toEqual([{ id: expect.any(Number), ticketId: 7, author: "Raccoon", body: "We fixed it" }]);

		// The bot's own message was copied before the confirmation: one line stays.
		const posted = message(4, { kind: "bot", authorName: "vibeplace", body: "Raccoon: We fixed it" });
		await call("post", "/bot/tickets/sync", { ticket: ticket(), messages: [posted] });
		expect((await call("post", `/bot/tickets/outbox/${replies[0].id}`, { discordId: posted.id })).status)
			.toBe(200);
		expect((await call("get", "/bot/tickets/outbox")).body.replies)
			.toEqual([]);
		const { messages } = (await mod.get("/moderator/discord-tickets/7")).body;
		expect(messages.filter((m: { body: string }) => m.body.includes("We fixed it")))
			.toMatchObject([{ kind: "web", state: "sent" }]);
	});

	it("closing fails a waiting reply, keeps the ticket readable and refuses new replies", async () => {
		await mod.post("/moderator/discord-tickets/7/messages")
			.send({ body: "late" });
		await call("post", "/bot/tickets/sync", {
			ticket: ticket({
				status: "closed", closedAt: new Date()
					.toISOString(), closedBy: "Bob", closeReason: "Fixed" 
			}) 
		});
		expect((await call("get", "/bot/tickets/outbox")).body.replies)
			.toEqual([]);
		expect((await mod.get("/moderator/discord-tickets/7")).body.messages.at(-1))
			.toMatchObject({ body: "late", state: "failed" });
		expect((await mod.post("/moderator/discord-tickets/7/messages")
			.send({ body: "x" })).status)
			.toBe(409);
		expect((await mod.get("/moderator/discord-tickets?status=closed")).body.total)
			.toBe(1);
		const file = (await mod.get("/moderator/discord-tickets/7/transcript")).body;
		expect(file.name)
			.toBe("discord-ticket-0007.txt");
		expect(file.text)
			.toContain("anna: line 1");
		expect(file.text)
			.toContain("Raccoon (from the website): late [not delivered]");
	});

	it("loses the link to a deleted account", async () => {
		await prisma.$transaction(tx => deletePlayerMessages(tx, linked.id));
		expect((await mod.get("/moderator/discord-tickets/7")).body.ticket.player)
			.toBeNull();
	});

	it("removes closed tickets after a year", async () => {
		await call("post", "/bot/tickets/sync", {
			ticket: ticket({
				status: "closed", closedAt: new Date()
					.toISOString() 
			}) 
		});
		await pruneDiscordTickets(prisma);
		expect(await prisma.discordTicket.count())
			.toBe(1);
		await pruneDiscordTickets(prisma, Date.now() + 366 * 86_400_000);
		expect(await prisma.discordTicket.count())
			.toBe(0);
		expect(await prisma.discordTicketMessage.count())
			.toBe(0);
	});

	it("keeps replies, edits, deletions, emojis and previews of the messages", async () => {
		const emoji = "<:pepe:444444444444444441>";
		await call("post", "/bot/tickets/sync", {
			ticket: ticket(),
			messages: [
				message(1, { body: `changed ${emoji}`, editedAt: "2026-12-20T11:00:00Z" }),
				message(4, { replyTo: "222222222222222221", body: "", embeds: [{ title: "A page", url: "https://a.test", description: null, fields: [], footer: null, gif: false, file: { key: "m-222222222222222224-0", name: "preview", type: "image/png", size: 0, state: "ok" } }] })
			],
			deleted: ["222222222222222222"]
		});
		const { messages } = (await mod.get("/moderator/discord-tickets/7")).body;
		expect(messages)
			.toHaveLength(3);
		expect(messages[0])
			.toMatchObject({ body: `changed ${emoji}`, editedAt: expect.any(String), deletedAt: null });
		expect(messages[1])
			.toMatchObject({ body: "line 2", deletedAt: expect.any(String) });
		expect(messages[2])
			.toMatchObject({ replyTo: { author: "anna", body: "changed :pepe:" }, embeds: [{ title: "A page", file: { key: "m-222222222222222224-0" } }] });
		const { text } = (await mod.get("/moderator/discord-tickets/7/transcript")).body;
		expect(text)
			.toContain("changed :pepe:");
		expect(text)
			.toContain("line 2 [file: a.png] [deleted on Discord]");
	});

	it("keeps files for staff only, opens media and downloads everything else", async () => {
		const upload = (key: string, bytes: Buffer) => call("post", `/bot/tickets/files/${key}`)
			.set("Content-Type", "application/octet-stream")
			.send(bytes);
		const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), Buffer.alloc(100, 1)]);
		expect((await upload("a-333333333333333331", png)).status)
			.toBe(200);
		expect((await upload("a-333333333333333332", Buffer.from("<html><script>alert(1)</script>"))).status)
			.toBe(200);
		const picture = await mod.get("/moderator/discord-files/a-333333333333333331");
		expect(picture.headers["content-type"])
			.toBe("image/png");
		expect(picture.body)
			.toEqual(png);
		const part = await mod.get("/moderator/discord-files/a-333333333333333331")
			.set("Range", "bytes=0-3");
		expect([part.status, part.headers["content-range"]])
			.toEqual([206, "bytes 0-3/108"]);
		const page = await mod.get("/moderator/discord-files/a-333333333333333332");
		expect([page.headers["content-type"], page.headers["content-disposition"]])
			.toEqual(["application/octet-stream", "attachment"]);

		expect((await player.get("/moderator/discord-files/a-333333333333333331")).status)
			.toBe(403);
		expect((await bot.get("/moderator/discord-files/a-333333333333333331")).status)
			.toBe(401);
		expect((await mod.get("/moderator/discord-files/a-333333333333333339")).status)
			.toBe(404);
		expect((await upload("..%2F..%2Fx", png)).status)
			.toBe(400);
		expect((await bot.post("/bot/tickets/files/a-333333333333333331")
			.send(png)).status)
			.toBe(401);
		expect((await upload("a-333333333333333333", Buffer.alloc(25 * 1024 * 1024 + 1))).status)
			.toBe(413);

		// The files go with the ticket.
		await call("post", "/bot/tickets/sync", { ticket: ticket({ status: "closed", closedAt: "2026-12-20T12:00:00Z" }) });
		await pruneDiscordTickets(prisma, Date.now() + 366 * 86_400_000);
		expect(existsSync(path.join(media, "discord", "a-333333333333333331")))
			.toBe(false);
	});

	it("keeps players and callers without the key out, and refuses a bad body", async () => {
		expect((await player.get("/moderator/discord-tickets")).status)
			.toBe(403);
		expect((await player.post("/moderator/discord-tickets/7/messages")
			.send({ body: "x" })).status)
			.toBe(403);
		expect((await bot.get("/bot/tickets/outbox")).status)
			.toBe(401);
		expect((await call("post", "/bot/tickets/sync", { ticket: ticket({ openerId: "x" }) })).status)
			.toBe(400);
		expect((await call("post", "/bot/tickets/sync", { ticket: ticket(), messages: [message(1, { kind: "web" })] })).status)
			.toBe(400);
		expect((await mod.get("/moderator/discord-tickets/99")).status)
			.toBe(404);
		expect((await mod.get("/moderator/discord-tickets/count")).body)
			.toEqual({ enabled: true, open: 1 });
	});
});
