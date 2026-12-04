/**
 * Refreshed list of throwaway email domains.
 *
 * The bundled list (data/disposable-email-domains.ts) goes stale: temp-mail
 * providers add domains every week. With DISPOSABLE_EMAIL_REFRESH=1 the server
 * downloads a larger public list at start and once a week, and
 * isDisposableEmail (services/account-security.ts) checks both.
 *
 * The download is data only. It is size-capped, every line must look like a
 * domain, a short result is rejected, and well-known mail providers can never
 * be blocked by it. A failed download keeps the previous list.
 */

/** github.com/disposable/disposable-email-domains (generated daily, CC0). */
const DEFAULT_URL = "https://raw.githubusercontent.com/disposable/disposable-email-domains/master/domains.txt";
const MAX_BYTES = 16 * 1024 * 1024;
const MIN_DOMAINS = 5000;
const MAX_DOMAINS = 1_000_000;
const TIMEOUT_MS = 30_000;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const DOMAIN = /^(?=.{4,253}$)(?:[\da-z](?:[\da-z-]{0,61}[\da-z])?\.)+[a-z]{2,63}$/;

/** Providers a downloaded list can never block (a bad or poisoned list must not lock real players out). */
const NEVER_BLOCK: ReadonlySet<string> = new Set([
	"gmail.com",
	"googlemail.com",
	"outlook.com",
	"hotmail.com",
	"live.com",
	"msn.com",
	"yahoo.com",
	"ymail.com",
	"icloud.com",
	"me.com",
	"mac.com",
	"aol.com",
	"proton.me",
	"protonmail.com",
	"pm.me",
	"gmx.com",
	"gmx.net",
	"gmx.de",
	"web.de",
	"mail.com",
	"zoho.com",
	"fastmail.com",
	"tutanota.com",
	"tuta.com",
	"yandex.com",
	"yandex.ru",
	"mail.ru",
	"qq.com",
	"163.com",
	"naver.com",
	"orange.fr",
	"free.fr",
	"laposte.net",
	"videotron.ca",
	"bell.net",
	"sympatico.ca",
	"rogers.com",
	"shaw.ca",
	"telus.net",
	"comcast.net"
]);

let refreshed: ReadonlySet<string> = new Set();

export function disposableRefreshEnabled(): boolean {
	return process.env["DISPOSABLE_EMAIL_REFRESH"] === "1";
}

/** True when the refreshed list holds this exact domain (lowercase). */
export function isRefreshedDisposableDomain(domain: string): boolean {
	return refreshed.has(domain);
}

export function refreshedDisposableCount(): number {
	return refreshed.size;
}

/** The usable domains of a downloaded list; throws when the text is not a plausible list. */
export function parseDisposableList(text: string): Set<string> {
	const domains = new Set<string>();
	for (const raw of text.split("\n")) {
		const line = raw.trim()
			.toLowerCase();
		if (line === "" || line.startsWith("#")) continue;
		if (!DOMAIN.test(line) || NEVER_BLOCK.has(line)) continue;
		domains.add(line);
		if (domains.size > MAX_DOMAINS) throw new Error("disposable list is too long");
	}
	if (domains.size < MIN_DOMAINS) throw new Error(`disposable list is too short (${domains.size} domains)`);
	return domains;
}

/** Downloads the list once and swaps it in. Returns the new size; throws on any failure (the old list stays). */
export async function refreshDisposableDomains(fetcher: typeof fetch = fetch): Promise<number> {
	const url = process.env["DISPOSABLE_EMAIL_LIST_URL"]?.trim() || DEFAULT_URL;
	if (!url.startsWith("https://")) throw new Error("DISPOSABLE_EMAIL_LIST_URL must be https");
	const response = await fetcher(url, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "error" });
	if (!response.ok) throw new Error(`disposable list download failed: HTTP ${response.status}`);
	const bytes = await response.arrayBuffer();
	if (bytes.byteLength > MAX_BYTES) throw new Error("disposable list is too large");
	refreshed = parseDisposableList(new TextDecoder()
		.decode(bytes));
	return refreshed.size;
}

/** Test hook: replaces the refreshed list. */
export function setRefreshedDisposableDomains(domains: Iterable<string>): void {
	refreshed = new Set(domains);
}

/** First download now, then weekly. Returns the timer, or null when the refresh is off. */
export function startDisposableDomainRefresh(): NodeJS.Timeout | null {
	if (!disposableRefreshEnabled()) return null;
	const run = (): void => {
		refreshDisposableDomains()
			.then(count => console.log(`[DisposableEmail] refreshed list: ${count} domains`))
			.catch(error => console.error("[DisposableEmail] refresh failed, keeping the previous list:", error));
	};
	run();
	return setInterval(run, WEEK_MS);
}
