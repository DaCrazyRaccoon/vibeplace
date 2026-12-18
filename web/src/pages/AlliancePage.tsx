/**
 * `/alliance/:id`: what everyone may see of an alliance (GET /alliances/:id,
 * no sign-in needed): banner, avatar, name, level, numbers, description and
 * top members. A signed-in player without an alliance can ask to join when
 * the alliance takes requests, and withdraw the request.
 */
import { AllianceCrest } from "@/components/map/AllianceCrest";
import { useEffect, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router";
import { toast } from "sonner";
import { MapPin, Shield } from "lucide-react";
import { api, ApiError, type MyAllianceJoinRequests, type PublicAlliance } from "@/api";
import { AllianceStat } from "@/components/map/AllianceDialog";
import { AllianceAvatar, AllianceBanner } from "@/components/map/AlliancePerks";
import { AllianceLevelBadge, PlayerLink } from "@/components/map/AllianceSocial";
import { StatusScreen } from "@/components/StatusScreen";
import { Button } from "@/components/ui/button";
import { CopyValue } from "@/components/ui/copy-value";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorState } from "@/components/ui/state";
import { Textarea } from "@/components/ui/textarea";
import { ALLIANCE_REQUEST_MESSAGE_MAX, alliancePagePath, unescapeDescription } from "@/game/alliance";
import { useT, type TranslationKey } from "@/i18n";
import { formatRelativeTime } from "@/lib/format-time";
import { mapPath } from "@/lib/social-links";
import { useLatestRequest } from "@/lib/use-latest-request";
import { cn } from "@/lib/utils";
import { useAuthReady, useAuthStore } from "@/stores/auth";

const HEADING = "text-xs font-medium text-text-muted";
/** Every state of the join part is one row of this height: nothing under it moves when the answer comes. */
const JOIN_ROW = "flex min-h-11 flex-wrap items-center gap-x-3 gap-y-2";

function PageSkeleton() {
  const t = useT();
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4 py-2" aria-label={t("common.loading")}>
      <div className="flex items-center gap-3">
        <Skeleton className="size-16 shrink-0 rounded-lg" />
        <div className="min-w-0 flex-1 space-y-2">
          <Skeleton className="h-7 w-48 max-w-full" />
          <Skeleton className="h-5 w-20" />
        </div>
      </div>
      <div className="grid grid-cols-3 gap-2">
        {Array.from({ length: 3 }, (_, i) => (
          <Skeleton key={i} className="h-[3.875rem] rounded-lg" />
        ))}
      </div>
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-11 w-40" />
      <Skeleton className="h-9 w-56 max-w-full max-sm:h-11" />
      <Skeleton className="h-4 w-28" />
      <div className="space-y-1">
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} className="h-11 w-full" />
        ))}
      </div>
    </div>
  );
}

function requestErrorKey(error: unknown): TranslationKey {
  if (error instanceof ApiError) {
    if (error.status === 409 && /open join requests/i.test(error.message)) return "alliance.page.request.limit";
    if (error.status === 409 && /already in/i.test(error.message)) return "alliance.page.request.other";
    if (error.status === 403 && /accept/i.test(error.message)) return "alliance.page.request.closed";
    if (error.status === 403) return "alliance.page.request.refused";
  }
  return "alliance.page.request.error";
}

/** The join part: what a visitor can do depends on who they are. */
function JoinBox({ alliance }: { alliance: PublicAlliance }) {
  const t = useT();
  const ready = useAuthReady();
  const user = useAuthStore((s) => s.user);
  const [mine, setMine] = useState<MyAllianceJoinRequests | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [writing, setWriting] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const latest = useLatestRequest();
  const canAsk = user != null && user.allianceId == null;
  const userId = user?.id;

  useEffect(() => {
    if (!canAsk) return;
    latest.run(api.getMyAllianceJoinRequests(), setMine, () => setMine({ requests: [], max: 0 }));
    return () => latest.cancel();
  }, [latest, canAsk, userId, attempt]);

  if (!ready) return <Skeleton className="h-11 w-40" />;
  if (!user) {
    return (
      <div className={JOIN_ROW}>
        <Button asChild className="max-sm:h-11">
          <Link to={`/login?r=${encodeURIComponent(alliancePagePath(alliance.id))}`}>{t("alliance.page.signIn")}</Link>
        </Button>
      </div>
    );
  }
  if (user.allianceId === alliance.id) return <p className={cn(JOIN_ROW, "text-sm text-text-muted")}>{t("alliance.page.request.member")}</p>;
  if (user.allianceId != null) return <p className={cn(JOIN_ROW, "text-sm text-text-muted")}>{t("alliance.page.request.other")}</p>;
  if (mine == null) return <Skeleton className="h-11 w-40" />;

  const pending = mine.requests.find((request) => request.allianceId === alliance.id);

  const send = (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    api
      .requestToJoinAlliance(alliance.id, message.trim() || undefined)
      .then(() => {
        toast.success(t("alliance.page.request.sent"));
        setWriting(false);
        setMessage("");
        setAttempt((n) => n + 1);
      })
      .catch((error: unknown) => toast.error(t(requestErrorKey(error), { max: mine.max })))
      .finally(() => setBusy(false));
  };

  const withdraw = () => {
    setBusy(true);
    api
      .withdrawAllianceJoinRequest(alliance.id)
      .then(() => toast.success(t("alliance.page.request.withdrawn")))
      .catch(() => toast.error(t("alliance.error.action")))
      .finally(() => {
        setBusy(false);
        setAttempt((n) => n + 1);
      });
  };

  if (pending) {
    return (
      <div className={JOIN_ROW}>
        <p className="text-sm text-text-muted">{t("alliance.page.request.pending", { when: formatRelativeTime(new Date(pending.createdAt)) })}</p>
        <Button variant="outline" size="sm" className="max-sm:h-11" onClick={withdraw} disabled={busy}>
          {t("alliance.page.request.withdraw")}
        </Button>
      </div>
    );
  }
  if (!alliance.acceptRequests) return <p className={cn(JOIN_ROW, "text-sm text-text-muted")}>{t("alliance.page.request.closed")}</p>;
  if (!writing) {
    return (
      <div className={JOIN_ROW}>
        <Button className="max-sm:h-11" onClick={() => setWriting(true)}>
          {t("alliance.page.request")}
        </Button>
      </div>
    );
  }
  return (
    <form onSubmit={send} className="space-y-2">
      <Label htmlFor="alliance-request-message">{t("alliance.page.request.message")}</Label>
      <Textarea
        id="alliance-request-message"
        value={message}
        onChange={(event) => setMessage(event.target.value)}
        maxLength={ALLIANCE_REQUEST_MESSAGE_MAX}
        rows={3}
        className="max-sm:text-base"
      />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" className="max-sm:h-11" onClick={() => setWriting(false)} disabled={busy}>
          {t("common.cancel")}
        </Button>
        <Button type="submit" className="max-sm:h-11" disabled={busy}>
          {t("alliance.page.request.send")}
        </Button>
      </div>
    </form>
  );
}

export default function AlliancePage() {
  const t = useT();
  const { id: rawId } = useParams();
  const id = Number(rawId);
  const valid = Number.isInteger(id) && id > 0;
  const [loaded, setLoaded] = useState<{ id: number; alliance: PublicAlliance } | null>(null);
  const [error, setError] = useState<{ id: number; missing: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const latest = useLatestRequest();

  useEffect(() => {
    if (!valid) return;
    latest.run(
      api.getPublicAlliance(id),
      (alliance) => {
        setLoaded({ id, alliance });
        setError(null);
      },
      (e) => setError({ id, missing: e instanceof ApiError && e.status === 404 }),
    );
    return () => latest.cancel();
  }, [latest, id, valid, attempt]);

  const backToMap = (
    <Button asChild variant="outline" className="max-sm:h-11">
      <Link to="/">{t("common.backToMap")}</Link>
    </Button>
  );
  if (!valid || (error?.id === id && error.missing)) {
    return <StatusScreen className="py-10" icon={<Shield className="size-6" aria-hidden />} title={t("alliance.page.notFound")} action={backToMap} />;
  }
  if (error?.id === id) {
    return (
      <div className="mx-auto max-w-3xl py-2">
        <ErrorState description={t("alliance.page.error")} onRetry={() => setAttempt((n) => n + 1)} retryLabel={t("common.retry")} />
      </div>
    );
  }
  if (loaded?.id !== id) return <PageSkeleton />;

  const { alliance } = loaded;
  const description = unescapeDescription(alliance.description);
  const stats: [string, number][] = [
    [t("alliance.page.rank"), alliance.rank],
    [t("alliance.members"), alliance.members],
    [t("alliance.pixels"), alliance.pixelsPainted],
  ];
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4 py-2">
      <AllianceBanner hash={alliance.bannerHash} />
      <div className="flex items-center gap-3">
        <AllianceAvatar name={alliance.name} hash={alliance.avatarHash} className="size-16" />
        <div className="min-w-0 flex-1 space-y-1">
          <h1 dir="auto" className="text-2xl font-semibold [overflow-wrap:anywhere]">
            {alliance.name}
            <AllianceCrest id={alliance.id} className="ml-2 [&_svg]:size-5" />
          </h1>
          <p className="flex flex-wrap items-center gap-2 text-sm text-text-muted">
            <AllianceLevelBadge level={alliance.level} />
            <span>{t("alliance.page.since", { date: new Date(alliance.createdAt).toLocaleDateString(undefined, { dateStyle: "medium" }) })}</span>
          </p>
        </div>
      </div>
      <dl className="grid grid-cols-3 gap-2">
        {stats.map(([label, value]) => (
          // A number is never broken over two lines: a phone shows a large one short.
          <AllianceStat key={label} label={label} value={value} />
        ))}
      </dl>
      <p dir="auto" className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">
        {description || <span className="text-text-muted">{t("alliance.description.none")}</span>}
      </p>

      <JoinBox alliance={alliance} />

      <div className="flex flex-wrap items-center gap-2">
        {alliance.hq ? (
          <Button asChild variant="outline" size="sm" className="max-sm:h-11">
            <Link to={mapPath(alliance.hq.latitude, alliance.hq.longitude)}>
              <MapPin className="size-4" aria-hidden />
              {t("alliance.page.showOnMap")}
            </Link>
          </Button>
        ) : null}
        <CopyValue
          value={`${window.location.origin}${alliancePagePath(alliance.id)}`}
          label={t("alliance.page.copy")}
          copiedMessage={t("alliance.page.copied")}
          className="min-w-0 max-w-full text-xs max-sm:min-h-11"
        />
      </div>

      <section aria-label={t("alliance.page.top")} className="space-y-2">
        <h2 className={HEADING}>{t("alliance.page.top")}</h2>
        {alliance.topMembers.length === 0 ? (
          <p className="text-sm text-text-muted">{t("alliance.page.top.empty")}</p>
        ) : (
          <ol className="space-y-1">
            {alliance.topMembers.map((member, i) => (
              <li key={member.id} className="flex min-h-11 items-center gap-2.5 rounded-lg border border-border bg-surface-sunken px-3">
                <span className="w-7 shrink-0 text-center text-sm font-semibold tabular-nums text-text-muted" aria-label={t("lb.rank", { rank: i + 1 })}>
                  {i + 1}
                </span>
                <span className="min-w-0 flex-1 text-sm">
                  <PlayerLink id={member.id} name={member.name} className="flex min-h-11 items-center py-2" />
                </span>
                <span className="shrink-0 text-sm font-semibold tabular-nums">{t("common.pixelCount", { count: member.pixelsPainted.toLocaleString() })}</span>
              </li>
            ))}
          </ol>
        )}
      </section>

      {alliance.regions && alliance.regions.length > 0 ? (
        <section aria-label={t("alliance.page.regions")} className="space-y-2">
          <h2 className={HEADING}>{t("alliance.page.regions")}</h2>
          <p className="text-sm text-text-muted">{t("alliance.page.regions.hint")}</p>
          <ul className="space-y-1">
            {alliance.regions.map((region) => (
              <li key={region.cityId} className="flex min-h-11 items-center gap-2.5 rounded-lg border border-border bg-surface-sunken px-3">
                <MapPin className="size-4 shrink-0 text-text-muted" aria-hidden />
                <Link
                  to={mapPath(region.latitude, region.longitude)}
                  className="min-w-0 flex-1 break-words py-2 text-sm underline decoration-dotted underline-offset-4 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                >
                  <bdi>{region.name}</bdi>
                </Link>
                <span className="shrink-0 text-xs text-text-muted">{t("alliance.page.regions.since", { when: formatRelativeTime(new Date(region.since)) })}</span>
                <span className="w-12 shrink-0 text-right text-sm font-semibold tabular-nums">{t("region.share", { share: region.share })}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
