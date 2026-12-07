/**
 * A file becomes a template: picked in the panel or dropped on the map. The
 * new template opens in placement, centred on the given map point.
 */
import { useCallback, useState } from "react";
import { toast } from "sonner";
import { useMapUi } from "@/components/map/map-ui-store";
import { lngLatToGlobalPixel } from "@/game/coords";
import { useT } from "@/i18n";
import { useMap } from "@/map";
import { ImageFileError, imageFromFile } from "./raster";
import { useTemplates } from "./store";

/** What the file picker offers. */
export const TEMPLATE_FILE_ACCEPT = "image/png,image/jpeg,image/webp,image/gif,image/bmp,image/avif,.ase,.aseprite";

export const isTemplateFile = (file: File) => /^image\//.test(file.type) || /\.(png|jpe?g|gif|webp|bmp|avif|ase|aseprite)$/i.test(file.name);

export function useAddTemplateFile(): { reading: boolean; addFile: (file: File, at?: { lng: number; lat: number }) => Promise<void> } {
  const t = useT();
  const { map } = useMap();
  const [reading, setReading] = useState(false);

  const addFile = useCallback(
    async (file: File, at?: { lng: number; lat: number }) => {
      if (!map) {
        toast.error(t("tpl.add.noMap"));
        return;
      }
      setReading(true);
      try {
        const { image, w, h } = await imageFromFile(file);
        const center = at ?? map.getCenter();
        const pixel = lngLatToGlobalPixel(center.lng, center.lat);
        const state = useTemplates.getState();
        const template = state.add({
          name: file.name.replace(/\.[^.]+$/, "") || t("tpl.title"),
          image,
          naturalW: w,
          naturalH: h,
          w,
          h,
          gx: Math.round(pixel.globalX - w / 2),
          gy: Math.round(pixel.globalY - h / 2),
        });
        useMapUi.getState().setPaintMode(false);
        state.startPlacing(template.id, true);
        state.setPanelOpen(false);
      } catch (error) {
        toast.error(t(error instanceof ImageFileError && error.reason === "tooLarge" ? "tpl.add.tooLarge" : "tpl.add.unreadable"));
      } finally {
        setReading(false);
      }
    },
    [map, t],
  );

  return { reading, addFile };
}
