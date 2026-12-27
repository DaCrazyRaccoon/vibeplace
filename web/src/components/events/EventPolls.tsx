/**
 * The vote on the next mosaic template: a chip beside the event chips while
 * a poll is open (or closed in the last days), and the dialog it opens with
 * the option pictures, a vote button under each, and the counts once the
 * player voted or the poll closed. One vote a player; it can be moved until
 * the poll closes.
 */
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { Check, Vote } from "lucide-react";
import { api, ApiError } from "@/api";
import type { EventPoll, EventPollList, EventPollOption } from "@/api/types";
import { showedLinkRefusal } from "@/components/account/social-link";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { StatusBadge } from "@/components/ui/status-badge";
import { eventTime as localTime, timeLeftText } from "./event-text";
import { useLatestRequest } from "@/lib/use-latest-request";
import { useAuthStore } from "@/stores/auth";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";

const REFRESH_MS = 60_000;

export function PollOptionPicture({ option, className }: { option: EventPollOption; className?: string }) {
  return (
    <span className={cn("flex aspect-square w-full items-center justify-center overflow-hidden rounded-lg border border-border bg-surface-sunken p-2", className)}>
      <img
        src={option.imageUrl}
        alt={option.title}
        width={option.width}
        height={option.height}
        loading="lazy"
        draggable={false}
        // Fills the box: a 16 px option at its own size is a speck.
        className="size-full object-contain [image-rendering:pixelated]"
      />
    </span>
  );
}

/** The share of one option as a bar with its numbers. */
export function PollResult({ option }: { option: EventPollOption }) {
  const t = useT();
  if (option.votes === null || option.percent === null) return null;
  return (
    <div className="flex flex-col gap-1">
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden>
        <div className="h-full rounded-full bg-primary" style={{ width: `${Math.min(100, option.percent)}%` }} />
      </div>
      <p className="text-xs text-text-muted tabular-nums">
        {t("poll.votes", { count: option.votes, votes: option.votes.toLocaleString(), percent: option.percent })}
      </p>
    </div>
  );
}

function PollCard({
  poll,
  list,
  now,
  signedIn,
  busy,
  onVote,
}: {
  poll: EventPoll;
  list: EventPollList;
  /** When the list was read, ms. */
  now: number;
  signedIn: boolean;
  busy: number | null;
  onVote: (poll: EventPoll, option: EventPollOption) => void;
}) {
  const t = useT();
  const blocked = list.voteBlock;
  const canVote = poll.open && signedIn && blocked === null;
  return (
    <section aria-label={poll.title} className="flex flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        <h3 className="font-semibold break-words">{poll.title}</h3>
        <p className="text-sm text-text-muted">
          {poll.open
            ? t("poll.closes", { time: localTime(poll.closesAt), left: timeLeftText(t, poll.closesAt, now) })
            : t("poll.closed", { time: localTime(poll.closedAt ?? poll.closesAt) })}
        </p>
      </div>
      {poll.open && !signedIn ? (
        <p className="text-sm">
          <Link to="/login" className="touch-manipulation text-primary underline-offset-2 [@media(hover:hover)_and_(pointer:fine)]:hover:underline max-sm:inline-flex max-sm:min-h-11 max-sm:min-w-11 max-sm:items-center">
            {t("common.signIn")}
          </Link>{" "}
          {t("poll.signIn")}
        </p>
      ) : null}
      {poll.open && signedIn && blocked ? (
        <p role="note" className="rounded-lg bg-warning-bg px-3 py-2 text-sm text-warning">
          {t(`poll.block.${blocked}`, { hours: list.rules.minAccountAgeHours, pixels: list.rules.minPixels })}
        </p>
      ) : null}
      {!poll.open && poll.totalVotes === 0 ? <p className="text-sm text-text-muted">{t("poll.noVotes")}</p> : null}
      {/* Every option is four rows of the list's own grid (picture, title, counts, action), so the bars and buttons of a row line up under titles of any length. */}
      <ul className="grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-3">
        {poll.options.map((option) => {
          const mine = poll.myVote === option.id;
          const won = !poll.open && poll.winnerOptionId === option.id;
          return (
            <li key={option.id} className="row-span-4 grid min-w-0 grid-rows-subgrid gap-y-1.5">
              <PollOptionPicture option={option} className={cn((mine || won) && "border-primary ring-2 ring-primary/40")} />
              <div className="flex min-w-0 flex-col items-start gap-1.5">
                <p className="max-w-full text-sm font-medium [overflow-wrap:anywhere]">{option.title}</p>
                {won ? <StatusBadge kind="success">{t("poll.winner")}</StatusBadge> : null}
              </div>
              {/* The room of the counts is kept while a vote can still reveal them, so the buttons stay put when it does. */}
              <div className={cn(canVote && option.votes === null && "h-[1.625rem]")}>
                <PollResult option={option} />
              </div>
              <div>
                {poll.open ? (
                  mine ? (
                    <p className="flex min-h-8 items-center gap-1.5 text-sm font-medium text-primary max-sm:min-h-11">
                      <Check className="size-4 shrink-0" aria-hidden />
                      {t("poll.yourVote")}
                    </p>
                  ) : canVote ? (
                    <Button
                      variant="outline"
                      size="sm"
                      className="w-full touch-manipulation select-none max-sm:h-11"
                      disabled={busy !== null}
                      aria-label={t("poll.voteFor", { title: option.title })}
                      onClick={() => onVote(poll, option)}
                    >
                      {t("poll.vote")}
                    </Button>
                  ) : null
                ) : mine ? (
                  <p className="text-xs text-text-muted">{t("poll.yourVote")}</p>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      {/* Shown before the vote too: a line that came with the counts would push the next poll down. */}
      {canVote ? <p className="text-xs text-text-muted">{t("poll.change")}</p> : null}
    </section>
  );
}

export function EventPolls({
  chipClassName,
  ready = true,
}: {
  chipClassName: string;
  /** False while the chips before this one are still loading: it joins the row after them, so none moves. */
  ready?: boolean;
}) {
  const t = useT();
  const latest = useLatestRequest();
  const signedIn = useAuthStore((state) => !!state.user);
  const [list, setList] = useState<EventPollList | null>(null);
  const [readAt, setReadAt] = useState(0);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<number | null>(null);

  const refresh = useCallback(() => {
    // A failed refresh keeps what is shown; the next one tries again.
    latest.run(
      api.getEventPolls(),
      (result) => {
        setList(result);
        setReadAt(Date.now());
      },
      () => {},
    );
  }, [latest]);

  useEffect(() => {
    refresh();
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "hidden") refresh();
    }, REFRESH_MS);
    return () => {
      window.clearInterval(timer);
      latest.cancel();
    };
  }, [refresh, latest, signedIn]);

  useEffect(() => {
    if (open) refresh();
  }, [open, refresh]);

  const vote = (poll: EventPoll, option: EventPollOption) => {
    setBusy(option.id);
    api
      .voteEventPoll(poll.id, option.id)
      .then(() => {
        toast.success(t("poll.voted", { title: option.title }));
        refresh();
      })
      .catch((error: unknown) => {
        if (!showedLinkRefusal(error)) toast.error(error instanceof ApiError && error.status < 500 && error.message ? error.message : t("poll.voteError"));
        refresh();
      })
      .finally(() => setBusy(null));
  };

  // Open polls first: the dialog is where a player votes, results of closed ones come after.
  const polls = [...(list?.polls ?? [])].sort((a, b) => Number(b.open) - Number(a.open));
  if (!list || polls.length === 0 || !ready) return null;
  const anyOpen = polls.some((poll) => poll.open);
  const label = t(anyOpen ? "poll.chip" : "poll.chip.results");
  return (
    <>
      <button type="button" className={cn(chipClassName, "touch-manipulation select-none")} onClick={() => setOpen(true)}>
        <Vote className="size-4 shrink-0 text-primary" aria-hidden />
        <span className="min-w-0 truncate font-medium">{label}</span>
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        {/* Hung from the top: the counts that appear after a vote make the box taller, and a centred box would move the buttons. */}
        <DialogContent className="top-[7dvh] max-h-[85dvh] max-w-xl translate-y-0 overflow-y-auto overscroll-contain data-[state=closed]:!slide-out-to-top-0 data-[state=open]:!slide-in-from-top-0">
          <DialogHeader>
            <DialogTitle>{label}</DialogTitle>
            <DialogDescription>{t("poll.intro")}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-6">
            {polls.map((poll) => (
              <PollCard key={poll.id} poll={poll} list={list} now={readAt} signedIn={signedIn} busy={busy} onVote={vote} />
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
