/**
 * Minimal i18n layer. English is canonical; further
 * translations are added as sibling dictionaries and selected here.
 *
 * Usage: const t = useT(); t("shell.brand"); t("common.page", { page: 2, total: 5 })
 */
import { en, type TranslationKey } from "./en";

const dictionaries = { en } as const;
type Locale = keyof typeof dictionaries;

/** Active locale — single-locale for now, switch point for future translations. */
const activeLocale: Locale = "en";

export function translate(key: TranslationKey, params?: Record<string, string | number>): string {
  const dict: Record<string, string> = dictionaries[activeLocale];
  // A "<key>.one" entry, when present, is the singular form used for count 1.
  const singular = params?.["count"] === 1 ? dict[`${key}.one`] : undefined;
  let value: string = singular ?? dict[key] ?? key;
  if (params) {
    for (const [name, param] of Object.entries(params)) {
      value = value.replaceAll(`{${name}}`, String(param));
    }
  }
  return value;
}

export type TFunction = typeof translate;

/**
 * The translate function for components. It is `translate` itself, so its
 * identity never changes and effects can list it without re-running
 * (audit S-17). A future locale switch will read a context value here.
 */
export function useT(): TFunction {
  return translate;
}

export { en };
export type { TranslationKey };
