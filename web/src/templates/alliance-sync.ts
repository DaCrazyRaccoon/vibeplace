/**
 * The alliance template on a member's map (group A). It is shown with the
 * player's own templates but is not one of them: it is never saved in this
 * browser, never uploaded to the account and does not count against the
 * 30-template limit. store.ts calls `withAllianceTemplate` when it builds the
 * shown list; components/map/AllianceTemplateSync.tsx keeps the entry in
 * step with the server.
 *
 * This file must not import store.ts (store.ts imports it).
 */
import type { Template } from "./model";

/** The fixed id of the alliance template in the shown list. */
export const ALLIANCE_TEMPLATE_ID = "alliance-template";

let entry: Template | null = null;

export const isAllianceTemplate = (template: Pick<Template, "id">) => template.id === ALLIANCE_TEMPLATE_ID;

/** The alliance template as the map shows it now, or null. */
export function allianceTemplateEntry(): Template | null {
  return entry;
}

export function setAllianceTemplateEntry(next: Template | null) {
  entry = next;
}

/** The player's own shown templates, then the alliance template (drawn last, listed last). */
export function withAllianceTemplate(list: Template[]): Template[] {
  const own = list.some(isAllianceTemplate) ? list.filter((template) => !isAllianceTemplate(template)) : list;
  return entry ? [...own, entry] : own;
}
