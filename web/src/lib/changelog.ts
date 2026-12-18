/**
 * The /changelog page: short patch notes, newest first. One line per change,
 * a few words each. Add a release at the top when it goes live.
 */
import releases from "./changelog.json";

export interface Release {
  /** YYYY-MM-DD */
  date: string;
  added?: string[];
  changed?: string[];
  fixed?: string[];
}

// The data lives in changelog.json: the build also publishes it as
// /changelog.json, which the server reads for the changelog's link preview.
export const RELEASES: Release[] = releases;
