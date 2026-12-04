import type TestAgent from "supertest/lib/agent.js";

/** Logs the agent in through the real /login route; the session cookie sticks to the agent. */
export async function login(agent: TestAgent, name: string, password = "preview1234") {
	const res = await agent.post("/login").send({ username: name, password });
	if (res.status !== 200) throw new Error(`login failed for ${name}: ${res.status} ${res.text}`);
	return res;
}
