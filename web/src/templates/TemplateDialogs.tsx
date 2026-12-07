/**
 * The two template dialogs: importing a shared template from its link or
 * code (with a preview before anything is added), and sharing one of the
 * player's templates as a code and a link.
 */
import { useEffect, useRef, useState } from "react";
import { LayoutTemplate, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { CopyValue } from "@/components/ui/copy-value";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useMapUi } from "@/components/map/map-ui-store";
import { globalPixelToLngLat, lngLatToGlobalPixel } from "@/game/coords";
import { useT, type TranslationKey } from "@/i18n";
import { ShareCheckCancelled } from "@/lib/template-share";
import { useMap } from "@/map";
import { targetOf, templateGrid } from "./analysis";
import { fitSize, positionText } from "./model";
import { gridCanvas, loadImage, previewDataUrl } from "./raster";
import { ShareCodeError, createShareCode, isShareCode, readShare, shareCodeFromText, shareIdentityHash, shareLinkFor, zoomToFit, type SharedTemplate } from "./share";
import { useTemplates } from "./store";

interface Preview {
  code: string;
  shared: SharedTemplate;
  w: number;
  h: number;
}

type ImportState = { kind: "idle" } | { kind: "reading" } | { kind: "error"; key: TranslationKey } | { kind: "ready"; preview: Preview };

/** The share was read, but its picture cannot be shown. */
class PreviewImageError extends Error {}

async function loadPreview(code: string): Promise<Preview> {
  const shared = await readShare(code);
  let image: HTMLImageElement;
  try {
    image = await loadImage(shared.image);
  } catch {
    throw new PreviewImageError();
  }
  const size = fitSize(shared.w ?? image.naturalWidth, shared.h ?? image.naturalHeight);
  return { code, shared, ...size };
}

export function TemplateImportDialog() {
  const t = useT();
  const { map, flyTo } = useMap();
  const initial = useTemplates((s) => s.importCode);
  const close = useTemplates((s) => s.closeImport);
  const open = initial != null;
  const [text, setText] = useState("");
  const [state, setState] = useState<ImportState>({ kind: "idle" });
  const request = useRef(0);

  /** Fetch the share behind a code; a newer request wins. */
  const fetchShare = (code: string) => {
    const id = ++request.current;
    loadPreview(code).then(
      (preview) => {
        if (request.current === id) setState({ kind: "ready", preview });
      },
      (error: unknown) => {
        if (request.current !== id) return;
        const reason = error instanceof ShareCodeError ? error.reason : error instanceof PreviewImageError ? "image" : "unreachable";
        setState({ kind: "error", key: `tpl.import.error.${reason}` });
      },
    );
  };

  const read = (value: string) => {
    setText(value);
    const code = shareCodeFromText(value);
    request.current++;
    if (!value.trim()) return setState({ kind: "idle" });
    if (!isShareCode(code)) {
      // Only complain once it cannot become a code any more.
      return setState(code.length > 10 || value.trim().length > 12 ? { kind: "error", key: "tpl.import.error.invalid" } : { kind: "idle" });
    }
    setState({ kind: "reading" });
    fetchShare(code);
  };

  // Opening (with or without a code) starts clean.
  const [seen, setSeen] = useState<string | null>(null);
  if (initial !== seen) {
    setSeen(initial);
    if (initial != null) {
      setText(initial);
      setState(isShareCode(initial) ? { kind: "reading" } : { kind: "idle" });
    }
  }
  useEffect(() => {
    if (initial != null && isShareCode(initial)) fetchShare(initial);
    const pending = request;
    return () => {
      pending.current++;
    };
  }, [initial]);

  const confirm = () => {
    if (state.kind !== "ready") return;
    const { shared, w, h } = state.preview;
    const store = useTemplates.getState();
    let position = shared.position;
    if (!position && map) {
      const center = map.getCenter();
      const at = lngLatToGlobalPixel(center.lng, center.lat);
      position = { gx: Math.round(at.globalX - w / 2), gy: Math.round(at.globalY - h / 2) };
    }
    const template = store.add({
      name: shared.name || t("tpl.import.unnamed"),
      image: shared.image,
      naturalW: w,
      naturalH: h,
      w,
      h,
      gx: position?.gx ?? 0,
      gy: position?.gy ?? 0,
      opacity: shared.opacity,
      aspectLock: shared.aspectLock,
      disabled: shared.disabled,
      // A shared template sits where its maker put it.
      locked: shared.position != null,
    });
    close();
    toast.success(t("tpl.import.done", { name: template.name }));
    if (shared.position) {
      flyTo(globalPixelToLngLat(template.gx + w / 2, template.gy + h / 2), zoomToFit(w, h));
      store.setExpanded(template.id);
      store.setPanelOpen(true);
    } else {
      useMapUi.getState().setPaintMode(false);
      store.setPanelOpen(false);
      store.startPlacing(template.id, true);
    }
  };

  const preview = state.kind === "ready" ? state.preview : null;
  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("tpl.import.title")}</DialogTitle>
          <DialogDescription>{t("tpl.import.body")}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            confirm();
          }}
        >
          <input
            type="text"
            value={text}
            onChange={(event) => read(event.target.value)}
            aria-label={t("tpl.import.field")}
            placeholder={t("tpl.import.field")}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            // 16 px: a smaller field makes iOS zoom the page.
            className="h-11 w-full rounded-md border border-border bg-surface-sunken px-3 text-base outline-none focus-visible:border-primary"
          />
          {/* One fixed-height stage for every state: nothing below it moves. */}
          <div className="flex h-28 items-center gap-3 rounded-lg border border-border bg-surface-sunken p-3" aria-live="polite">
            {preview ? (
              <>
                <img
                  src={preview.shared.preview ?? preview.shared.image}
                  alt=""
                  className="size-20 shrink-0 rounded-md border border-border bg-surface-raised object-contain [image-rendering:pixelated]"
                />
                <div className="min-w-0 text-sm">
                  <p className="truncate font-medium" title={preview.shared.name}>
                    {preview.shared.name || t("tpl.import.unnamed")}
                  </p>
                  <p className="tabular-nums text-text-muted">{t("tpl.size", { w: preview.w.toLocaleString(), h: preview.h.toLocaleString() })}</p>
                  <p className="truncate tabular-nums text-text-muted">
                    {preview.shared.position ? positionText(preview.shared.position.gx, preview.shared.position.gy) : t("tpl.import.noPlace")}
                  </p>
                </div>
              </>
            ) : state.kind === "reading" ? (
              <p className="flex w-full items-center justify-center gap-2 text-sm text-text-muted">
                <Loader2 className="size-4 animate-spin" aria-hidden />
                {t("tpl.import.reading")}
              </p>
            ) : state.kind === "error" ? (
              <p className="w-full text-center text-sm text-danger">{t(state.key)}</p>
            ) : (
              <LayoutTemplate className="mx-auto size-8 text-text-muted/50" aria-hidden />
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" className="max-sm:h-11" onClick={close}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" className="max-sm:h-11" disabled={!preview}>
              {t("tpl.import.confirm")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Codes made in this visit, by template identity: sharing the same template again shows its code at once. */
const madeCodes = new Map<string, string>();

type ShareState = { kind: "idle" } | { kind: "working"; busy: boolean } | { kind: "done"; code: string } | { kind: "error"; key: TranslationKey };

export function TemplateShareDialog() {
  const t = useT();
  const template = useTemplates((s) => (s.sharingId ? s.templates.find((entry) => entry.id === s.sharingId) : undefined));
  const setSharing = useTemplates((s) => s.setSharing);
  const [state, setState] = useState<ShareState>({ kind: "idle" });
  const run = useRef(0);

  // A known code shows without asking again.
  const id = template?.id ?? null;
  const [seenId, setSeenId] = useState<string | null>(null);
  if (id !== seenId) {
    setSeenId(id);
    setState({ kind: "idle" });
  }
  useEffect(() => {
    const mine = ++run.current;
    if (!template) return;
    void shareIdentityHash(template).then((identity) => {
      const code = madeCodes.get(identity);
      if (code && run.current === mine) setState({ kind: "done", code });
    });
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps -- once per opening

  const create = async () => {
    if (!template) return;
    const mine = ++run.current;
    setState({ kind: "working", busy: false });
    try {
      const grid = await templateGrid(template);
      const canvas = gridCanvas(targetOf(template, grid), template.w, template.h);
      const preview = previewDataUrl(canvas);
      canvas.width = 0;
      const code = await createShareCode(template, preview, { title: t("tpl.share.check"), cancel: t("common.cancel") }, () => {
        if (run.current === mine) setState({ kind: "working", busy: true });
      });
      madeCodes.set(await shareIdentityHash(template), code);
      if (run.current === mine) setState({ kind: "done", code });
    } catch (error) {
      if (run.current !== mine) return;
      if (error instanceof ShareCheckCancelled) setState({ kind: "idle" });
      else setState({ kind: "error", key: error instanceof ShareCodeError && error.reason === "tooLarge" ? "tpl.share.tooLarge" : "tpl.share.failed" });
    }
  };

  return (
    <Dialog open={template != null} onOpenChange={(next) => !next && state.kind !== "working" && setSharing(null)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("tpl.share.title")}</DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">{t("tpl.share.body", { name: template?.name ?? "" })}</DialogDescription>
        </DialogHeader>
        {/* The same height before and after the code is made. */}
        <div className="flex min-h-[6.25rem] flex-col justify-center gap-2" aria-live="polite">
          {state.kind === "done" && template ? (
            <>
              <CopyValue
                value={state.code}
                label={t("tpl.share.code")}
                copiedMessage={t("tpl.share.codeCopied")}
                className="w-full justify-between px-3 py-2 font-mono text-base font-semibold tracking-widest max-sm:min-h-11"
              />
              <CopyValue
                value={shareLinkFor(template, state.code)}
                label={t("tpl.share.link")}
                copiedMessage={t("tpl.share.linkCopied")}
                className="w-full px-3 py-2 text-xs max-sm:min-h-11"
              />
            </>
          ) : state.kind === "working" ? (
            <p className="flex items-center justify-center gap-2 text-sm text-text-muted">
              <Loader2 className="size-4 animate-spin" aria-hidden />
              {t(state.busy ? "tpl.share.busy" : "tpl.share.creating")}
            </p>
          ) : (
            <>
              {state.kind === "error" ? <p className="text-center text-sm text-danger">{t(state.key)}</p> : null}
              <Button className="h-11 w-full" onClick={() => void create()}>
                {t("tpl.share.create")}
              </Button>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
