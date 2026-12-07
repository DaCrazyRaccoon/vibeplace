/**
 * Restore from template (staff): repaint the canvas from this template in
 * one action, for art that was griefed. Server: POST
 * /moderator/template-restore/preview and /moderator/template-restore.
 *
 * The server reads its own copy of the template, so the button waits until
 * the template is on the account and saved, at the size of its image (the
 * server does not resize). The count is shown before anything is painted.
 */
import { useRef, useState } from "react";
import { Loader2, PaintBucket } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/api";
import type { TemplateRestorePreview } from "@/api/types";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { useT, type TranslationKey } from "@/i18n";
import { cn } from "@/lib/utils";
import { useMap } from "@/map";
import { measureTemplate } from "./analysis";
import type { Template } from "./model";
import { deviceOnlyReason, useTemplates } from "./store";

/** The counts of a 409 answer; null when the body has none. */
function countsOf(error: unknown): TemplateRestorePreview | null {
  if (!(error instanceof ApiError) || error.status !== 409 || !error.body) return null;
  const body = error.body as unknown as Partial<TemplateRestorePreview>;
  return typeof body.toRestore === "number" && typeof body.wrong === "number" && typeof body.missing === "number" && typeof body.cap === "number"
    ? { total: body.total ?? 0, wrong: body.wrong, missing: body.missing, toRestore: body.toRestore, kept: body.kept ?? 0, cap: body.cap, overCap: body.overCap === true }
    : null;
}

export function TemplateRestore({ template }: { template: Template }) {
  const t = useT();
  const { refreshPixelTiles } = useMap();
  const placing = useTemplates((s) => s.placing?.id === template.id);
  const [busy, setBusy] = useState<"count" | "run" | null>(null);
  const [preview, setPreview] = useState<TemplateRestorePreview | null>(null);
  const [changed, setChanged] = useState(false);
  // State lags a double click by a render; this does not.
  const running = useRef(false);

  const reason: TranslationKey | null =
    deviceOnlyReason(template) != null || template.remoteId == null ? "tpl.restore.reason.account"
    : template.dirty ? "tpl.restore.reason.saving"
    : template.w !== template.naturalW || template.h !== template.naturalH ? "tpl.restore.reason.resized"
    : placing ? "tpl.restore.reason.placing"
    : null;

  const fail = (error: unknown) => toast.error(error instanceof ApiError && error.message ? error.message : t("tpl.restore.failed"));

  const count = () => {
    if (running.current || template.remoteId == null) return;
    running.current = true;
    setBusy("count");
    api
      .previewTemplateRestore(template.remoteId)
      .then((counts) => {
        if (counts.toRestore === 0) toast.info(t("tpl.restore.nothing"));
        else {
          setChanged(false);
          setPreview(counts);
        }
      })
      .catch(fail)
      .finally(() => {
        running.current = false;
        setBusy(null);
      });
  };

  const run = () => {
    if (running.current || !preview || template.remoteId == null) return;
    running.current = true;
    setBusy("run");
    api
      .restoreFromTemplate(template.remoteId, preview.toRestore)
      .then(({ restored }) => {
        setPreview(null);
        if (restored === 0) {
          toast.info(t("tpl.restore.nothing"));
          return;
        }
        toast.success(t("tpl.restore.success", { count: restored, n: restored.toLocaleString() }));
        refreshPixelTiles();
        void measureTemplate(template.id).catch(() => {});
      })
      .catch((error: unknown) => {
        const counts = countsOf(error);
        if (counts && counts.toRestore > 0) {
          // The canvas moved since the count: the dialog stays, with the new numbers.
          setChanged(true);
          setPreview(counts);
        } else if (counts) {
          setPreview(null);
          toast.info(t("tpl.restore.nothing"));
        } else {
          setPreview(null);
          fail(error);
        }
      })
      .finally(() => {
        running.current = false;
        setBusy(null);
      });
  };

  const n = preview?.toRestore ?? 0;

  return (
    <div className="space-y-1">
      <Button variant="outline" size="sm" className="w-full max-sm:h-11" disabled={reason != null || busy != null} aria-busy={busy != null} onClick={count}>
        {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <PaintBucket className="size-4" aria-hidden />}
        {t(busy === "count" ? "tpl.restore.counting" : busy === "run" ? "tpl.restore.running" : "tpl.restore")}
      </Button>
      {reason ? <p className="text-xs text-text-muted">{t(reason)}</p> : null}

      <AlertDialog open={preview != null} onOpenChange={(open) => !open && busy == null && setPreview(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("tpl.restore.title")}</AlertDialogTitle>
            {preview ? (
              <AlertDialogDescription className="space-y-2 tabular-nums" asChild>
                <div>
                  {changed ? <p className="font-medium text-text">{t("tpl.restore.changed")}</p> : null}
                  {preview.overCap ? (
                    <p>{t("tpl.restore.overCap", { n: n.toLocaleString(), cap: preview.cap.toLocaleString() })}</p>
                  ) : (
                    <>
                      <p>{t("tpl.restore.body", { count: n, n: n.toLocaleString(), wrong: preview.wrong.toLocaleString(), missing: preview.missing.toLocaleString() })}</p>
                      {preview.kept > 0 ? <p>{t("tpl.restore.kept", { count: preview.kept, n: preview.kept.toLocaleString() })}</p> : null}
                      <p>{t(preview.wrong > 0 ? "tpl.restore.log.undo" : "tpl.restore.log")}</p>
                    </>
                  )}
                </div>
              </AlertDialogDescription>
            ) : null}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="max-sm:h-11" disabled={busy != null}>
              {t(preview?.overCap ? "common.close" : "common.cancel")}
            </AlertDialogCancel>
            {preview && !preview.overCap ? (
              <AlertDialogAction
                disabled={busy != null}
                className={cn(buttonVariants({ variant: "destructive" }), "tabular-nums max-sm:h-11")}
                onClick={(event) => {
                  event.preventDefault();
                  run();
                }}
              >
                {t("tpl.restore.confirm", { n: n.toLocaleString() })}
              </AlertDialogAction>
            ) : null}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
