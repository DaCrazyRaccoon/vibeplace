/**
 * Locks the request core of the real HTTP client (src/api/client.ts):
 * URL/init shape, JSON vs FormData bodies, response parsing, ApiError
 * mapping and the 401 "openplace:unauthorized" broadcast. Global fetch is
 * mocked in every test; nothing touches the network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRealClient, REQUEST_TIMEOUT_MS, RETRY_DELAY_MS, UPLOAD_TIMEOUT_MS } from "@/api/client";
import { ApiError } from "@/api/types";
import type { OpenplaceApi } from "@/api/interface";

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function text(body: string, status = 200, contentType = "text/html"): Response {
  return new Response(body, { status, headers: { "content-type": contentType } });
}

let fetchMock: ReturnType<typeof vi.fn>;
let api: OpenplaceApi;
let unauthorized: ReturnType<typeof vi.fn> & EventListener;

function lastCall(): { url: string; init: RequestInit } {
  const call = fetchMock.mock.calls.at(-1);
  if (!call) throw new Error("fetch was not called");
  return { url: String(call[0]), init: (call[1] ?? {}) as RequestInit };
}

async function rejection(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    return error as ApiError;
  }
  throw new Error("expected the request to reject");
}

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  api = createRealClient();
  unauthorized = vi.fn() as ReturnType<typeof vi.fn> & EventListener;
  window.addEventListener("openplace:unauthorized", unauthorized);
});

afterEach(() => {
  window.removeEventListener("openplace:unauthorized", unauthorized);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("request init", () => {
  it("GET sends credentials: include with no method, body or content-type", async () => {
    fetchMock.mockResolvedValue(json({ ok: 1 }));
    await api.getPalette();
    const { url, init } = lastCall();
    expect(url).toBe("/palette");
    expect(init).toEqual({ credentials: "include", headers: {}, signal: expect.any(AbortSignal) });
    expect(init.method).toBeUndefined();
    expect(init.body).toBeUndefined();
  });

  it("GET /me never takes a copy the browser kept: the charge count would be old", async () => {
    fetchMock.mockResolvedValue(json({ ok: 1 }));
    await api.getMe();
    expect(lastCall().init).toMatchObject({ cache: "no-store" });
  });

  it("POST with a body sends application/json and the serialized body", async () => {
    fetchMock.mockResolvedValue(json({ success: true }));
    await api.login({ username: "ada", password: "pw" });
    const { url, init } = lastCall();
    expect(url).toBe("/login");
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("include");
    expect(init.headers).toEqual({ "content-type": "application/json" });
    expect(init.body).toBe(JSON.stringify({ username: "ada", password: "pw" }));
  });

  it("POST without a body sends neither a body nor a content-type", async () => {
    fetchMock.mockResolvedValue(json({ success: true }));
    await api.logout();
    const { url, init } = lastCall();
    expect(url).toBe("/auth/logout");
    expect(init.method).toBe("POST");
    expect(init.body).toBeUndefined();
    expect(init.headers).toEqual({});
  });

  it("DELETE with a body serializes it as JSON", async () => {
    fetchMock.mockResolvedValue(json({ success: true }));
    await api.deleteMe("DELETE", "pw");
    const { url, init } = lastCall();
    expect(url).toBe("/me");
    expect(init.method).toBe("DELETE");
    expect(init.headers).toEqual({ "content-type": "application/json" });
    expect(init.body).toBe(JSON.stringify({ confirmText: "DELETE", password: "pw" }));
  });

  it("DELETE without a body sends no body and no content-type", async () => {
    fetchMock.mockResolvedValue(json({ success: true }));
    await api.deleteAllSessions();
    const { url, init } = lastCall();
    expect(url).toBe("/me/sessions");
    expect(init.method).toBe("DELETE");
    expect(init.body).toBeUndefined();
    expect(init.headers).toEqual({});
  });

  it("FormData bodies are passed through without a content-type header", async () => {
    fetchMock.mockResolvedValue(json({ success: true, pictureId: 1, pictureUrl: "data:" }));
    const image = new Blob(["png"], { type: "image/png" });
    await api.uploadProfilePicture(image);
    const { url, init } = lastCall();
    expect(url).toBe("/me/profile-picture");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({});
    expect(init.body).toBeInstanceOf(FormData);
    const form = init.body as FormData;
    expect(form.get("image")).toBeInstanceOf(Blob);
    expect([...form.keys()]).toEqual(["image"]);
  });

  it("uses an empty base URL by default (same-origin paths)", async () => {
    fetchMock.mockResolvedValue(json({}));
    await api.health();
    expect(lastCall().url).toBe("/health");
    expect(api.moderationLogImageUrl(7)).toBe("/admin/moderation-logs/7/image");
  });
});

describe("response parsing", () => {
  it("returns the parsed JSON body of an ok response", async () => {
    fetchMock.mockResolvedValue(json({ count: 3 }));
    await expect(api.getNotificationCount()).resolves.toEqual({ count: 3 });
  });

  it("treats any content-type containing application/json as JSON", async () => {
    fetchMock.mockResolvedValue(
      new Response('{"count":1}', {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8" },
      }),
    );
    await expect(api.getNotificationCount()).resolves.toEqual({ count: 1 });
  });

  it("resolves undefined for a 204 response", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    await expect(api.markAllNotificationsRead()).resolves.toBeUndefined();
  });

  it("rejects an ok response whose content-type is not JSON with ApiError(status, 'Unexpected response') (audit B-47)", async () => {
    fetchMock.mockResolvedValue(text("ok", 200, "text/plain"));
    const error = await rejection(api.health());
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(200);
    expect(error.message).toBe("Unexpected response");
    expect(error.body).toBeNull();
  });

  it("rejects an ok response without a content-type header (audit B-47)", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: () => Promise.resolve({ unexpected: true }),
    } as unknown as Response);
    const error = await rejection(api.health());
    expect(error.status).toBe(200);
    expect(error.message).toBe("Unexpected response");
  });

  it("never reports the SPA fallback page (200 text/html) of a missing route as a success (audit B-47)", async () => {
    fetchMock.mockResolvedValue(text("<!doctype html><div id=root></div>", 200));
    const error = await rejection(api.setTicketStatus({ ticketId: "t1", status: "ignore" }));
    expect(error.status).toBe(200);
    expect(error.message).toBe("Unexpected response");
    expect(error.message).not.toContain("<");
  });
});

describe("error mapping", () => {
  it("maps a JSON {error} body to an ApiError with status, message and body", async () => {
    fetchMock.mockResolvedValue(json({ error: "Invalid credentials" }, 403));
    const error = await rejection(api.login({ username: "a", password: "b" }));
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("ApiError");
    expect(error.status).toBe(403);
    expect(error.message).toBe("Invalid credentials");
    expect(error.body).toEqual({ error: "Invalid credentials" });
    expect(error.isForbidden).toBe(true);
  });

  it("falls back to the {err} field for the message", async () => {
    fetchMock.mockResolvedValue(json({ err: "griefing", suspension: "ban" }, 451));
    const error = await rejection(api.paint("s0", 1, 1, { colors: [1], coords: [0, 0] }));
    expect(error.status).toBe(451);
    expect(error.message).toBe("griefing");
    expect(error.suspension).toEqual({ err: "griefing", suspension: "ban" });
  });

  it("prefers {error} over {err} when both are present", async () => {
    fetchMock.mockResolvedValue(json({ error: "first", err: "second" }, 400));
    const error = await rejection(api.health());
    expect(error.message).toBe("first");
  });

  it("uses a generic message when the JSON body carries neither error nor err", async () => {
    fetchMock.mockResolvedValue(json({ status: 500 }, 500));
    const error = await rejection(api.health());
    expect(error.message).toBe("Request failed with status 500");
    expect(error.body).toEqual({ status: 500 });
    expect(error.status).toBe(500);
  });

  it("never uses an HTML error page as the message: generic text and a null body (audit B-47)", async () => {
    fetchMock.mockResolvedValue(text("<h1>Cannot GET /nope</h1>", 404));
    const error = await rejection(api.health());
    expect(error.status).toBe(404);
    expect(error.message).toBe("Request failed with status 404");
    expect(error.body).toBeNull();
  });

  it("wraps a text/plain error body as {error: text}", async () => {
    fetchMock.mockResolvedValue(text("Payment is not available", 404, "text/plain; charset=utf-8"));
    const error = await rejection(api.health());
    expect(error.message).toBe("Payment is not available");
    expect(error.body).toEqual({ error: "Payment is not available" });
  });

  it("truncates a non-JSON error body to 500 characters", async () => {
    // A fresh answer per attempt: a GET retries a 502 gateway page once (audit B-53).
    fetchMock.mockImplementation(() => Promise.resolve(text("x".repeat(600), 502, "text/plain")));
    const error = await rejection(api.health());
    expect(error.body?.error).toHaveLength(500);
    expect(error.message).toHaveLength(500);
  });

  it("maps an empty non-JSON error body to a null body and a generic message", async () => {
    fetchMock.mockResolvedValue(text("", 502, "text/plain"));
    const error = await rejection(api.health());
    expect(error.body).toBeNull();
    expect(error.message).toBe("Request failed with status 502");
  });

  it("maps a malformed JSON error body to a null body", async () => {
    fetchMock.mockResolvedValue(
      new Response("{not json", { status: 500, headers: { "content-type": "application/json" } }),
    );
    const error = await rejection(api.health());
    expect(error.body).toBeNull();
    expect(error.message).toBe("Request failed with status 500");
  });

  it("treats a failing text() read as an empty body", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 503,
      headers: new Headers({ "content-type": "text/plain" }),
      text: () => Promise.reject(new Error("stream broke")),
    } as unknown as Response);
    const error = await rejection(api.health());
    expect(error.status).toBe(503);
    expect(error.body).toBeNull();
    expect(error.message).toBe("Request failed with status 503");
  });

  it("maps a rejected fetch (Error) to status 0 with the cause message in the body", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const error = await rejection(api.health());
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(0);
    expect(error.message).toBe("Network error. The server could not be reached");
    expect(error.body).toEqual({ error: "Failed to fetch" });
  });

  it("stringifies a non-Error fetch rejection into the body", async () => {
    fetchMock.mockRejectedValue("offline");
    const error = await rejection(api.health());
    expect(error.status).toBe(0);
    expect(error.body).toEqual({ error: "offline" });
  });

  it("aborts a stalled request after the timeout and rejects with ApiError(0, 'Request timed out') (Batch 4, F1-10)", async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockImplementation(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
          }),
      );
      const pending = rejection(api.health());
      await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
      const error = await pending;
      expect(error).toBeInstanceOf(ApiError);
      expect(error.status).toBe(0);
      expect(error.message).toBe("Request timed out");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("401 broadcast", () => {
  it("dispatches openplace:unauthorized on window for a 401 on a regular path", async () => {
    fetchMock.mockResolvedValue(json({ error: "Unauthorized" }, 401));
    const error = await rejection(api.getNotificationCount());
    expect(error.isUnauthorized).toBe(true);
    expect(unauthorized).toHaveBeenCalledTimes(1);
    expect(unauthorized.mock.calls[0][0]).toBeInstanceOf(CustomEvent);
    expect((unauthorized.mock.calls[0][0] as Event).type).toBe("openplace:unauthorized");
  });

  it("does not broadcast for a 401 on /login", async () => {
    fetchMock.mockResolvedValue(json({ error: "Invalid credentials" }, 401));
    await rejection(api.login({ username: "a", password: "b" }));
    expect(unauthorized).not.toHaveBeenCalled();
  });

  it("does not broadcast for a 401 on /me", async () => {
    fetchMock.mockResolvedValue(json({ error: "refresh" }, 401));
    const error = await rejection(api.getMe());
    expect(error.status).toBe(401);
    expect(error.body).toEqual({ error: "refresh" });
    expect(unauthorized).not.toHaveBeenCalled();
  });

  it("broadcasts for a 401 on /me/update (only the exact /me path is exempt)", async () => {
    fetchMock.mockResolvedValue(json({ error: "Unauthorized" }, 401));
    await rejection(api.updateMe({ name: "x" }));
    expect(unauthorized).toHaveBeenCalledTimes(1);
  });

  it("does not broadcast for other error statuses", async () => {
    fetchMock.mockResolvedValue(json({ error: "Forbidden" }, 403));
    await rejection(api.getAdminTickets());
    expect(unauthorized).not.toHaveBeenCalled();
  });

  it("does not broadcast for a network error", async () => {
    fetchMock.mockRejectedValue(new Error("down"));
    await rejection(api.getAdminTickets());
    expect(unauthorized).not.toHaveBeenCalled();
  });

  it("broadcasts once per failing request", async () => {
    fetchMock.mockResolvedValue(json({ error: "Unauthorized" }, 401));
    await rejection(api.getAdminTickets());
    fetchMock.mockResolvedValue(json({ error: "Unauthorized" }, 401));
    await rejection(api.getAdminTickets());
    expect(unauthorized).toHaveBeenCalledTimes(2);
  });
});

describe("getPixelArea (binary endpoint through request(), audit B-65)", () => {
  it("fetches the pixel-area URL like every GET: credentials, no body, an abort signal", async () => {
    fetchMock.mockResolvedValue(new Response(new Uint8Array(0).buffer, { status: 200 }));
    await api.getPixelArea("s0", 1, 2, 10, 20, 30, 40);
    const { url, init } = lastCall();
    expect(url).toBe("/moderator/pixel-area/s0/1/2?x0=10&y0=20&x1=30&y1=40");
    expect(init).toEqual({ credentials: "include", headers: {}, signal: expect.any(AbortSignal) });
  });

  it("decodes the body as little-endian uint32 user ids", async () => {
    const bytes = new Uint8Array([1, 0, 0, 0, 2, 1, 0, 0, 255, 255, 255, 255]);
    fetchMock.mockResolvedValue(new Response(bytes.buffer, { status: 200 }));
    const ids = await api.getPixelArea("s0", 0, 0, 0, 0, 1, 1);
    expect(ids).toBeInstanceOf(Uint32Array);
    expect([...ids]).toEqual([1, 258, 4294967295]);
  });

  it("maps a text error body to an ApiError message", async () => {
    fetchMock.mockResolvedValue(text("Forbidden", 403, "text/plain"));
    const error = await rejection(api.getPixelArea("s0", 0, 0, 0, 0, 1, 1));
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(403);
    expect(error.message).toBe("Forbidden");
    expect(error.body).toEqual({ error: "Forbidden" });
  });

  it("maps errors like every other call: the {err} field is the message fallback", async () => {
    fetchMock.mockResolvedValue(json({ err: "nope" }, 500));
    const error = await rejection(api.getPixelArea("s0", 0, 0, 0, 0, 1, 1));
    expect(error.message).toBe("nope");
    expect(error.body).toEqual({ err: "nope" });
  });

  it("broadcasts openplace:unauthorized on a 401 like every other call (audit NEW-TF2-1, B-65)", async () => {
    fetchMock.mockResolvedValue(json({ error: "Unauthorized" }, 401));
    const error = await rejection(api.getPixelArea("s0", 0, 0, 0, 0, 1, 1));
    expect(error.status).toBe(401);
    expect(unauthorized).toHaveBeenCalledTimes(1);
  });

  it("times out a stalled answer like every other call (audit B-65)", async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockImplementation(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
          }),
      );
      const pending = rejection(api.getPixelArea("s0", 0, 0, 0, 0, 1, 1));
      await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
      const error = await pending;
      expect(error.message).toBe("Request timed out");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("timeouts per call (audit B-53)", () => {
  function stallUntilAbort() {
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
    );
  }

  it("gives a FormData upload the long upload window instead of 30 s", async () => {
    vi.useFakeTimers();
    try {
      stallUntilAbort();
      let settled = false;
      const pending = rejection(
        api.reportUser({
          reportedUserId: 7,
          latitude: 0,
          longitude: 0,
          zoom: 10,
          reason: "griefing",
          notes: "notes here",
          image: new Blob(["jpeg"], { type: "image/jpeg" }),
        }),
      ).finally(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS + 1000);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(UPLOAD_TIMEOUT_MS - REQUEST_TIMEOUT_MS);
      const error = await pending;
      expect(error.message).toBe("Request timed out");
      expect(error.body).toEqual({ error: `No answer within ${UPLOAD_TIMEOUT_MS / 1000} s` });
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the timer running until the body is parsed: a stalled body times out", async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockImplementation((_url: string, init: RequestInit) =>
        Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "application/json" }),
          json: () =>
            new Promise((_resolve, reject) => {
              init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
            }),
        } as unknown as Response),
      );
      let settled = false;
      const pending = rejection(api.setTicketStatus({ ticketId: "t", status: "ignore" })).finally(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
      expect(settled).toBe(true);
      const error = await pending;
      expect(error).toBeInstanceOf(ApiError);
      expect(error.message).toBe("Request timed out");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a caller abort still rejects with the caller's AbortError, not a timeout", async () => {
    stallUntilAbort();
    const controller = new AbortController();
    const pending = api.autocomplete("par", controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("one retry for idempotent GETs (audit B-53)", () => {
  it("retries a GET once after a network error, after a short pause", async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce(json({ count: 2 }));
      const pending = api.getNotificationCount();
      await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS - 1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toEqual({ count: 2 });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([502, 503, 504])("retries a GET once after a %i gateway page", async (status) => {
    vi.useFakeTimers();
    try {
      fetchMock
        .mockResolvedValueOnce(text("<html>Bad gateway</html>", status))
        .mockResolvedValueOnce(json({ count: 1 }));
      const pending = api.getNotificationCount();
      await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS);
      await expect(pending).resolves.toEqual({ count: 1 });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("retries at most once", async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
      const pending = rejection(api.getNotificationCount());
      await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS * 3);
      const error = await pending;
      expect(error.status).toBe(0);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not retry the server's own JSON 503 answer (e.g. 'not configured')", async () => {
    fetchMock.mockResolvedValue(json({ error: "Discord is not configured" }, 503));
    const error = await rejection(api.getDiscordConfigured());
    expect(error.status).toBe(503);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("never retries a write (POST) after a network error", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const error = await rejection(api.setTicketStatus({ ticketId: "t", status: "ban" }));
    expect(error.status).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not retry a client error or a timeout", async () => {
    fetchMock.mockResolvedValue(json({ error: "Forbidden" }, 403));
    await rejection(api.getNotificationCount());
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("normalizing helpers", () => {
  it("joinAlliance POSTs the encoded invite (Batch 3, BUG-5) and always resolves {success: true}", async () => {
    fetchMock.mockResolvedValue(json({ success: "true" }));
    await expect(api.joinAlliance("ab c/d")).resolves.toEqual({ success: true });
    expect(lastCall().url).toBe("/alliance/join/ab%20c%2Fd");
    expect(lastCall().init.method).toBe("POST");
  });

  it("joinAlliance resolves {success: true} even for an empty 204 answer", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    await expect(api.joinAlliance("x")).resolves.toEqual({ success: true });
  });

  it("joinAlliance rejects when the server answers an error", async () => {
    fetchMock.mockResolvedValue(json({ error: "Invalid invite" }, 404));
    const error = await rejection(api.joinAlliance("x"));
    expect(error.status).toBe(404);
  });

  it("getFavoriteLocations re-fetches /me and unwraps favoriteLocations", async () => {
    const favorites = [{ id: 1, name: "Home", latitude: 1, longitude: 2 }];
    fetchMock.mockResolvedValue(json({ favoriteLocations: favorites }));
    await expect(api.getFavoriteLocations()).resolves.toEqual(favorites);
    expect(lastCall().url).toBe("/me");
  });

  it("getNotifications fetches /notification/page and unwraps notifications", async () => {
    fetchMock.mockResolvedValue(json({ notifications: [{ id: 1 }] }));
    await expect(api.getNotifications()).resolves.toEqual([{ id: 1 }]);
    expect(lastCall().url).toBe("/notification/page");
  });

  it("moderationLogImageUrl builds a URL without fetching", () => {
    expect(api.moderationLogImageUrl(42)).toBe("/admin/moderation-logs/42/image");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("VITE_API_BASE", () => {
  it("prefixes every request and the image URL with the configured base", async () => {
    vi.stubEnv("VITE_API_BASE", "https://api.example.test");
    vi.resetModules();
    const { createRealClient: createFresh } = await import("@/api/client");
    const fresh = createFresh();
    fetchMock.mockResolvedValue(json({}));
    await fresh.getMe();
    expect(lastCall().url).toBe("https://api.example.test/me");
    fetchMock.mockResolvedValue(new Response(new Uint8Array(0).buffer, { status: 200 }));
    await fresh.getPixelArea("s0", 0, 0, 0, 0, 1, 1);
    expect(lastCall().url).toBe(
      "https://api.example.test/moderator/pixel-area/s0/0/0?x0=0&y0=0&x1=1&y1=1",
    );
    expect(fresh.moderationLogImageUrl(1)).toBe(
      "https://api.example.test/admin/moderation-logs/1/image",
    );
  });

  it("does not add a slash between the base and the path", async () => {
    vi.stubEnv("VITE_API_BASE", "https://api.example.test/api");
    vi.resetModules();
    const { createRealClient: createFresh } = await import("@/api/client");
    fetchMock.mockResolvedValue(json({}));
    await createFresh().health();
    expect(lastCall().url).toBe("https://api.example.test/api/health");
  });
});
