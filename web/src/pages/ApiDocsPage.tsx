/**
 * `/developers`: the public read API (server routes/public-api.ts). No account
 * or key; any site may call it. The base is this site's own address, so a
 * local install documents its own API.
 */
import { CopyValue } from "@/components/ui/copy-value";
import { useT, type TranslationKey } from "@/i18n";

const ENDPOINTS: { path: string; about: TranslationKey }[] = [
  { path: "/api/v1/status", about: "apiDocs.status" },
  { path: "/api/v1/events/active", about: "apiDocs.events" },
  { path: "/api/v1/events/history?limit=20", about: "apiDocs.history" },
  { path: "/api/v1/leaderboard/player/week", about: "apiDocs.leaderboard" },
  { path: "/api/v1/heatmap?window=24h", about: "apiDocs.heatmap" },
  { path: "/api/v1/archive/snapshots", about: "apiDocs.archive" },
  { path: "/files/s0/tiles/1024/1024.png", about: "apiDocs.tiles" },
];

export default function ApiDocsPage() {
  const t = useT();
  const origin = window.location.origin;
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold">{t("apiDocs.title")}</h1>
        <p className="text-sm text-text-muted">{t("apiDocs.intro")}</p>
      </div>
      <ul className="flex flex-col gap-3">
        {ENDPOINTS.map((endpoint) => (
          <li key={endpoint.path} className="flex flex-col gap-1 border-t border-border pt-3">
            <CopyValue
              value={`${origin}${endpoint.path}`}
              label={t("apiDocs.copy")}
              copiedMessage={t("apiDocs.copied")}
              className="font-mono text-sm [overflow-wrap:anywhere]"
            />
            <p className="text-sm text-text-muted">{t(endpoint.about)}</p>
          </li>
        ))}
      </ul>
      <section className="flex flex-col gap-2 border-t border-border pt-4">
        <h2 className="text-base font-semibold">{t("apiDocs.rules.title")}</h2>
        <ul className="list-disc space-y-1 pl-5 text-sm text-text-muted">
          <li>{t("apiDocs.rules.limit")}</li>
          <li>{t("apiDocs.rules.cache")}</li>
          <li>{t("apiDocs.rules.privacy")}</li>
          <li>{t("apiDocs.rules.stable")}</li>
        </ul>
      </section>
    </div>
  );
}
