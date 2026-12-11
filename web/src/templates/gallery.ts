/**
 * The template gallery's client side: whether its dialog is open, the tags a
 * player types, and adding a published template to the player's own list.
 */
import { create } from "zustand";
import { api } from "@/api";
import type { GalleryEntry } from "@/api/types";
import { TEMPLATE_LIMITS, fitSize, type Template } from "./model";
import { loadImage } from "./raster";
import { useTemplates } from "./store";

interface GalleryUi {
  open: boolean;
  setOpen: (open: boolean) => void;
}

export const useGallery = create<GalleryUi>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));

/** The tags in a typed line: split on commas and spaces, "#" dropped, lower case, no repeats. */
export function parseGalleryTags(text: string): string[] {
  return [...new Set(text.split(/[\s,]+/).map((tag) => tag.replace(/^#+/, "").toLowerCase()).filter(Boolean))];
}

/** A picture URL as a data URL (a template keeps its picture itself). */
export async function dataUrlOf(url: string): Promise<string> {
  if (url.startsWith("data:")) return url;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`picture: ${response.status}`);
  const blob = await response.blob();
  if (blob.size > TEMPLATE_LIMITS.maxImageBytes) throw new Error("picture: too large");
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("picture: unreadable"));
    reader.readAsDataURL(blob);
  });
}

/** Adds a gallery entry to the player's templates, locked where its maker placed it. */
export async function addGalleryTemplate(entry: GalleryEntry): Promise<Template> {
  const image = await dataUrlOf(api.galleryImageUrl(entry, "image"));
  const picture = await loadImage(image);
  const size = fitSize(entry.width, entry.height);
  return useTemplates.getState().add({
    name: entry.title,
    image,
    naturalW: picture.naturalWidth,
    naturalH: picture.naturalHeight,
    ...size,
    gx: entry.gx,
    gy: entry.gy,
    locked: true,
  });
}
