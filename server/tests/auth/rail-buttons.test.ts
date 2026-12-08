import { beforeAll, describe, expect, it } from "vitest";
import { createPainter } from "../paint/helpers.js";
import { prisma, setupDb } from "../staff/helpers.js";

/** POST /me/rail-buttons: the buttons kept in view on the map follow the account. */
describe("rail buttons choice", () => {
	beforeAll(async () => {
		await setupDb();
	});

	it("is the default set (null) for a new account", async () => {
		const painter = await createPainter();
		const me = await painter.agent.get("/me");
		expect(me.status)
			.toBe(200);
		expect(me.body.railButtons)
			.toBeNull();
	});

	it("saves a choice, an empty one and the default; /me shows it to every session", async () => {
		const painter = await createPainter();
		for (const pinned of [["leaderboard", "alliance", "templates"], [], ["leaderboard", "alliance", "archive", "help", "locate", "measure", "templates", "editor"], null]) {
			const res = await painter.agent.post("/me/rail-buttons")
				.send({ pinned });
			expect(res.status)
				.toBe(200);
			expect(res.body)
				.toEqual({ success: true, railButtons: pinned });
			expect((await painter.agent.get("/me")).body.railButtons)
				.toEqual(pinned);
			expect((await prisma.user.findUniqueOrThrow({ where: { id: painter.user.id } })).railButtons)
				.toBe(pinned === null ? null : pinned.join(","));
		}
	});

	it("refuses unknown ids, repeats and other shapes, and keeps the old choice", async () => {
		const painter = await createPainter();
		await painter.agent.post("/me/rail-buttons")
			.send({ pinned: ["help"] });
		for (const body of [{ pinned: ["nope"] }, { pinned: ["help", "help"] }, { pinned: "help" }, { pinned: [1] }, {}, { pinned: { 0: "help" } }]) {
			const res = await painter.agent.post("/me/rail-buttons")
				.send(body);
			expect(res.status)
				.toBe(400);
		}
		expect((await painter.agent.get("/me")).body.railButtons)
			.toEqual(["help"]);
	});

	it("needs a session", async () => {
		const { agent } = await import("../helpers/app.js");
		const res = await (await agent()).post("/me/rail-buttons")
			.send({ pinned: [] });
		expect(res.status)
			.toBe(401);
	});
});
