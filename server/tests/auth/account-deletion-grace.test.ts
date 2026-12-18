import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agent } from "../helpers/app.js";
import { ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { login } from "../helpers/session.js";
import { sweepAccountDeletions } from "../../src/services/account-deletion.js";
import { loggedIn } from "./helpers.js";

const DAY = 24 * 60 * 60 * 1000;

describe("account deletion with a grace period", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		process.env["ACCOUNT_DELETE_GRACE_DAYS"] = "7";
	});
	afterAll(() => {
		process.env["ACCOUNT_DELETE_GRACE_DAYS"] = "0";
	});

	it("records the request, says when the account goes, and signs it out everywhere", async () => {
		const { user, agent: a } = await loggedIn();
		const res = await a.delete("/me")
			.send({ confirmText: user.name, password: user.password });
		expect(res.status)
			.toBe(200);
		const deletesAt = Date.parse(res.body.deletesAt);
		expect(deletesAt - Date.now())
			.toBeGreaterThan(6.9 * DAY);
		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row.role)
			.toBe("user");
		expect(row.deletionRequestedAt).not.toBeNull();
		expect(await prisma.session.count({ where: { userId: user.id } }))
			.toBe(0);
		expect((await a.get("/me")).status)
			.toBe(401);
	});

	it("signing in during the grace period cancels it and says so", async () => {
		const { user, agent: a } = await loggedIn();
		await a.delete("/me")
			.send({ confirmText: user.name, password: user.password });
		expect((await login(await agent(), user.name, user.password)).status)
			.toBe(200);
		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row.deletionRequestedAt)
			.toBeNull();
		const notes = await prisma.notification.findMany({ where: { userId: user.id, title: "Account deletion cancelled" } });
		expect(notes)
			.toHaveLength(1);
		// Nothing left for the sweep.
		await sweepAccountDeletions(prisma, new Date(Date.now() + 8 * DAY));
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).role)
			.toBe("user");
	});

	it("the sweep deletes the account only once the grace period is over", async () => {
		const { user, agent: a } = await loggedIn();
		await a.delete("/me")
			.send({ confirmText: user.name, password: user.password });
		await sweepAccountDeletions(prisma, new Date(Date.now() + 6 * DAY));
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).role)
			.toBe("user");
		await sweepAccountDeletions(prisma, new Date(Date.now() + 7 * DAY + 60_000));
		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row.role)
			.toBe("deleted");
		expect(row.deletionRequestedAt)
			.toBeNull();
		// A deleted account can no longer sign in.
		await expect(login(await agent(), user.name, user.password)).rejects.toThrow(/403/);
	});
});
