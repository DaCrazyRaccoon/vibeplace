import { screen } from "@testing-library/react";
import type userEvent from "@testing-library/user-event";

/**
 * Where things are in the alliance dialog: four sections, and inside
 * Members and Manage (More for a member) one row of views.
 */
export type AlliancePlace = "overview" | "chat" | "ranking" | "contributions" | "activity" | "roster" | "treasury" | "template" | "settings";

const SECTION: Record<AlliancePlace, RegExp> = {
  overview: /^Overview/,
  chat: /^Chat/,
  ranking: /^Members/,
  contributions: /^Members/,
  activity: /^Members/,
  roster: /^Members/,
  treasury: /^(Manage|More)$/,
  template: /^(Manage|More)$/,
  settings: /^Manage$/,
};

const VIEW: Partial<Record<AlliancePlace, RegExp>> = {
  ranking: /^Ranking$/,
  contributions: /^Contributions$/,
  activity: /^Activity$/,
  roster: /^Roster/,
  treasury: /^Treasury$/,
  template: /^Template$/,
  settings: /^Settings$/,
};

/** Opens a section of the alliance dialog and, inside it, the view. */
export async function goTo(user: ReturnType<typeof userEvent.setup>, place: AlliancePlace): Promise<void> {
  await user.click(await screen.findByRole("tab", { name: SECTION[place] }));
  const view = VIEW[place];
  if (view) await user.click(await screen.findByRole("radio", { name: view }));
}
