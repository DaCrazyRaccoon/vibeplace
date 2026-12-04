import { afterEach, describe, expect, it } from "vitest";
import { isDisposableEmail } from "../../src/services/account-security.js";
import {
	parseDisposableList,
	refreshDisposableDomains,
	refreshedDisposableCount,
	setRefreshedDisposableDomains,
	startDisposableDomainRefresh
} from "../../src/services/disposable-domains.js";

const filler = Array.from({ length: 5000 }, (_, index) => `throwaway-${index}.example`);
const listText = (...extra: string[]): string => [...filler, ...extra].join("\n");
const respond = (body: string, status = 200) => (async () => new Response(body, { status })) as unknown as typeof fetch;

afterEach(() => {
	setRefreshedDisposableDomains([]);
	delete process.env["DISPOSABLE_EMAIL_REFRESH"];
	delete process.env["DISPOSABLE_EMAIL_LIST_URL"];
});

describe("refreshed throwaway email domains", () => {
	it("blocks a domain that only the refreshed list has, and its subdomains", async () => {
		expect(isDisposableEmail("a@fresh-temp-domain.example")).toBe(false);
		expect(await refreshDisposableDomains(respond(listText("Fresh-Temp-Domain.example", "# a comment", "")))).toBe(5001);
		expect(isDisposableEmail("a@fresh-temp-domain.example")).toBe(true);
		expect(isDisposableEmail("a@mx.fresh-temp-domain.example")).toBe(true);
		expect(isDisposableEmail("a@gmail.com")).toBe(false);
	});

	it("never blocks a well-known provider, even when the list names it", () => {
		const domains = parseDisposableList(listText("gmail.com", "outlook.com", "proton.me"));
		expect(domains.has("gmail.com")).toBe(false);
		expect(domains.has("outlook.com")).toBe(false);
		expect(domains.has("proton.me")).toBe(false);
	});

	it("drops lines that are not domains", () => {
		const domains = parseDisposableList(listText("<script>", "a b.com", "no-dot", "-bad.example", "ok-one.example"));
		expect(domains.size).toBe(5001);
		expect(domains.has("ok-one.example")).toBe(true);
	});

	it("keeps the previous list when the download fails or is implausible", async () => {
		await refreshDisposableDomains(respond(listText("kept-domain.example")));
		await expect(refreshDisposableDomains(respond("nope", 500))).rejects.toThrow("HTTP 500");
		await expect(refreshDisposableDomains(respond("only-one.example"))).rejects.toThrow("too short");
		await expect(refreshDisposableDomains(respond("<html>blocked</html>"))).rejects.toThrow("too short");
		expect(isDisposableEmail("a@kept-domain.example")).toBe(true);
		expect(refreshedDisposableCount()).toBe(5001);
	});

	it("only downloads over https", async () => {
		process.env["DISPOSABLE_EMAIL_LIST_URL"] = "http://lists.example/domains.txt";
		await expect(refreshDisposableDomains(respond(listText()))).rejects.toThrow("https");
	});

	it("stays off unless DISPOSABLE_EMAIL_REFRESH=1", () => {
		expect(startDisposableDomainRefresh()).toBeNull();
	});
});
