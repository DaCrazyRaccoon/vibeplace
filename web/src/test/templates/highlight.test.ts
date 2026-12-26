/** templates/highlight.ts: which pixels are pink, which go dark, and how they are drawn at each scale. */
import { describe, expect, it } from "vitest";
import { DIM, HIGHLIGHT_RGB, MISSING, NONE, VEIL, changedPixels, highlightKinds, highlightRgba, type HighlightInput } from "@/templates/highlight";

const RED = 7;
const WHITE = 5;
const input = (over: Partial<HighlightInput> = {}): HighlightInput => ({
  image: Int16Array.from([RED, RED, RED, WHITE, -1, WHITE]),
  wanted: Int16Array.from([RED, RED, RED, WHITE, -1, -1]),
  correct: Uint8Array.from([0, 1, 0, 0, 0, 0]),
  color: RED,
  ...over,
});
const at = (data: Uint8ClampedArray, p: number) => [...data.slice(p * 4, p * 4 + 4)];
const isPink = (data: Uint8ClampedArray, p: number) => HIGHLIGHT_RGB.every((value, i) => data[p * 4 + i] === value);

describe("highlightKinds", () => {
  it("marks the selected colour's missing pixels; painted, placed, other and left-out pixels go dark", () => {
    expect([...highlightKinds(input(), new Set([2]))]).toEqual([MISSING, VEIL, DIM, DIM, NONE, VEIL]);
  });
  it("marks nothing until the canvas was read", () => {
    expect([...highlightKinds(input({ correct: null }), new Set())]).not.toContain(MISSING);
  });
  it("finds the pixels placed or taken back", () => {
    expect(changedPixels(new Set([1, 2]), new Set([2, 3])).sort()).toEqual([1, 3]);
  });
});

describe("highlightRgba", () => {
  it("close up: only the pixel itself is pink, at full strength", () => {
    const { wanted } = input();
    const data = highlightRgba(highlightKinds(input(), new Set([2])), wanted, 6, { x: 0, y: 0, w: 6, h: 1, cw: 6, ch: 1, scale: 8 });
    expect(at(data, 0)).toEqual([...HIGHLIGHT_RGB, 255]);
    expect([1, 2, 3, 4, 5].some((p) => isPink(data, p))).toBe(false);
    expect(data[4 * 4 + 3]).toBe(0);
    expect(data[1 * 4 + 3]).toBeGreaterThan(100);
  });
  it("far out: one missing pixel among many still shows, 3 screen pixels wide", () => {
    const wanted = new Int16Array(320 * 320).fill(RED);
    const correct = new Uint8Array(wanted.length).fill(1);
    correct[163 * 320 + 157] = 0;
    const kinds = highlightKinds({ image: wanted, wanted, correct, color: RED }, new Set());
    const data = highlightRgba(kinds, wanted, 320, { x: 0, y: 0, w: 320, h: 320, cw: 20, ch: 20, scale: 1 / 16 });
    expect(Array.from({ length: 400 }, (_, p) => p).filter((p) => isPink(data, p) && data[p * 4 + 3] === 255)).toHaveLength(9);
  });
});
