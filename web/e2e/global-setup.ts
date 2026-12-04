/**
 * Fail fast when the preview stack is not ready. The config has no webServer
 * block on purpose — the stack (backend + built SPA + MariaDB) must already
 * be running before the suite starts, and the accounts must exist
 * (node e2e/seed-preview.mjs, see e2e/README.md).
 */
import type { FullConfig } from "@playwright/test";
import { ACCOUNTS, assertLocalBaseUrl, DEFAULT_BASE_URL } from "./helpers";

export default async function globalSetup(config: FullConfig): Promise<void> {
  const baseURL = config.projects[0]?.use.baseURL ?? DEFAULT_BASE_URL;
  assertLocalBaseUrl(baseURL);

  let status: number | null = null;
  let reason = "";
  try {
    const res = await fetch(`${baseURL}/`, { redirect: "manual" });
    status = res.status;
  } catch (error) {
    reason = error instanceof Error ? error.message : String(error);
  }
  if (status !== 200) {
    const detail = status == null ? `failed (${reason})` : `returned HTTP ${status}`;
    throw new Error(
      `[e2e] The preview stack is not reachable: GET ${baseURL}/ ${detail}. ` +
        `Start the backend on ${baseURL} (it must serve the built SPA) and run the suite again.`,
    );
  }

  // Every account the flows use must sign in. A missing account would
  // otherwise surface as dozens of unrelated login failures.
  const failures: string[] = [];
  for (const account of Object.values(ACCOUNTS)) {
    const res = await fetch(`${baseURL}/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: account.username, password: account.password }),
    });
    if (res.status !== 200) failures.push(`${account.username} (${account.role}): HTTP ${res.status}`);
  }
  if (failures.length > 0) {
    throw new Error(
      `[e2e] These accounts cannot sign in on ${baseURL}: ${failures.join(", ")}. ` +
        `Create them with: cd app && node e2e/seed-preview.mjs (see e2e/README.md).`,
    );
  }
}
