import { beforeAll, describe, expect, it } from "vitest";
import { createPainter } from "../paint/helpers.js";
import { prisma, setupDb } from "../staff/helpers.js";

/** POST /me/auto-buy: the auto buy choice is kept on the account, so every device has it. */
describe("auto buy choice", () => {
	beforeAll(async () => {
		await setupDb();
	});

	it("is off for a new account", async () => {
		const painter = await createPainter();
		const me = await painter.agent.get("/me");
		expect(me.status)
			.toBe(200);
		expect(me.body.autoBuyProduct)
			.toBeNull();
	});

	it("saves one upgrade, replaces it and switches it off; /me shows it to every session", async () => {
		const painter = await createPainter();
		for (const product of [70, 80, null]) {
			const res = await painter.agent.post("/me/auto-buy")
				.send({ product });
			expect(res.status)
				.toBe(200);
			expect(res.body)
				.toEqual({ success: true, autoBuyProduct: product });
			expect((await painter.agent.get("/me")).body.autoBuyProduct)
				.toBe(product);
			expect((await prisma.user.findUniqueOrThrow({ where: { id: painter.user.id } })).autoBuyProduct)
				.toBe(product);
		}
	});

	it("refuses anything that is not a repeatable upgrade and keeps the old choice", async () => {
		const painter = await createPainter();
		await painter.agent.post("/me/auto-buy")
			.send({ product: 70 });
		for (const body of [{ product: 100 }, { product: "70" }, { product: 70.5 }, {}, { product: [70] }]) {
			const res = await painter.agent.post("/me/auto-buy")
				.send(body);
			expect(res.status)
				.toBe(400);
		}
		expect((await painter.agent.get("/me")).body.autoBuyProduct)
			.toBe(70);
	});

	it("needs a session", async () => {
		const { agent } = await import("../helpers/app.js");
		const res = await (await agent()).post("/me/auto-buy")
			.send({ product: 70 });
		expect(res.status)
			.toBe(401);
	});
});
