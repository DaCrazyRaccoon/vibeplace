/**
 * The summary card of the yearly wrap-up as a picture, drawn on a canvas in
 * the browser (no library). Only what the player sees on the summary slide:
 * the numbers and the year's calendar, in the year's colours.
 *
 * The Discord bot draws the same picture for /recap (vibeplace-bot,
 * vibeplace_bot/pictures.py): a change of layout, text or font here is
 * a change there.
 */
import type { WrappedTheme } from "@/lib/wrapped-palettes";

export interface WrappedSummaryLine {
  label: string;
  value: string;
}

export interface WrappedSummary {
  title: string;
  subtitle: string;
  lines: WrappedSummaryLine[];
  /** The year as weeks (lib/wrapped-facts.ts weekGrid): levels 0 to 4, -1 outside the year. Left out when null. */
  calendar?: number[][] | null;
  footer: string;
  /** The cover colours of the year (lib/wrapped-palettes.ts). */
  theme: WrappedTheme;
}

export const WRAPPED_IMAGE = { width: 1080, height: 1350 } as const;

/** The site's own font (main.tsx loads it), so the picture has the same letters on every device. */
const FONT = '"Mona Sans Variable", system-ui, sans-serif';
/** x, y, size, second accent, opacity. */
const PIXELS: readonly (readonly [number, number, number, boolean, number])[] = [
  [900, 60, 84, false, 0.9],
  [984, 144, 42, true, 0.9],
  [816, 102, 42, true, 0.7],
  [942, 228, 42, false, 0.5],
  [1026, 30, 28, false, 0.6],
  [858, 186, 28, true, 0.45],
  [774, 46, 28, false, 0.4],
  [1012, 300, 28, true, 0.35],
];

/** The opacity of calendar levels 1 to 3 (level 4 is the second accent). */
const HEAT_ALPHA = [0.45, 0.7, 1] as const;

/** The 2D calls the drawing needs (a canvas context, or a recorder in tests). */
export type SummaryContext = Pick<
  CanvasRenderingContext2D,
  "fillRect" | "fillText" | "createLinearGradient" | "measureText" | "fillStyle" | "font" | "textAlign" | "textBaseline" | "globalAlpha"
>;

/** Shortens a text until it fits the width. */
function fit(ctx: SummaryContext, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let cut = text;
  while (cut.length > 1 && ctx.measureText(`${cut}...`).width > maxWidth) cut = cut.slice(0, -1);
  return `${cut}...`;
}

export function drawWrappedSummary(ctx: SummaryContext, summary: WrappedSummary): void {
  const { width, height } = WRAPPED_IMAGE;
  const { bg, ink, a1, a2 } = summary.theme;
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);
  // Loose pixels in the top right corner, the same every time.
  PIXELS.forEach(([x, y, size, second, alpha]) => {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = second ? a2 : a1;
    ctx.fillRect(x, y, size, size);
  });
  ctx.globalAlpha = 1;

  const margin = 80;
  const inner = width - margin * 2;
  ctx.fillStyle = a2;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.font = `900 96px ${FONT}`;
  ctx.fillText(fit(ctx, summary.title, inner - 200), margin, 190);
  ctx.fillStyle = ink;
  ctx.globalAlpha = 0.85;
  ctx.font = `44px ${FONT}`;
  ctx.fillText(fit(ctx, summary.subtitle, inner), margin, 260);
  ctx.globalAlpha = 1;

  // The calendar strip sits between the name and the lines and takes its height from them.
  const weeks = summary.calendar ?? [];
  let top = 360;
  if (weeks.length > 0) {
    const pitch = inner / weeks.length;
    const cell = Math.max(1, Math.floor(pitch) - 3);
    weeks.forEach((week, x) => {
      week.forEach((level, y) => {
        if (level < 0) return;
        ctx.fillStyle = level === 0 ? ink : level === 4 ? a2 : a1;
        ctx.globalAlpha = level === 0 ? 0.14 : level === 4 ? 1 : HEAT_ALPHA[level - 1]!;
        ctx.fillRect(margin + Math.round(x * pitch), 320 + Math.round(y * pitch), cell, cell);
      });
    });
    ctx.globalAlpha = 1;
    top = 320 + Math.round(7 * pitch) + 28;
  }
  const rowHeight = Math.min(130, (height - top - 140) / Math.max(1, summary.lines.length));
  summary.lines.forEach((line, i) => {
    const y = top + i * rowHeight;
    ctx.fillStyle = ink;
    ctx.globalAlpha = 0.12;
    ctx.fillRect(margin, y, inner, rowHeight - 18);
    ctx.fillStyle = a1;
    ctx.globalAlpha = 1;
    ctx.fillRect(margin, y, 10, rowHeight - 18);
    ctx.fillStyle = ink;
    ctx.globalAlpha = 0.85;
    ctx.font = `36px ${FONT}`;
    ctx.textAlign = "left";
    const label = fit(ctx, line.label, inner * 0.55);
    // The value gets what the label leaves, so a long place name is cut as late as possible.
    const valueWidth = inner - 56 - ctx.measureText(label).width - 40;
    ctx.fillText(label, margin + 28, y + (rowHeight - 18) / 2 + 13);
    ctx.globalAlpha = 1;
    ctx.font = `900 52px ${FONT}`;
    ctx.textAlign = "right";
    ctx.fillStyle = a2;
    ctx.fillText(fit(ctx, line.value, Math.max(inner * 0.4, valueWidth)), width - margin - 28, y + (rowHeight - 18) / 2 + 18);
  });

  ctx.textAlign = "left";
  ctx.fillStyle = ink;
  ctx.globalAlpha = 0.85;
  ctx.font = `36px ${FONT}`;
  ctx.fillText(fit(ctx, summary.footer, inner), margin, height - 70);
  ctx.globalAlpha = 1;
}

/** Waits for the two weights of the site's font, for the letters the picture has. Drawn with the system font if they never come. */
async function fontsReady(summary: WrappedSummary): Promise<void> {
  const text = [summary.title, summary.subtitle, summary.footer, ...summary.lines.flatMap((line) => [line.label, line.value])].join(" ");
  try {
    await Promise.all([document.fonts.load(`900 52px ${FONT}`, text), document.fonts.load(`400 36px ${FONT}`, text)]);
  } catch {
    // No font loading in this browser.
  }
}

/** Draws the card and hands it to the browser as a PNG download. False when the browser cannot draw. */
export async function saveWrappedSummary(summary: WrappedSummary, fileName: string): Promise<boolean> {
  const canvas = document.createElement("canvas");
  canvas.width = WRAPPED_IMAGE.width;
  canvas.height = WRAPPED_IMAGE.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return false;
  await fontsReady(summary);
  drawWrappedSummary(ctx, summary);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) return false;
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}
