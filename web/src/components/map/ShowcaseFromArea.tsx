/**
 * Measure tool: "Add to profile" puts the measured area in one of the three
 * showcase slots of the player's profile. Shown to signed-in players when
 * every side has 16 to 512 pixels.
 */
import { useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { ImagePlus } from "lucide-react";
import { api, ApiError, type ShowcaseEntry } from "@/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { fitsShowcase, type MeasuredRect } from "@/lib/showcase";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth";

const SLOTS = [0, 1, 2] as const;
const TITLE_MAX = 40;

function ShowcaseForm({ rect, userId, onDone }: { rect: MeasuredRect; userId: number; onDone: () => void }) {
  const t = useT();
  const [taken, setTaken] = useState<ShowcaseEntry[] | null>(null);
  const [slot, setSlot] = useState<number | null>(null);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);

  // Which slots are taken; a failed read still lets the player pick one.
  useEffect(() => {
    let stale = false;
    api
      .getUserProfile(userId)
      .then((profile) => {
        if (stale) return;
        const entries = profile.suspended ? [] : profile.showcase;
        setTaken(entries);
        setSlot((current) => current ?? SLOTS.find((s) => !entries.some((e) => e.slot === s)) ?? 0);
      })
      .catch(() => {
        if (stale) return;
        setTaken([]);
        setSlot((current) => current ?? 0);
      });
    return () => {
      stale = true;
    };
  }, [userId]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const text = title.trim();
    if (text === "" || slot === null) return;
    setBusy(true);
    api
      .setShowcase(slot, { title: text, x: rect.x0, y: rect.y0, w: rect.width, h: rect.height })
      .then(() => {
        toast.success(t("showcase.added"));
        onDone();
      })
      .catch((e: unknown) => toast.error(e instanceof ApiError ? e.message : t("common.error.title")))
      .finally(() => setBusy(false));
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <DialogHeader>
        <DialogTitle>{t("showcase.add.title")}</DialogTitle>
        <DialogDescription>{t("showcase.add.body", { width: rect.width, height: rect.height })}</DialogDescription>
      </DialogHeader>
      <div className="space-y-1">
        <Label htmlFor="showcase-title">{t("common.titleField")}</Label>
        <Input
          id="showcase-title"
          value={title}
          maxLength={TITLE_MAX}
          autoComplete="off"
          onChange={(e) => setTitle(e.target.value)}
          className="max-sm:h-11 max-sm:text-base"
        />
      </div>
      <fieldset className="space-y-1.5">
        <legend className="text-sm font-medium">{t("showcase.slot")}</legend>
        {taken === null ? (
          <Skeleton className="h-36 w-full" />
        ) : (
          SLOTS.map((s) => {
            const entry = taken.find((e) => e.slot === s);
            return (
              <label
                key={s}
                className={cn(
                  "flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg border border-border px-3 py-2 text-sm has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50",
                  slot === s && "border-primary bg-info-bg",
                )}
              >
                <input type="radio" name="showcase-slot" className="size-4 accent-primary" checked={slot === s} onChange={() => setSlot(s)} />
                <span className="min-w-0 flex-1 break-words">
                  {entry ? t("showcase.slot.taken", { slot: s + 1, title: entry.title }) : t("showcase.slot.free", { slot: s + 1 })}
                </span>
              </label>
            );
          })
        )}
      </fieldset>
      <DialogFooter>
        <Button type="submit" className="touch-manipulation select-none max-sm:h-11" disabled={busy || title.trim() === "" || slot === null}>
          {slot !== null && taken?.some((e) => e.slot === slot) ? t("showcase.replace") : t("showcase.add")}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function ShowcaseFromArea({ rect }: { rect: MeasuredRect }) {
  const t = useT();
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const [open, setOpen] = useState(false);
  if (userId === null || !fitsShowcase(rect)) return null;
  return (
    <>
      <Button variant="outline" size="sm" className="touch-manipulation select-none max-sm:h-11" onClick={() => setOpen(true)}>
        <ImagePlus className="size-4" aria-hidden />
        <span className="ml-1.5">{t("showcase.add")}</span>
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85dvh] max-w-md overflow-y-auto">
          <ShowcaseForm rect={rect} userId={userId} onDone={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </>
  );
}
