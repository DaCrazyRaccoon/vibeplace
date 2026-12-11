/**
 * Admin, Events page: the votes on the next mosaic template. Create a poll
 * (2 to 6 options, each a title and a PNG), watch the counts, close it early
 * or delete it. A closed poll offers its winning picture as a download: the
 * admin makes the next event from it by hand, nothing starts on its own.
 * The form sits closed behind "New poll"; closing it keeps what was typed.
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { Download, Plus, Trash2, Vote, X } from "lucide-react";
import { api, ApiError } from "@/api";
import {
  EVENT_POLL_IMAGE_MAX_BYTES,
  EVENT_POLL_MAX_OPTIONS,
  EVENT_POLL_MIN_OPTIONS,
  type EventPoll,
} from "@/api/types";
import { downloadUrl } from "@/api/events-extra-urls";
import { PollOptionPicture, PollResult } from "@/components/events/EventPolls";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { useLatestRequest } from "@/lib/use-latest-request";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";

interface DraftOption {
  key: number;
  title: string;
  file: File | null;
}

let nextKey = 1;
const emptyOption = (): DraftOption => ({ key: nextKey++, title: "", file: null });

const localTime = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const errorText = (error: unknown, fallback: string) => (error instanceof ApiError && error.message ? error.message : fallback);

function CreatePoll({ onCreated, onTouched }: { onCreated: () => void; onTouched: (touched: boolean) => void }) {
  const t = useT();
  const formId = useId();
  const [title, setTitle] = useState("");
  const [closesAt, setClosesAt] = useState("");
  const [options, setOptions] = useState<DraftOption[]>(() => [emptyOption(), emptyOption()]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const touched = title !== "" || closesAt !== "" || options.length !== EVENT_POLL_MIN_OPTIONS || options.some((o) => o.title !== "" || o.file !== null);
  useEffect(() => {
    onTouched(touched);
  }, [touched, onTouched]);

  const patch = (key: number, change: Partial<DraftOption>) =>
    setOptions((current) => current.map((option) => (option.key === key ? { ...option, ...change } : option)));

  const submit = async () => {
    const closes = new Date(closesAt);
    if (!title.trim()) return setProblem(t("admin.polls.error.title"));
    if (Number.isNaN(closes.getTime()) || closes.getTime() <= Date.now()) return setProblem(t("admin.polls.error.closes"));
    for (const [index, option] of options.entries()) {
      if (!option.title.trim()) return setProblem(t("admin.polls.error.optionTitle", { n: index + 1 }));
      if (!option.file) return setProblem(t("admin.polls.error.optionImage", { n: index + 1 }));
      if (option.file.type !== "image/png") return setProblem(t("admin.polls.error.png", { n: index + 1 }));
      if (option.file.size > EVENT_POLL_IMAGE_MAX_BYTES) {
        return setProblem(t("admin.polls.error.size", { n: index + 1, kib: EVENT_POLL_IMAGE_MAX_BYTES / 1024 }));
      }
    }
    setProblem(null);
    setBusy(true);
    try {
      const sent: Array<{ title: string; imageId: number }> = [];
      for (const option of options) {
        const { imageId } = await api.uploadEventPollImage(option.file!);
        sent.push({ title: option.title.trim(), imageId });
      }
      await api.createEventPoll({ title: title.trim(), closesAt: closes.toISOString(), options: sent });
      toast.success(t("admin.polls.created"));
      setTitle("");
      setClosesAt("");
      setOptions([emptyOption(), emptyOption()]);
      onCreated();
    } catch (error) {
      setProblem(errorText(error, t("common.error.title")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${formId}-title`}>{t("admin.polls.field.title")}</Label>
          <Input id={`${formId}-title`} className="max-sm:h-11" maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${formId}-closes`}>{t("admin.polls.field.closes")}</Label>
          <Input id={`${formId}-closes`} type="datetime-local" className="max-sm:h-11" value={closesAt} onChange={(e) => setClosesAt(e.target.value)} />
        </div>
      </div>
      <ol className="flex flex-col gap-3">
        {options.map((option, index) => (
          <li key={option.key} className="grid grid-cols-[1fr_auto] items-end gap-2 rounded-lg border border-border p-3 sm:grid-cols-[1fr_1fr_auto]">
            <div className="flex min-w-0 flex-col gap-1.5">
              <Label htmlFor={`${formId}-o${option.key}-title`}>{t("admin.polls.field.option", { n: index + 1 })}</Label>
              <Input id={`${formId}-o${option.key}-title`} className="max-sm:h-11" maxLength={80} value={option.title} onChange={(e) => patch(option.key, { title: e.target.value })} />
            </div>
            <div className="flex min-w-0 flex-col gap-1.5 max-sm:col-span-2 max-sm:row-start-2">
              <Label htmlFor={`${formId}-o${option.key}-file`}>{t("admin.polls.field.image", { n: index + 1 })}</Label>
              <Input
                id={`${formId}-o${option.key}-file`}
                type="file"
                accept="image/png"
                className="max-sm:h-11"
                onChange={(e) => patch(option.key, { file: e.target.files?.[0] ?? null })}
              />
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="touch-manipulation select-none max-sm:col-start-2 max-sm:row-start-1 max-sm:size-11"
              disabled={options.length <= EVENT_POLL_MIN_OPTIONS}
              aria-label={t("admin.polls.removeOption", { n: index + 1 })}
              onClick={() => setOptions((current) => current.filter((entry) => entry.key !== option.key))}
            >
              <X className="size-4" aria-hidden />
            </Button>
          </li>
        ))}
      </ol>
      <p className="text-xs text-text-muted">{t("admin.polls.imageHint", { kib: EVENT_POLL_IMAGE_MAX_BYTES / 1024 })}</p>
      {problem ? (
        <p role="alert" className="text-sm text-danger">
          {problem}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          className="touch-manipulation select-none max-sm:h-11"
          disabled={options.length >= EVENT_POLL_MAX_OPTIONS}
          onClick={() => setOptions((current) => [...current, emptyOption()])}
        >
          <Plus className="size-4" aria-hidden />
          {t("admin.polls.addOption")}
        </Button>
        <Button type="submit" className="touch-manipulation select-none max-sm:h-11" disabled={busy}>
          {t("admin.polls.create")}
        </Button>
      </div>
    </form>
  );
}

function PollRow({ poll, busy, onClose, onDelete }: { poll: EventPoll; busy: boolean; onClose: () => void; onDelete: () => void }) {
  const t = useT();
  const winner = poll.options.find((option) => option.id === poll.winnerOptionId) ?? null;
  return (
    <li className="flex flex-col gap-3 rounded-lg border border-border p-3">
      {/* The times and the count get a line of their own: beside a 120-letter question they would land anywhere. */}
      <div className="flex flex-col gap-1">
        <div className="flex items-start gap-2">
          <StatusBadge kind={poll.open ? "success" : "info"} className="mt-0.5 shrink-0">
            {t(poll.open ? "admin.polls.status.open" : "admin.polls.status.closed")}
          </StatusBadge>
          <span className="min-w-0 font-medium [overflow-wrap:anywhere]">
            {poll.title} <span className="text-xs font-normal text-text-muted">#{poll.id}</span>
          </span>
        </div>
        <span className="text-xs text-text-muted tabular-nums">
          {t(poll.open ? "admin.polls.closes" : "admin.polls.closedAt", { time: localTime(poll.open ? poll.closesAt : (poll.closedAt ?? poll.closesAt)) })}
          {" · "}
          {t("admin.polls.total", { count: poll.totalVotes ?? 0, votes: (poll.totalVotes ?? 0).toLocaleString() })}
        </span>
      </div>
      <ul className="grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-3 lg:grid-cols-6">
        {poll.options.map((option) => (
          <li key={option.id} className="row-span-3 grid min-w-0 grid-rows-subgrid gap-y-1.5">
            <PollOptionPicture option={option} />
            <p className="text-sm font-medium [overflow-wrap:anywhere]">{option.title}</p>
            <PollResult option={option} />
          </li>
        ))}
      </ul>
      {!poll.open ? (
        winner ? (
          <div className="flex flex-col gap-2 rounded-lg bg-info-bg px-3 py-2 text-sm">
            <p className="[overflow-wrap:anywhere]">{t("admin.polls.winner", { title: winner.title })}</p>
            <Button asChild variant="outline" size="sm" className="touch-manipulation select-none self-start max-sm:h-11">
              <a href={downloadUrl(winner.imageUrl)} download={`${winner.title}.png`}>
                <Download className="size-4" aria-hidden />
                {t("admin.polls.winner.download")}
              </a>
            </Button>
          </div>
        ) : (
          <p className="text-sm text-text-muted">{t("poll.noVotes")}</p>
        )
      ) : null}
      <div className="flex flex-wrap gap-2">
        {poll.open ? (
          <Button variant="outline" size="sm" className="touch-manipulation select-none max-sm:h-11" disabled={busy} onClick={onClose}>
            {t("admin.polls.close")}
          </Button>
        ) : null}
        <Button variant="destructive" size="sm" className="touch-manipulation select-none max-sm:h-11" disabled={busy} onClick={onDelete}>
          <Trash2 className="mr-1.5 size-4" aria-hidden />
          {t("common.delete")}
        </Button>
      </div>
    </li>
  );
}

export function PollsSection() {
  const t = useT();
  const latest = useLatestRequest();
  const [polls, setPolls] = useState<EventPoll[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{ poll: EventPoll; action: "close" | "delete" } | null>(null);
  /** The new-poll form is open. It stays mounted once opened, so closing it loses nothing. */
  const [formOpen, setFormOpen] = useState(false);
  const [formMounted, setFormMounted] = useState(false);
  const [touched, setTouched] = useState(false);
  const formPanel = useRef<HTMLElement>(null);
  const formId = useId();

  useEffect(() => {
    if (!formOpen) return;
    formPanel.current?.focus({ preventScroll: true });
    formPanel.current?.scrollIntoView?.({ block: "nearest" });
  }, [formOpen]);

  const load = useCallback(() => {
    latest.run(
      api.getAdminEventPolls(),
      (result) => {
        setPolls(result.polls);
        setFailed(false);
      },
      () => setFailed(true),
    );
  }, [latest]);

  useEffect(() => {
    load();
    return () => latest.cancel();
  }, [load, latest]);

  const retry = () => {
    setFailed(false);
    load();
  };

  const run = () => {
    if (!confirm) return;
    const { poll, action } = confirm;
    setBusy(true);
    (action === "close" ? api.closeEventPoll(poll.id) : api.deleteEventPoll(poll.id))
      .then(() => {
        toast.success(t(action === "close" ? "admin.polls.closed" : "admin.polls.deleted"));
        setConfirm(null);
        load();
      })
      .catch((error: unknown) => toast.error(errorText(error, t("common.error.title"))))
      .finally(() => setBusy(false));
  };

  return (
    <Card>
      <CardHeader className="items-center">
        <CardTitle className="flex items-center gap-2 text-base">
          <Vote className="size-4 text-primary" aria-hidden />
          {t("admin.polls.title")}
        </CardTitle>
        <CardAction className="row-span-1 flex items-center gap-3 self-center">
          {touched && !formOpen ? <span className="text-xs text-text-muted">{t("admin.events.draftKept")}</span> : null}
          <Button
            size="sm"
            variant={formOpen ? "outline" : "default"}
            className="touch-manipulation select-none max-sm:h-11"
            aria-expanded={formOpen}
            aria-controls={formId}
            onClick={() => {
              setFormMounted(true);
              setFormOpen((open) => !open);
            }}
          >
            <Plus className={cn("size-4 transition-transform duration-150 ease-out", formOpen && "rotate-45")} aria-hidden />
            {t("admin.polls.new")}
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        <section
          id={formId}
          ref={formPanel}
          tabIndex={-1}
          aria-labelledby={`${formId}-heading`}
          hidden={!formOpen}
          className={cn(
            "scroll-mt-20 flex-col gap-4 rounded-lg border border-border p-3 focus-visible:outline-none sm:p-4",
            formOpen ? "flex" : "hidden",
          )}
        >
          <h3 id={`${formId}-heading`} className="text-sm font-semibold">
            {t("admin.polls.new")}
          </h3>
          {formMounted ? (
            <CreatePoll
              onCreated={() => {
                setFormOpen(false);
                load();
              }}
              onTouched={setTouched}
            />
          ) : null}
        </section>
        {failed ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-sm text-text-muted">
            <span>{t("admin.polls.loadError")}</span>
            <Button variant="outline" size="sm" className="touch-manipulation select-none max-sm:h-11" onClick={retry}>
              {t("common.retry")}
            </Button>
          </div>
        ) : polls === null ? (
          <Skeleton aria-label={t("common.loading")} className="h-40 w-full rounded-lg" />
        ) : polls.length === 0 ? (
          <p className="text-sm text-text-muted">{t("admin.polls.empty")}</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {polls.map((poll) => (
              <PollRow
                key={poll.id}
                poll={poll}
                busy={busy}
                onClose={() => setConfirm({ poll, action: "close" })}
                onDelete={() => setConfirm({ poll, action: "delete" })}
              />
            ))}
          </ul>
        )}
      </CardContent>
      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(open) => !open && setConfirm(null)}
        destructive={confirm?.action === "delete"}
        busy={busy}
        title={t(confirm?.action === "delete" ? "admin.polls.delete.confirm.title" : "admin.polls.close.confirm.title", { title: confirm?.poll.title ?? "" })}
        description={t(confirm?.action === "delete" ? "admin.polls.delete.confirm.body" : "admin.polls.close.confirm.body")}
        confirmLabel={t(confirm?.action === "delete" ? "common.delete" : "admin.polls.close")}
        onConfirm={run}
      />
    </Card>
  );
}
