import { beforeAll, describe, expect, it } from "vitest";
import { agent } from "../helpers/app.js";
import { ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { loggedIn } from "../auth/helpers.js";

describe("known issues on the status page", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
	});

	it("only admins add and remove; everyone reads them in the summary", async () => {
		const player = await loggedIn();
		expect((await player.agent.post("/admin/known-issues")
			.send({ title: "Slow tiles" })).status)
			.toBe(403);
		const admin = await loggedIn({ role: "admin" });
		expect((await admin.agent.post("/admin/known-issues")
			.send({ title: "x" })).status)
			.toBe(400);
		const added = await admin.agent.post("/admin/known-issues")
			.send({ title: "  Slow tiles near Paris  " });
		expect(added.status)
			.toBe(200);
		expect(added.body.knownIssues)
			.toEqual([expect.objectContaining({ title: "Slow tiles near Paris" })]);
		const summary = await (await agent()).get("/status/summary");
		expect(summary.body.knownIssues.map((i: { title: string }) => i.title))
			.toEqual(["Slow tiles near Paris"]);
		const id = added.body.knownIssues[0].id as number;
		expect((await player.agent.post(`/admin/known-issues/${id}/remove`)).status)
			.toBe(403);
		const removed = await admin.agent.post(`/admin/known-issues/${id}/remove`);
		expect(removed.body.knownIssues)
			.toEqual([]);
		expect(await prisma.moderationLog.count({ where: { action: { in: ["known-issue-add", "known-issue-remove"] } } }))
			.toBe(2);
	});
});
