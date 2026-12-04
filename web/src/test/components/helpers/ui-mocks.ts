/**
 * Small module fakes shared across the chrome tests: sonner's toast, the
 * mobile breakpoint hook, the live (SSE) subscription registry and the
 * template-tool launchers.
 */
import { vi } from "vitest";
import type { LiveEvent } from "@/lib/live";

export const toastMock = {
  success: vi.fn(),
  error: vi.fn(),
  loading: vi.fn(() => "toast-1"),
  dismiss: vi.fn(),
};

export function resetToastMock(): void {
  toastMock.success.mockReset();
  toastMock.error.mockReset();
  toastMock.loading.mockReset().mockImplementation(() => "toast-1");
  toastMock.dismiss.mockReset();
}

export function sonnerModule() {
  return { toast: toastMock, Toaster: () => null };
}

export const mobileState = { value: false };

export function useMobileModule() {
  return { useIsMobile: () => mobileState.value };
}

/** onLive registry — tests fire `emitLive("notification")` to simulate SSE. */
const liveHandlers = new Map<LiveEvent, Set<() => void>>();
export const onLiveMock = vi.fn((event: LiveEvent, handler: () => void) => {
  if (!liveHandlers.has(event)) liveHandlers.set(event, new Set());
  liveHandlers.get(event)!.add(handler);
  return () => {
    liveHandlers.get(event)?.delete(handler);
  };
});

export function emitLive(event: LiveEvent): void {
  for (const handler of [...(liveHandlers.get(event) ?? [])]) handler();
}

export function liveHandlerCount(event: LiveEvent): number {
  return liveHandlers.get(event)?.size ?? 0;
}

export function resetLiveMock(): void {
  liveHandlers.clear();
  onLiveMock.mockClear();
}

export function liveModule() {
  return { onLive: onLiveMock };
}

export const templateToolMock = {
  loadTemplateTool: vi.fn(() => Promise.resolve()),
  toggleTemplatePanel: vi.fn(() => Promise.resolve()),
  importTemplateCode: vi.fn(() => Promise.resolve()),
};

export function resetTemplateToolMock(): void {
  for (const fn of Object.values(templateToolMock)) {
    fn.mockReset().mockImplementation(() => Promise.resolve());
  }
}

export function templateToolModule() {
  return templateToolMock;
}
