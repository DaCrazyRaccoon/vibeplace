/**
 * The /changelog page: short patch notes, newest first. One line per change,
 * a few words each. Add a release at the top when it goes live.
 */
export interface Release {
  /** YYYY-MM-DD */
  date: string;
  added?: string[];
  changed?: string[];
  fixed?: string[];
}

export const RELEASES: Release[] = [
  {
    date: "2026-12-20",
    added: [
      "Blind canvas event",
      "Kudos for players who helped you",
      "Helping hand achievement",
      "Alliances hold regions",
      "Droplet payback in held regions",
    ],
  },
  {
    date: "2026-12-19",
    added: [
      "Missing pixels only, for big templates",
      "Download my data",
      "Known issues on the status page",
      "Changelog",
      "Embed the live canvas on your site",
      "Save your player card",
      "Palette and Colour master achievements",
      "King of the hill event",
    ],
    changed: [
      "Account deletion waits 7 days",
      "VPN warning instead of a ban notice",
      "Appeals show when they were reviewed",
    ],
  },
  {
    date: "2026-12-18",
    added: ["Age check at signup", "Copyright report reason"],
    changed: ["Alliance template opacity is remembered"],
    fixed: ["Easy paint skipped newly added templates"],
  },
  {
    date: "2026-12-15",
    added: ["Easy paint on event templates"],
    fixed: ["One event template turned on all of them"],
  },
  {
    date: "2026-12-14",
    changed: ["Quieter dark theme", "Shorter labels everywhere"],
  },
  {
    date: "2026-12-13",
    added: [
      "Template modes: all pixels, inner outlines, outline",
      "Resize handles on the selected area",
      "Middle-click drags the map",
      "Report snapshots for staff",
    ],
    changed: ["Faster bucket with Easy paint", "Templates work across the world edge"],
    fixed: ["Banned accounts flagged as bots again"],
  },
  {
    date: "2026-12-12",
    added: ["Recharge boosts on quiet hours and streaks"],
    changed: ["No charges while banned or timed out", "Restored pixels show Admin"],
  },
  {
    date: "2026-12-11",
    added: [
      "Recap",
      "Alliance chat, levels and public pages",
      "Event history, polls and timelapse",
      "Shapes, gallery and favourite folders",
      "Profiles, friends, achievements and streaks",
      "Maintenance banner",
    ],
    changed: ["Shapes share one toolbar button", "Notification filters"],
  },
];
