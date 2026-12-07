/**
 * Dropping an image file on the page adds it as a template where it landed.
 * While a file is dragged over the page a hint covers the map.
 */
import { useEffect, useRef, useState } from "react";
import { ImagePlus, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useT } from "@/i18n";
import { useMap } from "@/map";
import { isTemplateFile, useAddTemplateFile } from "./add-file";
import { useTemplates } from "./store";

const dragsFiles = (event: DragEvent) => !!event.dataTransfer && Array.from(event.dataTransfer.types).includes("Files");

export function TemplateDrop() {
  const t = useT();
  const { map } = useMap();
  const { reading, addFile } = useAddTemplateFile();
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  const editing = useTemplates((s) => s.editing != null);

  useEffect(() => {
    const hide = () => {
      depth.current = 0;
      setOver(false);
    };
    const onEnter = (event: DragEvent) => {
      if (!dragsFiles(event)) return;
      event.preventDefault();
      depth.current++;
      setOver(true);
    };
    const onOver = (event: DragEvent) => {
      if (!dragsFiles(event)) return;
      // Without this the browser opens the file in place of the game.
      event.preventDefault();
      event.dataTransfer!.dropEffect = "copy";
    };
    const onLeave = (event: DragEvent) => {
      if (!dragsFiles(event)) return;
      depth.current--;
      if (depth.current <= 0 || event.relatedTarget === null) hide();
    };
    const onDrop = (event: DragEvent) => {
      if (!dragsFiles(event)) return;
      event.preventDefault();
      hide();
      const editing = useTemplates.getState().editing != null;
      if (!editing && useTemplates.getState().placing) {
        toast.info(t("tpl.drop.placing"));
        return;
      }
      const file = Array.from(event.dataTransfer!.files).find(isTemplateFile);
      if (!file) {
        toast.error(t("tpl.add.unreadable"));
        return;
      }
      // With the image editor open the picture goes to it.
      if (editing) {
        useTemplates.getState().editFile(file);
        return;
      }
      let at: { lng: number; lat: number } | undefined;
      const rect = map?.getContainer().getBoundingClientRect();
      if (map && rect && event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom) {
        at = map.unproject([event.clientX - rect.left, event.clientY - rect.top]);
      }
      void addFile(file, at);
    };
    window.addEventListener("dragenter", onEnter);
    window.addEventListener("dragover", onOver);
    window.addEventListener("dragleave", onLeave);
    window.addEventListener("drop", onDrop);
    window.addEventListener("dragend", hide);
    window.addEventListener("blur", hide);
    return () => {
      window.removeEventListener("dragenter", onEnter);
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("dragleave", onLeave);
      window.removeEventListener("drop", onDrop);
      window.removeEventListener("dragend", hide);
      window.removeEventListener("blur", hide);
    };
  }, [map, addFile, t]);

  if (!over && !reading) return null;
  return (
    <div
      role="status"
      className={
        over
          ? "pointer-events-none fixed inset-0 z-[60] flex items-center justify-center bg-overlay/50 p-6"
          : "pointer-events-none fixed inset-x-0 top-20 z-50 flex justify-center p-4"
      }
    >
      <p
        className={
          over
            ? "flex items-center gap-2.5 rounded-xl border-2 border-dashed border-primary bg-surface-raised px-6 py-5 text-base font-semibold shadow-panel"
            : "flex items-center gap-2 rounded-lg border border-border bg-surface-raised px-3 py-2 text-sm font-medium shadow-panel"
        }
      >
        {over ? <ImagePlus className="size-5 text-primary" aria-hidden /> : <Loader2 className="size-4 animate-spin" aria-hidden />}
        {t(over ? (editing ? "tpl.drop.editor" : "tpl.drop") : "tpl.add.reading")}
      </p>
    </div>
  );
}
