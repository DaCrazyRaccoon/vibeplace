/** `/changelog`: short patch notes, newest first (lib/changelog.ts). Public. */
import { RELEASES, type Release } from "@/lib/changelog";
import { useT, type TranslationKey } from "@/i18n";

const DATE = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

const SECTIONS: Array<{
  key: "added" | "changed" | "fixed";
  label: TranslationKey;
  mark: string;
  tone: string;
}> = [
  { key: "added", label: "changelog.added", mark: "+", tone: "text-success" },
  {
    key: "changed",
    label: "changelog.changed",
    mark: "~",
    tone: "text-warning",
  },
  {
    key: "fixed",
    label: "changelog.fixed",
    mark: "-",
    tone: "text-text-muted",
  },
];

export default function ChangelogPage() {
  const t = useT();
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-8">
      <h1 className="text-2xl font-semibold">{t("changelog.title")}</h1>
      {RELEASES.map((release) => (
        <ReleaseBlock key={release.date} release={release} />
      ))}
    </div>
  );
}

function ReleaseBlock({ release }: { release: Release }) {
  const t = useT();
  return (
    <section className="flex flex-col gap-3 border-t border-border pt-4">
      <h2 className="text-base font-semibold tabular-nums">
        <time dateTime={release.date}>
          {DATE.format(new Date(`${release.date}T00:00:00Z`))}
        </time>
      </h2>
      {SECTIONS.map(({ key, label, mark, tone }) => {
        const lines = release[key];
        if (!lines?.length) return null;
        return (
          <div key={key} className="flex flex-col gap-1">
            <h3 className="text-xs font-medium text-text-muted">{t(label)}</h3>
            <ul className="flex flex-col gap-0.5">
              {lines.map((line) => (
                <li key={line} className="flex gap-2 text-sm">
                  <span
                    aria-hidden
                    className={`w-3 shrink-0 font-mono ${tone}`}
                  >
                    {mark}
                  </span>
                  <span>{line}</span>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </section>
  );
}
