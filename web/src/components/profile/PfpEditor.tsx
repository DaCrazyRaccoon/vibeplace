/**
 * Profile-picture pixel editor (32×32).
 *
 * Imported images are downscaled to the 32×32 canvas and stay on their own
 * layer: drag to reposition, wheel/buttons to zoom. Painting happens on a
 * second layer above the image (eraser clears paint, revealing the image).
 * The side preview shows the exact avatar the confirm button uploads —
 * nothing is paid until the user confirms.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Eraser, Hand, Paintbrush, RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import { PALETTE, paletteDerived } from "@/game/palette";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";

export const PFP_SIZE = 32;
const DISPLAY_SCALE = 8;
const DISPLAY_PX = PFP_SIZE * DISPLAY_SCALE;

type Tool = "move" | "paint" | "erase";

interface PfpEditorProps {
  open: boolean;
  /** Imported image (null = start from a blank canvas). */
  file: File | null;
  price: string;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (image: Blob) => void;
}

interface ImageTransform {
  scale: number;
  offsetX: number;
  offsetY: number;
}

/** Paintable colours: the game palette minus the transparent slot and retired colours. */
const swatches = paletteDerived(() => PALETTE.filter((color) => color.index !== 0 && color.enabled !== false));

/**
 * The transparency checkerboard at display size, drawn once and blitted on
 * every redraw (audit P-54: 1,024 fillRect calls per pointer move). Same
 * pixels as drawing the cells into the editor directly.
 */
let checkerboard: HTMLCanvasElement | null = null;
function checkerboardCanvas(): HTMLCanvasElement | null {
  if (checkerboard) return checkerboard;
  const canvas = document.createElement("canvas");
  canvas.width = DISPLAY_PX;
  canvas.height = DISPLAY_PX;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  for (let y = 0; y < PFP_SIZE; y++) {
    for (let x = 0; x < PFP_SIZE; x++) {
      ctx.fillStyle = (x + y) % 2 === 0 ? "rgba(127,127,127,0.12)" : "rgba(127,127,127,0.05)";
      ctx.fillRect(x * DISPLAY_SCALE, y * DISPLAY_SCALE, DISPLAY_SCALE, DISPLAY_SCALE);
    }
  }
  checkerboard = canvas;
  return canvas;
}

export function PfpEditor({ open, file, price, busy, onCancel, onConfirm }: PfpEditorProps) {
  const t = useT();
  const [bitmap, setBitmap] = useState<ImageBitmap | null>(null);
  const [transform, setTransform] = useState<ImageTransform>({ scale: 1, offsetX: 0, offsetY: 0 });
  const [tool, setTool] = useState<Tool>(file ? "move" : "paint");
  const [colorHex, setColorHex] = useState("#ed1c24");
  const paintLayer = useRef<ImageData | null>(null);
  const [revision, setRevision] = useState(0);
  const editorRef = useRef<HTMLCanvasElement>(null);
  const previewRef = useRef<HTMLCanvasElement>(null);
  const smallPreviewRef = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  /** Scratch canvases of compose(), made once per editor (audit P-54). */
  const scratch = useRef<{ composed: HTMLCanvasElement; overlay: HTMLCanvasElement } | null>(null);

  // Decode the file and choose a covering initial fit. Every editor session
  // is a fresh mount (ProfilePicturePage keys the editor), so the tool,
  // transform and paint layer start from their initial state.
  useEffect(() => {
    if (!open) return;
    if (!paintLayer.current) paintLayer.current = new ImageData(PFP_SIZE, PFP_SIZE);
    if (!file) return;
    let stale = false;
    createImageBitmap(file)
      .then((image) => {
        if (stale) return;
        setBitmap(image);
        setTransform({ scale: Math.max(PFP_SIZE / image.width, PFP_SIZE / image.height), offsetX: 0, offsetY: 0 });
      })
      .catch(() => setBitmap(null));
    return () => {
      stale = true;
    };
  }, [open, file]);

  /**
   * Composite the two layers into the 32×32 scratch canvas. The result is
   * valid until the next call: draw it or read it (toBlob copies) at once.
   */
  const compose = useCallback((): HTMLCanvasElement => {
    if (!scratch.current) {
      const make = () => {
        const canvas = document.createElement("canvas");
        canvas.width = PFP_SIZE;
        canvas.height = PFP_SIZE;
        return canvas;
      };
      scratch.current = { composed: make(), overlay: make() };
    }
    const { composed: canvas, overlay } = scratch.current;
    const ctx = canvas.getContext("2d")!;
    ctx.clearRect(0, 0, PFP_SIZE, PFP_SIZE);
    if (bitmap) {
      // Smooth downscale for photos; painting stays pixel-exact on top.
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      const w = bitmap.width * transform.scale;
      const h = bitmap.height * transform.scale;
      ctx.drawImage(bitmap, PFP_SIZE / 2 - w / 2 + transform.offsetX, PFP_SIZE / 2 - h / 2 + transform.offsetY, w, h);
    }
    if (paintLayer.current) {
      // putImageData replaces every pixel of the overlay: no clear needed.
      overlay.getContext("2d")!.putImageData(paintLayer.current, 0, 0);
      ctx.drawImage(overlay, 0, 0);
    }
    return canvas;
  }, [bitmap, transform]);

  // Redraw the zoomed editor + previews on every change.
  useEffect(() => {
    if (!open) return;
    const composed = compose();
    const editor = editorRef.current;
    if (editor) {
      const ctx = editor.getContext("2d")!;
      ctx.imageSmoothingEnabled = false;
      ctx.clearRect(0, 0, DISPLAY_PX, DISPLAY_PX);
      // Transparency checkerboard.
      const board = checkerboardCanvas();
      if (board) ctx.drawImage(board, 0, 0);
      ctx.drawImage(composed, 0, 0, DISPLAY_PX, DISPLAY_PX);
    }
    for (const [ref, size] of [
      [previewRef, 64],
      [smallPreviewRef, 28],
    ] as const) {
      const preview = ref.current;
      if (!preview) continue;
      const ctx = preview.getContext("2d")!;
      ctx.imageSmoothingEnabled = false;
      ctx.clearRect(0, 0, size, size);
      ctx.drawImage(composed, 0, 0, size, size);
    }
  }, [open, compose, revision]);

  const cellFromEvent = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = editorRef.current!.getBoundingClientRect();
    return {
      x: Math.floor(((event.clientX - rect.left) / rect.width) * PFP_SIZE),
      y: Math.floor(((event.clientY - rect.top) / rect.height) * PFP_SIZE),
      rect,
    };
  };

  const paintCell = (x: number, y: number) => {
    const layer = paintLayer.current;
    if (!layer || x < 0 || y < 0 || x >= PFP_SIZE || y >= PFP_SIZE) return;
    const i = (y * PFP_SIZE + x) * 4;
    const data = layer.data;
    // A cell that already looks like this is a no-op: no re-render, no
    // redraw (audit P-54 — a drag reports many moves inside one cell).
    if (tool === "erase") {
      if (data[i + 3] === 0) return;
      data[i + 3] = 0;
    } else {
      const r = Number.parseInt(colorHex.slice(1, 3), 16);
      const g = Number.parseInt(colorHex.slice(3, 5), 16);
      const b = Number.parseInt(colorHex.slice(5, 7), 16);
      if (data[i] === r && data[i + 1] === g && data[i + 2] === b && data[i + 3] === 255) return;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 255;
    }
    setRevision((v) => v + 1);
  };

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    if (tool === "move") {
      drag.current = { x: event.clientX, y: event.clientY };
    } else {
      const { x, y } = cellFromEvent(event);
      paintCell(x, y);
      drag.current = { x: event.clientX, y: event.clientY };
    }
  };

  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drag.current) return;
    if (tool === "move") {
      const { rect } = cellFromEvent(event);
      const perCell = rect.width / PFP_SIZE;
      const dx = (event.clientX - drag.current.x) / perCell;
      const dy = (event.clientY - drag.current.y) / perCell;
      drag.current = { x: event.clientX, y: event.clientY };
      setTransform((prev) => ({ ...prev, offsetX: prev.offsetX + dx, offsetY: prev.offsetY + dy }));
    } else {
      const { x, y } = cellFromEvent(event);
      paintCell(x, y);
    }
  };

  const onPointerUp = () => {
    drag.current = null;
  };

  // The floor must sit below the image's cover-fit scale — a photo larger
  // than 640px opens BELOW a fixed 0.05, and a fixed clamp would trap the
  // zoom above the original size. Half the fit scale leaves room past it.
  const minScale = bitmap
    ? Math.min(0.05, Math.max(PFP_SIZE / bitmap.width, PFP_SIZE / bitmap.height) / 2)
    : 0.05;

  const zoomBy = (factor: number) =>
    setTransform((prev) => ({ ...prev, scale: Math.min(40, Math.max(minScale, prev.scale * factor)) }));

  // React registers wheel listeners as passive, so preventDefault could not
  // stop the dialog from scrolling (audit F3-13): attach a native,
  // non-passive listener instead.
  const wheelRef = useRef<(event: WheelEvent) => void>(() => {});
  useEffect(() => {
    wheelRef.current = (event: WheelEvent) => {
      if (!bitmap) return;
      event.preventDefault();
      zoomBy(event.deltaY < 0 ? 1.1 : 1 / 1.1);
    };
  });
  useEffect(() => {
    if (!open) return;
    const canvas = editorRef.current;
    if (!canvas) return;
    const onWheel = (event: WheelEvent) => wheelRef.current(event);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
    // The canvas mounts with the decoded image, so re-attach when it arrives.
  }, [open, bitmap]);

  // Decoded bitmaps hold their pixels until closed: release each one when
  // it is replaced or the editor unmounts.
  useEffect(() => {
    if (!bitmap) return;
    return () => bitmap.close?.();
  }, [bitmap]);

  const resetImage = () => {
    if (!bitmap) return;
    setTransform({ scale: Math.max(PFP_SIZE / bitmap.width, PFP_SIZE / bitmap.height), offsetX: 0, offsetY: 0 });
  };

  const confirm = () => {
    compose().toBlob((blob) => {
      if (blob) onConfirm(blob);
    }, "image/png");
  };

  const tools = useMemo(
    () =>
      [
        { id: "move" as Tool, icon: Hand, label: t("pfp.tool.move"), disabled: !bitmap },
        { id: "paint" as Tool, icon: Paintbrush, label: t("pfp.tool.paint"), disabled: false },
        { id: "erase" as Tool, icon: Eraser, label: t("pfp.tool.erase"), disabled: false },
      ] as const,
    [bitmap, t],
  );

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onCancel()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("pfp.title")}</DialogTitle>
          <DialogDescription>{t("pfp.body")}</DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap gap-4">
          {/* Editor */}
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {tools.map(({ id, icon: Icon, label, disabled }) => (
                <Button
                  key={id}
                  size="icon"
                  variant={tool === id ? "default" : "outline"}
                  aria-pressed={tool === id}
                  aria-label={label}
                  title={label}
                  disabled={disabled}
                  onClick={() => setTool(id)}
                >
                  <Icon className="size-4" aria-hidden />
                </Button>
              ))}
              <span className="mx-1 h-6 w-px bg-border" aria-hidden />
              <Button size="icon" variant="outline" disabled={!bitmap} onClick={() => zoomBy(1.15)} aria-label={t("pfp.zoomIn")} title={t("pfp.zoomIn")}>
                <ZoomIn className="size-4" aria-hidden />
              </Button>
              <Button size="icon" variant="outline" disabled={!bitmap} onClick={() => zoomBy(1 / 1.15)} aria-label={t("pfp.zoomOut")} title={t("pfp.zoomOut")}>
                <ZoomOut className="size-4" aria-hidden />
              </Button>
              <Button size="icon" variant="outline" disabled={!bitmap} onClick={resetImage} aria-label={t("pfp.resetImage")} title={t("pfp.resetImage")}>
                <RotateCcw className="size-4" aria-hidden />
              </Button>
            </div>
            <canvas
              ref={editorRef}
              width={DISPLAY_PX}
              height={DISPLAY_PX}
              className={cn(
                "touch-none rounded-lg border border-border bg-surface-sunken",
                tool === "move" ? "cursor-grab active:cursor-grabbing" : "cursor-crosshair",
              )}
              style={{ width: DISPLAY_PX, height: DISPLAY_PX, imageRendering: "pixelated" }}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
            />
          </div>

          {/* Palette + live preview */}
          <div className="flex min-w-44 flex-1 flex-col gap-3">
            <div>
              <p className="mb-1.5 text-xs font-medium text-text-muted">{t("pfp.preview")}</p>
              <div className="flex items-end gap-3">
                <canvas
                  ref={previewRef}
                  width={64}
                  height={64}
                  className="size-16 rounded-full border border-border"
                  style={{ imageRendering: "pixelated" }}
                />
                <canvas
                  ref={smallPreviewRef}
                  width={28}
                  height={28}
                  className="size-7 rounded-full border border-border"
                  style={{ imageRendering: "pixelated" }}
                />
              </div>
            </div>
            <div>
              <p className="mb-1.5 text-xs font-medium text-text-muted">{t("pfp.palette")}</p>
              <div className="grid max-h-40 grid-cols-8 gap-1 overflow-y-auto pr-1">
                {swatches().map((color) => (
                  <button
                    key={color.index}
                    type="button"
                    aria-label={color.name}
                    title={color.name}
                    className={cn(
                      "size-5 rounded border",
                      colorHex.toLowerCase() === color.hex.toLowerCase() && tool !== "erase"
                        ? "border-primary ring-1 ring-primary"
                        : "border-text/20",
                    )}
                    style={{ backgroundColor: color.hex }}
                    onClick={() => {
                      setColorHex(color.hex);
                      if (tool !== "paint") setTool("paint");
                    }}
                  />
                ))}
              </div>
            </div>
            <p className="text-xs text-text-muted">{t("pfp.hint")}</p>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onCancel} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button onClick={confirm} disabled={busy}>
            {busy ? t("profilePicture.uploading") : t("pfp.confirm", { price })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
