/**
 * The summary card of the yearly wrap-up as a picture, drawn on a canvas in
 * the browser (no library). Only the numbers the player sees on the page.
 */
export interface WrappedSummaryLine {
  label: string;
  value: string;
}

export interface WrappedSummary {
  title: string;
  subtitle: string;
  lines: WrappedSummaryLine[];
  footer: string;
}

export const WRAPPED_IMAGE = { width: 1080, height: 1350 } as const;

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
  const gradient = ctx.createLinearGradient(0, 0, width, height);
  gradient.addColorStop(0, "#1d4ed8");
  gradient.addColorStop(1, "#7c3aed");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);

  const margin = 80;
  const inner = width - margin * 2;
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.font = "bold 96px system-ui, sans-serif";
  ctx.fillText(fit(ctx, summary.title, inner), margin, 190);
  ctx.globalAlpha = 0.85;
  ctx.font = "44px system-ui, sans-serif";
  ctx.fillText(fit(ctx, summary.subtitle, inner), margin, 260);
  ctx.globalAlpha = 1;

  const top = 360;
  const rowHeight = Math.min(130, (height - top - 140) / Math.max(1, summary.lines.length));
  summary.lines.forEach((line, i) => {
    const y = top + i * rowHeight;
    ctx.globalAlpha = 0.14;
    ctx.fillRect(margin, y, inner, rowHeight - 18);
    ctx.globalAlpha = 0.85;
    ctx.font = "36px system-ui, sans-serif";
    ctx.textAlign = "left";
    const label = fit(ctx, line.label, inner * 0.55);
    // The value gets what the label leaves, so a long place name is cut as late as possible.
    const valueWidth = inner - 56 - ctx.measureText(label).width - 40;
    ctx.fillText(label, margin + 28, y + (rowHeight - 18) / 2 + 13);
    ctx.globalAlpha = 1;
    ctx.font = "bold 52px system-ui, sans-serif";
    ctx.textAlign = "right";
    ctx.fillText(fit(ctx, line.value, Math.max(inner * 0.4, valueWidth)), width - margin - 28, y + (rowHeight - 18) / 2 + 18);
  });

  ctx.textAlign = "left";
  ctx.globalAlpha = 0.85;
  ctx.font = "36px system-ui, sans-serif";
  ctx.fillText(fit(ctx, summary.footer, inner), margin, height - 70);
  ctx.globalAlpha = 1;
}

/** Draws the card and hands it to the browser as a PNG download. False when the browser cannot draw. */
export async function saveWrappedSummary(summary: WrappedSummary, fileName: string): Promise<boolean> {
  const canvas = document.createElement("canvas");
  canvas.width = WRAPPED_IMAGE.width;
  canvas.height = WRAPPED_IMAGE.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return false;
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
