/**
 * `/u/:id`: a player's public profile. Anyone can open it. It shows the
 * name, badges, alliance, numbers, achievements and showcase; a signed-in
 * visitor can send a friend request, and the owner can remove artworks.
 */
import { showedLinkRefusal } from "@/components/account/social-link";
import { AllianceCrest } from "@/components/map/AllianceCrest";
import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { toast } from "sonner";
import { Ban, Download, HandHeart, MapPin, UserCheck, UserPlus, UserX } from "lucide-react";
import { playerCardSummary } from "@/lib/player-card";
import { saveWrappedSummary } from "@/lib/wrapped-image";
import { api, ApiError, type FriendState, type PublicProfile, type UserProfileResponse } from "@/api";
import { AchievementsGrid } from "@/components/social/AchievementsGrid";
import { ShowcaseGrid } from "@/components/social/ShowcaseGrid";
import { Flag } from "@/components/map/Flag";
import { PlayerBadges } from "@/components/PlayerBadges";
import { StatusScreen } from "@/components/StatusScreen";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { CopyValue } from "@/components/ui/copy-value";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, ErrorState } from "@/components/ui/state";
import { StatusBadge } from "@/components/ui/status-badge";
import { useT } from "@/i18n";
import { onLive } from "@/lib/live";
import { alliancePath, initials, mapPath, profileUrl } from "@/lib/social-links";
import { useLatestRequest } from "@/lib/use-latest-request";
import { useAuthReady, useAuthStore } from "@/stores/auth";

type Loaded = { state: "ready"; profile: UserProfileResponse } | { state: "missing" } | { state: "error" };
/** An answer and the page (player and viewer) it belongs to. */
type Kept = { key: string; loaded: Loaded };

/**
 * Whose profile is the player's own, remembered for the next page load: the
 * loading page then has the right shape before the sign-in check answers.
 */
const OWN_PROFILE_KEY = "openplace:own-profile-id";

function rememberedOwnId(): number | null {
  try {
    const id = Number(window.localStorage.getItem(OWN_PROFILE_KEY));
    return Number.isInteger(id) && id > 0 ? id : null;
  } catch {
    return null;
  }
}

function memberSince(month: string): string {
  const date = new Date(`${month}-01T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return "-";
  return date.toLocaleDateString(undefined, { month: "long", year: "numeric", timeZone: "UTC" });
}

function Tile({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 rounded-lg border border-border bg-surface-sunken px-3 py-2">
      <dt className="text-xs text-text-muted">{label}</dt>
      <dd className="min-w-0 break-words text-lg font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

function FriendActions({ profile, onChanged }: { profile: PublicProfile; onChanged: (state: FriendState) => void }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const state = profile.friend ?? "none";

  const run = (action: Promise<{ state: FriendState }>, done: string) => {
    setBusy(true);
    action
      .then((result) => {
        toast.success(done);
        setConfirmRemove(false);
        onChanged(result.state);
      })
      .catch((e: unknown) => showedLinkRefusal(e) || toast.error(e instanceof ApiError ? e.message : t("common.error.title")))
      .finally(() => setBusy(false));
  };
  const button = "touch-manipulation select-none max-sm:h-11";

  if (state === "friends") {
    return (
      <>
        <StatusBadge kind="success">{t("friends.state.friends")}</StatusBadge>
        <Button variant="outline" size="sm" className={button} disabled={busy} onClick={() => setConfirmRemove(true)}>
          <UserX className="size-4" aria-hidden />
          <span className="ml-1.5">{t("friends.remove")}</span>
        </Button>
        <ConfirmDialog
          open={confirmRemove}
          onOpenChange={setConfirmRemove}
          destructive
          busy={busy}
          title={t("friends.remove.title", { name: profile.name })}
          confirmLabel={t("friends.remove")}
          onConfirm={() => run(api.removeFriend(profile.id), t("friends.removed"))}
        />
      </>
    );
  }
  if (state === "outgoing") {
    return (
      <>
        <StatusBadge kind="pending">{t("friends.state.pending")}</StatusBadge>
        <Button variant="outline" size="sm" className={button} disabled={busy} onClick={() => run(api.removeFriend(profile.id), t("friends.cancelled"))}>
          {t("friends.cancel")}
        </Button>
      </>
    );
  }
  if (state === "incoming") {
    return (
      <>
        <Button size="sm" className={button} disabled={busy} onClick={() => run(api.acceptFriend(profile.id), t("friends.accepted"))}>
          <UserCheck className="size-4" aria-hidden />
          <span className="ml-1.5">{t("friends.accept")}</span>
        </Button>
        <Button variant="outline" size="sm" className={button} disabled={busy} onClick={() => run(api.declineFriend(profile.id), t("friends.declined"))}>
          {t("friends.decline")}
        </Button>
      </>
    );
  }
  if (!profile.acceptsFriendRequests) {
    return <p className="text-sm text-text-muted">{t("friends.closed")}</p>;
  }
  return (
    <Button size="sm" className={button} disabled={busy} onClick={() => run(api.requestFriend(profile.id), t("friends.requested"))}>
      <UserPlus className="size-4" aria-hidden />
      <span className="ml-1.5">{t("friends.add")}</span>
    </Button>
  );
}

/** Thanks this player: shown only while the viewer may give one; "Thanked" after. */
function KudosButton({ profile, onGiven }: { profile: PublicProfile; onGiven: (count: number) => void }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const kudos = profile.kudos;
  if (!kudos) return null;
  if (kudos.blocked === "recently") {
    return <StatusBadge kind="success">{t("kudos.given")}</StatusBadge>;
  }
  if (!kudos.canGive) return null;
  return (
    <Button
      variant="outline"
      size="sm"
      className="touch-manipulation select-none max-sm:h-11"
      disabled={busy}
      title={t("kudos.left", { count: kudos.left ?? 0 })}
      onClick={() => {
        setBusy(true);
        api
          .giveKudos(profile.id)
          .then((result) => {
            toast.success(t("kudos.sent", { name: profile.name }));
            onGiven(result.count);
          })
          .catch((e: unknown) => showedLinkRefusal(e) || toast.error(e instanceof ApiError ? e.message : t("common.error.title")))
          .finally(() => setBusy(false));
      }}
    >
      <HandHeart className="size-4" aria-hidden />
      <span className="ml-1.5">{t("kudos.give")}</span>
    </Button>
  );
}

/**
 * The loading page, shaped like the loaded one (picture, two lines, the
 * buttons a visitor gets, the link, six numbers) so the numbers and cards do
 * not jump when the profile arrives.
 */
function ProfileSkeleton({ actions }: { actions: boolean }) {
  const t = useT();
  return (
    <div className="flex flex-col gap-5" role="status" aria-label={t("profile.loading")}>
      <div className="flex items-start gap-4">
        <Skeleton className="size-16 shrink-0 rounded-full" />
        <div className="min-w-0 flex-1 space-y-1">
          <Skeleton className="h-8 w-40 max-w-full" />
          <Skeleton className="h-5 w-56 max-w-full" />
          {actions ? (
            <div className="pt-1">
              <Skeleton className="h-8 w-32 max-sm:h-11" />
            </div>
          ) : null}
        </div>
      </div>
      <Skeleton className="h-9 w-56 max-w-full max-sm:h-11" />
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="h-[62px] w-full" />
        ))}
      </div>
      <Skeleton className="h-40 w-full" />
    </div>
  );
}

export default function ProfilePage() {
  const t = useT();
  const params = useParams();
  const userId = /^[1-9]\d{0,9}$/.test(params.id ?? "") ? Number(params.id) : null;
  const viewerId = useAuthStore((s) => s.user?.id ?? null);
  const authReady = useAuthReady();
  const latest = useLatestRequest();
  const [kept, setKept] = useState<Kept | null>(null);
  // The friend state and the own view depend on who is signed in.
  const key = `${userId}:${viewerId}`;

  const load = useCallback(
    (quiet = false) => {
      if (userId === null) return;
      latest.run(
        api.getUserProfile(userId),
        (profile) => setKept({ key, loaded: { state: "ready", profile } }),
        (error) => {
          if (quiet) return;
          setKept({ key, loaded: { state: error instanceof ApiError && error.status === 404 ? "missing" : "error" } });
        },
      );
    },
    [userId, key, latest],
  );

  useEffect(() => {
    load();
    return onLive("friends", () => load(true));
  }, [load]);

  useEffect(() => {
    if (!authReady) return;
    try {
      if (viewerId === null) window.localStorage.removeItem(OWN_PROFILE_KEY);
      else window.localStorage.setItem(OWN_PROFILE_KEY, String(viewerId));
    } catch {
      /* storage blocked: the loading page guesses */
    }
  }, [authReady, viewerId]);

  const loaded: Loaded | null = userId === null ? { state: "missing" } : kept?.key === key ? kept.loaded : null;
  const setLoaded = (next: Loaded) => setKept({ key, loaded: next });
  const retry = () => {
    setKept(null);
    load();
  };

  if (loaded === null) {
    return (
      <div className="mx-auto max-w-3xl py-2">
        {/* Someone else's profile nearly always has a button row (Last pixel, the friend buttons). */}
        <ProfileSkeleton actions={(authReady ? viewerId : rememberedOwnId()) !== userId} />
      </div>
    );
  }
  if (loaded.state === "missing") {
    return (
      <EmptyState
        className="min-h-[50dvh]"
        title={t("profile.missing.title")}
        description={t("profile.missing.body")}
        action={
          <Button asChild variant="outline" className="max-sm:h-11">
            <Link to="/">{t("common.backToMap")}</Link>
          </Button>
        }
      />
    );
  }
  if (loaded.state === "error") {
    return <ErrorState className="min-h-[50dvh]" description={t("profile.error")} onRetry={retry} />;
  }

  const profile = loaded.profile;
  if (profile.suspended) {
    return (
      <StatusScreen
        className="min-h-[50dvh] justify-center"
        tone="warning"
        icon={<Ban className="size-7" aria-hidden />}
        title={profile.name}
        body={t("profile.suspended")}
      />
    );
  }

  const own = profile.own === true;
  const link = profileUrl(profile.id);
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-5 py-2">
      <header className="flex flex-wrap items-start gap-4">
        <Avatar className="size-16">
          {profile.picture ? <AvatarImage src={profile.picture} alt="" /> : null}
          <AvatarFallback className="bg-primary text-lg text-primary-foreground">{initials(profile.name)}</AvatarFallback>
        </Avatar>
        <div className="min-w-0 flex-1 space-y-1">
          <h1 className="flex flex-wrap items-center gap-2 text-2xl font-semibold">
            <span className="min-w-0 [overflow-wrap:anywhere]">
              <bdi>{profile.name}</bdi>
            </span>
            {profile.equippedFlag ? <Flag id={profile.equippedFlag} /> : null}
            <PlayerBadges milestone={profile.milestone} topPainter={profile.topPainter} />
          </h1>
          <p className="flex flex-wrap items-center gap-x-2 text-sm text-text-muted">
            <span className="tabular-nums">#{profile.id}</span>
            {profile.alliance ? (
              <Link
                to={alliancePath(profile.alliance.id)}
                className="min-w-0 break-words rounded-sm max-sm:-my-3 max-sm:py-3 underline decoration-dotted underline-offset-4 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                {t("profile.alliance", { name: profile.alliance.name })}
                <AllianceCrest id={profile.alliance.id} className="ml-1" />
              </Link>
            ) : null}
            {profile.kudos && profile.kudos.count > 0 ? (
              <span className="flex items-center gap-1 tabular-nums">
                <HandHeart className="size-3.5" aria-hidden />
                {t("kudos.count", { count: profile.kudos.count })}
              </span>
            ) : null}
          </p>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {/* The friend buttons come last: they change with the friend state, and "Last pixel" must not move when they do. */}
            {profile.lastPixel ? (
              <Button asChild variant="outline" size="sm" className="touch-manipulation select-none max-sm:h-11">
                <Link to={mapPath(profile.lastPixel.latitude, profile.lastPixel.longitude)}>
                  <MapPin className="size-4" aria-hidden />
                  <span className="ml-1.5">{t("profile.lastPixel")}</span>
                </Link>
              </Button>
            ) : null}
            {!own && viewerId !== null ? (
              <div className="flex flex-wrap items-center gap-2">
                <KudosButton
                  profile={profile}
                  onGiven={(count) => {
                    setLoaded({ state: "ready", profile: { ...profile, kudos: { count, canGive: false, blocked: "recently", left: 0 } } });
                    load(true);
                  }}
                />
                <FriendActions
                  profile={profile}
                  onChanged={(friend) => {
                    setLoaded({ state: "ready", profile: { ...profile, friend } });
                    load(true);
                  }}
                />
              </div>
            ) : null}
          </div>
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-2">
        <CopyValue
          value={link}
          label={t("profile.copyLink")}
          copiedMessage={t("profile.linkCopied")}
          className="max-w-full text-sm max-sm:min-h-11"
        />
        <Button
          variant="outline"
          size="sm"
          className="max-sm:h-11"
          onClick={() => {
            void saveWrappedSummary(playerCardSummary(profile, t, link), `player-${profile.id}.png`).then((ok) => {
              if (!ok) toast.error(t("common.error.title"));
            });
          }}
        >
          <Download className="size-4" aria-hidden />
          <span className="ml-1.5">{t("profile.card.save")}</span>
        </Button>
      </div>

      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Tile label={t("profile.stat.level")} value={profile.level.toLocaleString()} />
        <Tile label={t("profile.stat.pixels")} value={profile.pixelsPainted.toLocaleString()} />
        <Tile label={t("profile.stat.rank")} value={profile.rank ? `#${profile.rank.toLocaleString()}` : "-"} />
        <Tile label={t("profile.stat.streak")} value={t("profile.days", { count: profile.streak.current })} />
        <Tile label={t("profile.stat.bestStreak")} value={t("profile.days", { count: profile.streak.best })} />
        <Tile label={t("profile.stat.since")} value={memberSince(profile.memberSince)} />
      </dl>

      <Card>
        <CardContent className="space-y-3">
          <h2 className="text-lg font-semibold">{t("showcase.title")}</h2>
          <ShowcaseGrid userId={profile.id} entries={profile.showcase} own={own} onChanged={() => load(true)} />
        </CardContent>
      </Card>

      <Card>
        <CardContent className="space-y-3">
          <h2 className="text-lg font-semibold">{t("ach.title")}</h2>
          <AchievementsGrid achievements={profile.achievements} own={own} />
        </CardContent>
      </Card>
    </div>
  );
}
