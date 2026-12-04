/**
 * Shared scaffolding for the admin page tests (area TF6).
 *
 * - `createApiMock()` builds the object the `vi.mock("@/api")` factories
 *   hand out: the strict fake of ../helpers/api-fake.ts. A method the test
 *   did not stub fails the test; stub a request that must stay in flight
 *   with `pending()`.
 * - `installRadixPolyfills()` adds the pointer-capture / scrollIntoView
 *   stubs Radix Select needs under jsdom.
 * - Fixtures return fully-typed server payloads with the quirks intact.
 */
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect } from "vitest";
import type {
  AdminGameEvent,
  AdminUserDetail,
  MeProfile,
  ModerationLogEntry,
} from "@/api/types";
import {
  createApiMock as createStrictApiMock,
  pending,
  resetApiMock as resetStrictApiMock,
  type ApiMock,
} from "../helpers/api-fake";
import { makeMeProfile } from "../helpers/user";

export type { ApiMock };
export { pending };

/** The strict fake (../helpers/api-fake.ts): an unstubbed call fails the test. */
export function createApiMock(): ApiMock {
  return createStrictApiMock({ onUnexpected: "throw" });
}

/** Clears calls and restores every method to its strict default. */
export function resetApiMock(api: unknown): void {
  resetStrictApiMock(api as ApiMock);
}

export function installRadixPolyfills(): void {
  const proto = Element.prototype;
  if (typeof proto.hasPointerCapture !== "function") proto.hasPointerCapture = () => false;
  if (typeof proto.setPointerCapture !== "function") proto.setPointerCapture = () => {};
  if (typeof proto.releasePointerCapture !== "function") proto.releasePointerCapture = () => {};
  if (typeof proto.scrollIntoView !== "function") proto.scrollIntoView = () => {};
}

export function renderWithRouter(ui: ReactNode, path = "/admin") {
  return render(<MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>);
}

/** Radix Select opens on a primary-button mouse pointerdown. */
export function openSelect(trigger: HTMLElement): void {
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
}

export async function chooseOption(trigger: HTMLElement, name: string | RegExp): Promise<void> {
  openSelect(trigger);
  const option = await screen.findByRole("option", { name });
  fireEvent.click(option);
  await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
}

/** Waits for the ConfirmDialog and presses the button called `name` inside it. */
export async function confirmDialog(name: string | RegExp): Promise<HTMLElement> {
  const dialog = await screen.findByRole("alertdialog");
  fireEvent.click(within(dialog).getByRole("button", { name }));
  return dialog;
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Lets already-settled promises run their React state updates. */
export async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

export function makeMe(overrides: Partial<MeProfile> = {}): MeProfile {
  return makeMeProfile({
    id: 1,
    name: "Root",
    country: "US",
    verified: true,
    charges: { cooldownMs: 30_000, count: 10, max: 10, boost: null },
    role: "admin",
    ...overrides,
  });
}

export function makeAdminUser(overrides: Partial<AdminUserDetail> = {}): AdminUserDetail {
  return {
    userId: 42,
    id: 42,
    name: "Alice",
    droplets: 1234,
    picture: null,
    role: "user",
    timeout_until: null,
    ban_reason: null,
    reported_times: 2,
    timeouts_count: 1,
    same_ip_accounts: 3,
    alliance_id: null,
    pixels_painted: 56789,
    phone_validated: false,
    discord: null,
    ...overrides,
  };
}

export function makeEvent(overrides: Partial<AdminGameEvent> = {}): AdminGameEvent {
  return {
    id: 1,
    title: "Party",
    message: null,
    tiles: [{ x: 1, y: 2 }],
    locationLat: 10.5,
    locationLng: -20.25,
    templateCode: null,
    rewardDroplets: 100_000,
    lowerCooldown: false,
    startsAt: "2026-09-01T00:00:00.000Z",
    endsAt: "2026-09-10T00:00:00.000Z",
    endedAt: null,
    payouts: null,
    createdBy: 1,
    createdAt: "2026-09-01T00:00:00.000Z",
    ...overrides,
  };
}

export function makeLogEntry(overrides: Partial<ModerationLogEntry> = {}): ModerationLogEntry {
  return {
    id: 1,
    actorId: 3,
    actorName: "Mod",
    action: "ban",
    targetUserId: 9,
    targetName: "Bob",
    details: {},
    hasImage: false,
    createdAt: "2026-09-01T10:00:00.000Z",
    ...overrides,
  };
}
