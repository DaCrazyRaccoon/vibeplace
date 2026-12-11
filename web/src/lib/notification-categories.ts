/**
 * Notification categories and the per-account filter over them.
 *
 * The server sends every notification with the same `type`
 * ("report_feedback"), so the category is read from the icon it sets and,
 * for the plain "info" icon, from the fixed titles it writes. Anything not
 * recognised (a staff message with a free title, a kind added later) is
 * "staff", which cannot be switched off: a notice a player must see is never
 * hidden by a filter.
 *
 * The choice is kept on this device, per account.
 */
import { create } from "zustand";
import type { NotificationItem } from "@/api/types";
import type { TranslationKey } from "@/i18n";

export type NotificationCategory =
  | "events"
  | "alliance"
  | "friends"
  | "achievements"
  | "reports"
  | "account"
  | "staff";

/** In the order the filter lists them. */
export const NOTIFICATION_CATEGORIES: readonly NotificationCategory[] = [
  "events",
  "alliance",
  "friends",
  "achievements",
  "reports",
  "account",
  "staff",
];

/** Always shown: security notices, staff announcements, moderation. */
export const LOCKED_CATEGORIES: ReadonlySet<NotificationCategory> = new Set(["account", "staff"]);

export const CATEGORY_LABEL: Record<NotificationCategory, TranslationKey> = {
  events: "notif.cat.events",
  alliance: "notif.cat.alliance",
  friends: "notif.cat.friends",
  achievements: "notif.cat.achievements",
  reports: "notif.cat.reports",
  account: "notif.cat.account",
  staff: "notif.cat.staff",
};

const BY_ICON: Record<string, NotificationCategory> = {
  event: "events",
  alliance: "alliance",
  friend: "friends",
  achievement: "achievements",
  report: "reports",
  "🔑": "account",
};

/** Titles the server writes with the plain "info", "warning" or "moderation" icon. */
const BY_TITLE: [RegExp, NotificationCategory][] = [
  [/^(Join request (approved|declined)|New join request|Alliance level \d+)$/, "alliance"],
  [
    /^(Username changed|Password changed|Password reset link|Verify your email( address)?|Your account recovery code|Your login name changed|Your account is linked|Your link request was declined|Your account link was removed)$/,
    "account",
  ],
];

/** A server that starts sending real types is read by their first word. */
const BY_TYPE: [RegExp, NotificationCategory][] = [
  [/^event/, "events"],
  [/^alliance/, "alliance"],
  [/^friend/, "friends"],
  [/^achievement/, "achievements"],
  [/^(account|security)/, "account"],
];

export function categoryOf(item: Pick<NotificationItem, "type" | "icon" | "title" | "isSystem">): NotificationCategory {
  if (Object.hasOwn(BY_ICON, item.icon)) return BY_ICON[item.icon];
  // A broadcast that is not about an event is a staff announcement.
  if (item.isSystem) return "staff";
  for (const [title, category] of BY_TITLE) if (title.test(item.title)) return category;
  for (const [type, category] of BY_TYPE) if (type.test(item.type)) return category;
  return "staff";
}

export type HiddenCategories = readonly NotificationCategory[];

export function isHidden(item: NotificationItem, hidden: HiddenCategories): boolean {
  if (hidden.length === 0) return false;
  const category = categoryOf(item);
  return !LOCKED_CATEGORIES.has(category) && hidden.includes(category);
}

export function visibleNotifications(items: NotificationItem[], hidden: HiddenCategories): NotificationItem[] {
  return hidden.length === 0 ? items : items.filter((item) => !isHidden(item, hidden));
}

/**
 * The unread badge with a filter on: the server's count less the unread
 * notifications of the loaded page that the filter hides.
 */
export function visibleUnreadCount(serverCount: number, page: NotificationItem[], hidden: HiddenCategories): number {
  const hiddenUnread = page.filter((item) => !item.read && isHidden(item, hidden)).length;
  return Math.max(0, serverCount - hiddenUnread);
}

/* ---------------- The stored choice ---------------- */

const storageKey = (userId: number) => `openplace:notif-hidden:${userId}`;

/** Only known, switchable categories survive a read of what is stored. */
function sanitize(value: unknown): NotificationCategory[] {
  if (!Array.isArray(value)) return [];
  return NOTIFICATION_CATEGORIES.filter((category) => !LOCKED_CATEGORIES.has(category) && value.includes(category));
}

function readStored(userId: number): NotificationCategory[] {
  try {
    return sanitize(JSON.parse(window.localStorage.getItem(storageKey(userId)) ?? "[]"));
  } catch {
    return [];
  }
}

function writeStored(userId: number, hidden: HiddenCategories): void {
  try {
    if (hidden.length === 0) window.localStorage.removeItem(storageKey(userId));
    else window.localStorage.setItem(storageKey(userId), JSON.stringify(hidden));
  } catch {
    // Storage full or blocked: the choice lasts until the page closes.
  }
}

interface NotificationFilterState {
  /** Hidden categories by account, read from storage on first use. */
  byUser: Record<number, HiddenCategories>;
  setCategory: (userId: number, category: NotificationCategory, shown: boolean) => void;
  showAll: (userId: number) => void;
}

const NONE: HiddenCategories = [];

export const useNotificationFilter = create<NotificationFilterState>()((set, get) => ({
  byUser: {},
  setCategory: (userId, category, shown) => {
    if (LOCKED_CATEGORIES.has(category)) return;
    const current = hiddenCategoriesOf(userId);
    const next = sanitize(shown ? current.filter((c) => c !== category) : [...current, category]);
    writeStored(userId, next);
    set({ byUser: { ...get().byUser, [userId]: next } });
  },
  showAll: (userId) => {
    writeStored(userId, NONE);
    set({ byUser: { ...get().byUser, [userId]: NONE } });
  },
}));

/** The hidden categories of an account (none when signed out). */
export function hiddenCategoriesOf(userId: number | undefined): HiddenCategories {
  if (!userId) return NONE;
  const state = useNotificationFilter.getState();
  const known = state.byUser[userId];
  if (known) return known;
  const stored = readStored(userId);
  const value = stored.length === 0 ? NONE : stored;
  // Kept so every reader gets the same array back.
  state.byUser[userId] = value;
  return value;
}

export function useHiddenCategories(userId: number | undefined): HiddenCategories {
  return useNotificationFilter((s) => (userId ? (s.byUser[userId] ?? hiddenCategoriesOf(userId)) : NONE));
}
