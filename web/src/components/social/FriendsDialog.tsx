/**
 * Friends: the list (online first), the requests to answer, the requests
 * sent, and "Add by ID". Opened from the account menu (stores/social-ui.ts).
 */
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { MapPin, UserPlus, Users, UserX } from "lucide-react";
import { api, ApiError, type FriendCard, type FriendEntry, type FriendsResponse } from "@/api";
import { showedLinkRefusal } from "@/components/account/social-link";
import { PlayerLink } from "@/components/social/PlayerLink";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, ErrorState } from "@/components/ui/state";
import { useT } from "@/i18n";
import { onLive } from "@/lib/live";
import { initials, mapPath } from "@/lib/social-links";
import { useLatestRequest } from "@/lib/use-latest-request";
import { useSocialUi } from "@/stores/social-ui";
import { cn } from "@/lib/utils";

const BUTTON = "touch-manipulation select-none max-sm:h-11";

function Row({
  person,
  online,
  onNavigate,
  children,
}: {
  person: FriendCard;
  /** undefined: no dot (requests). */
  online?: boolean;
  onNavigate: () => void;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-2.5 rounded-lg border border-border bg-surface-sunken px-3 py-2">
      {/* Picture and name ask for their full width: the buttons stay beside a short name and wrap under a long one. */}
      <div className="flex min-w-0 max-w-full flex-[1_1_auto] items-center gap-2.5">
        <span className="relative shrink-0">
          <Avatar className="size-9">
            {person.picture ? <AvatarImage src={person.picture} alt="" /> : null}
            <AvatarFallback className="bg-primary text-xs text-primary-foreground">{initials(person.name)}</AvatarFallback>
          </Avatar>
          {online !== undefined ? (
            <span
              className={cn(
                "absolute -bottom-0.5 -right-0.5 size-3 rounded-full ring-2 ring-surface-sunken",
                online ? "bg-success" : "bg-text-muted/50",
              )}
              title={t(online ? "friends.online" : "friends.offline")}
            >
              <span className="sr-only">{t(online ? "friends.online" : "friends.offline")}</span>
            </span>
          ) : null}
        </span>
        <span className="flex min-w-0 flex-1 items-center text-sm font-medium max-sm:min-h-11">
          <PlayerLink id={person.id} name={person.name} onNavigate={onNavigate} className="max-sm:whitespace-normal max-sm:py-3 max-sm:[overflow-wrap:anywhere]" />
        </span>
      </div>
      <span className="ml-auto flex shrink-0 flex-wrap items-center gap-2">{children}</span>
    </li>
  );
}

function Section({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="flex items-center gap-2 text-sm font-semibold">
        {title}
        <span className="rounded-full bg-surface-sunken px-1.5 text-xs font-medium tabular-nums text-text-muted">{count}</span>
      </h3>
      {children}
    </section>
  );
}

function FriendsBody({ onClose }: { onClose: () => void }) {
  const t = useT();
  const latest = useLatestRequest();
  const [data, setData] = useState<FriendsResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [removing, setRemoving] = useState<FriendEntry | null>(null);
  const [addId, setAddId] = useState("");
  const [adding, setAdding] = useState(false);

  const load = useCallback(() => {
    latest.run(
      api.getFriends(),
      (friends) => {
        setData(friends);
        setFailed(false);
      },
      () => setFailed(true),
    );
  }, [latest]);

  useEffect(() => {
    load();
    return onLive("friends", load);
  }, [load]);

  const act = (userId: number, action: Promise<unknown>, done: string) => {
    setBusyId(userId);
    action
      .then(() => {
        toast.success(done);
        setRemoving(null);
        load();
      })
      .catch((e: unknown) => toast.error(e instanceof ApiError ? e.message : t("common.error.title")))
      .finally(() => setBusyId(null));
  };

  const add = (event: FormEvent) => {
    event.preventDefault();
    const text = addId.trim().replace(/^#/, "");
    if (!/^[1-9]\d{0,9}$/.test(text)) {
      toast.error(t("friends.addById.invalid"));
      return;
    }
    setAdding(true);
    api
      .requestFriend(Number(text))
      .then((result) => {
        toast.success(t(result.state === "friends" ? "friends.accepted" : "friends.requested"));
        setAddId("");
        load();
      })
      .catch((e: unknown) => showedLinkRefusal(e) || toast.error(e instanceof ApiError ? e.message : t("common.error.title")))
      .finally(() => setAdding(false));
  };

  return (
    <div className="space-y-4">
      <form onSubmit={add} className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <Label htmlFor="friends-add-id">{t("friends.addById")}</Label>
          <Input
            id="friends-add-id"
            inputMode="numeric"
            autoComplete="off"
            placeholder={t("friends.addById.placeholder")}
            value={addId}
            onChange={(e) => setAddId(e.target.value)}
            className="max-sm:h-11 max-sm:text-base"
          />
        </div>
        <Button type="submit" className={BUTTON} disabled={adding || addId.trim() === ""}>
          <UserPlus className="size-4" aria-hidden />
          <span className="ml-1.5">{t("friends.send")}</span>
        </Button>
      </form>

      {failed ? (
        <ErrorState
          description={t("friends.error")}
          onRetry={() => {
            setFailed(false);
            setData(null);
            load();
          }}
        />
      ) : data === null ? (
        <div className="space-y-2" role="status" aria-label={t("friends.loading")}>
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-14 w-full" />
          ))}
        </div>
      ) : (
        <>
          {data.incoming.length > 0 ? (
            <Section title={t("friends.requests")} count={data.incoming.length}>
              <ul className="space-y-1.5">
                {data.incoming.map((person) => (
                  <Row key={person.id} person={person} onNavigate={onClose}>
                    <Button size="sm" className={BUTTON} disabled={busyId === person.id} onClick={() => act(person.id, api.acceptFriend(person.id), t("friends.accepted"))}>
                      {t("friends.accept")}
                    </Button>
                    <Button variant="outline" size="sm" className={BUTTON} disabled={busyId === person.id} onClick={() => act(person.id, api.declineFriend(person.id), t("friends.declined"))}>
                      {t("friends.decline")}
                    </Button>
                  </Row>
                ))}
              </ul>
            </Section>
          ) : null}

          <Section title={t("friends.list")} count={data.friends.length}>
            {data.friends.length === 0 ? (
              <EmptyState icon={<Users />} title={t("friends.empty.title")} description={t("friends.empty.body")} />
            ) : (
              <ul className="space-y-1.5">
                {data.friends.map((friend) => (
                  <Row key={friend.id} person={friend} online={friend.online} onNavigate={onClose}>
                    {friend.lastPixel ? (
                      <Button asChild variant="outline" size="sm" className={cn(BUTTON, "max-sm:w-11 max-sm:px-0")}>
                        <Link
                          to={mapPath(friend.lastPixel.latitude, friend.lastPixel.longitude)}
                          onClick={onClose}
                          aria-label={t("friends.showOnMap.label", { name: friend.name })}
                          title={t("friends.showOnMap")}
                        >
                          <MapPin className="size-4" aria-hidden />
                          <span className="ml-1.5 max-sm:sr-only">{t("friends.showOnMap")}</span>
                        </Link>
                      </Button>
                    ) : null}
                    <Button
                      variant="ghost"
                      size="icon"
                      className={cn(BUTTON, "max-sm:w-11")}
                      disabled={busyId === friend.id}
                      onClick={() => setRemoving(friend)}
                      aria-label={t("friends.remove.label", { name: friend.name })}
                      title={t("friends.remove")}
                    >
                      <UserX className="size-4" aria-hidden />
                    </Button>
                  </Row>
                ))}
              </ul>
            )}
          </Section>

          {data.outgoing.length > 0 ? (
            <Section title={t("friends.sent")} count={data.outgoing.length}>
              <ul className="space-y-1.5">
                {data.outgoing.map((person) => (
                  <Row key={person.id} person={person} onNavigate={onClose}>
                    <Button variant="outline" size="sm" className={BUTTON} disabled={busyId === person.id} onClick={() => act(person.id, api.removeFriend(person.id), t("friends.cancelled"))}>
                      {t("friends.cancel")}
                    </Button>
                  </Row>
                ))}
              </ul>
            </Section>
          ) : null}
        </>
      )}

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(next) => !next && setRemoving(null)}
        destructive
        busy={busyId !== null}
        title={removing ? t("friends.remove.title", { name: removing.name }) : ""}
        confirmLabel={t("friends.remove")}
        onConfirm={() => removing && act(removing.id, api.removeFriend(removing.id), t("friends.removed"))}
      />
    </div>
  );
}

export function FriendsDialog() {
  const t = useT();
  const open = useSocialUi((s) => s.friendsOpen);
  const setOpen = useSocialUi((s) => s.setFriendsOpen);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {/* Hung from the top: the list arrives later and must not push "Add by ID" from under the finger. */}
      <DialogContent className="top-[7dvh] max-h-[85dvh] max-w-md translate-y-0 overflow-y-auto data-[state=closed]:!slide-out-to-top-0 data-[state=open]:!slide-in-from-top-0">
        <DialogHeader>
          <DialogTitle>{t("friends.title")}</DialogTitle>
          <DialogDescription>{t("friends.description")}</DialogDescription>
        </DialogHeader>
        {/* Inside the content Radix unmounts on close: every opening loads the list anew. */}
        <FriendsBody onClose={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}
