/**
 * Real HTTP client for the openplace backend.
 * - Cookie session only: every request sends `credentials: "include"`.
 * - JSON in/out. The server also accepts text/plain JSON bodies; we always
 *   send proper application/json.
 * - Errors are thrown as typed ApiError with the HTTP status and parsed body.
 * - Base URL: API_BASE (api/base.ts, from VITE_API_BASE; default "" = same
 *   origin). The backend strips a leading `/api`, so no prefix handling is needed.
 */
import { translate } from "@/i18n";
import { deflateGrid } from "@/game/event-template";
import { API_BASE } from "./base";
import { pastEventUrls, pastPageUrls, pollListUrls } from "./events-extra-urls";
import type { EventPollList, PastGameEventDetail } from "./types-events-extra";
import type { OpenplaceApi } from "./interface";
import {
  ApiError,
  type ApiErrorBody,
  type LeaderboardMode,
  type PaintRequest,
  type ReportUserRequest,
  type Season,
  type UpdateMeRequest,
} from "./types";

/** A stalled request is aborted after this long (audit F1-10). */
export const REQUEST_TIMEOUT_MS = 30_000;
/**
 * Multipart uploads (report evidence up to 10 MB, profile pictures) get a
 * longer window: 10 MB at 1 Mbit/s takes about 80 s (audit B-53).
 */
export const UPLOAD_TIMEOUT_MS = 120_000;
/** Pause before the one retry of a GET after a network or gateway failure (audit B-53). */
export const RETRY_DELAY_MS = 500;
/** Gateway answers worth one retry of a GET (audit B-53). */
const GATEWAY_STATUSES: ReadonlySet<number> = new Set([502, 503, 504]);

interface RequestOptions extends RequestInit {
  /** Per-call timeout; defaults to UPLOAD_TIMEOUT_MS for FormData bodies, else REQUEST_TIMEOUT_MS. */
  timeoutMs?: number;
  /** How to read a 2xx body: JSON (default) or raw bytes for binary endpoints (audit B-65). */
  responseType?: "json" | "arrayBuffer";
}

/**
 * Appends the defined, non-empty values as a query string (audit S7, S-16):
 * every query string of the client goes through here, so every value is
 * encoded. `undefined` and "" are left out.
 */
function withQuery(path: string, filters: object): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== "") params.set(key, String(value));
  }
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

function contentType(res: Response): string {
  return res.headers.get("content-type") ?? "";
}

async function parseErrorBody(res: Response): Promise<ApiErrorBody | null> {
  if (!contentType(res).includes("application/json")) {
    // A plain-text answer (e.g. an Express status text) is a readable
    // message. An HTML page (the SPA 404 page, a Cloudflare challenge) never
    // becomes UI text: the caller gets the generic status message (audit B-47).
    if (!contentType(res).includes("text/plain")) return null;
    const text = await res.text().catch(() => "");
    return text ? { error: text.slice(0, 500) } : null;
  }
  try {
    return (await res.json()) as ApiErrorBody;
  } catch {
    return null;
  }
}

/** Errors that earn a GET its one retry: network failures and gateway pages (audit B-53). */
const retryable = new WeakSet<ApiError>();

function timeoutError(timeoutMs: number): ApiError {
  return new ApiError(0, translate("request.timedOut"), {
    error: translate("request.noAnswer", { seconds: timeoutMs / 1000 }),
  });
}

async function readResponse<T>(
  res: Response,
  path: string,
  responseType: RequestOptions["responseType"],
): Promise<T> {
  if (!res.ok) {
    const body = await parseErrorBody(res);
    const message = body?.error ?? body?.err ?? translate("request.failedStatus", { status: res.status });
    // A 401 on any non-login call means the cookie session is gone (expired,
    // revoked, or logged out in another tab). Broadcast it so the auth store
    // can flip to signed-out and route guards can redirect — pages must never
    // sit on a generic error card because of a stale session.
    if (res.status === 401 && path !== "/login" && path !== "/me") {
      window.dispatchEvent(new CustomEvent("openplace:unauthorized"));
    }
    const error = new ApiError(res.status, message, body);
    // Only a proxy's error page is retried; a JSON 503 is the server's own
    // answer (e.g. "not configured") and would only repeat.
    if (GATEWAY_STATUSES.has(res.status) && !contentType(res).includes("application/json")) {
      retryable.add(error);
    }
    throw error;
  }
  if (responseType === "arrayBuffer") return (await res.arrayBuffer()) as T;
  if (res.status === 204) return undefined as T;
  // Every API route answers JSON. A 2xx HTML page is the SPA fallback for a
  // route this backend does not have: never report that as a success
  // (audit B-47).
  if (!contentType(res).includes("application/json")) {
    throw new ApiError(res.status, translate("request.unexpected"));
  }
  return (await res.json()) as T;
}

/** One attempt. The timer covers the answer AND its body (audit B-53). */
async function send<T>(path: string, options: RequestOptions): Promise<T> {
  const { timeoutMs: requestedTimeout, responseType = "json", ...init } = options;
  const timeoutMs =
    requestedTimeout ?? (init.body instanceof FormData ? UPLOAD_TIMEOUT_MS : REQUEST_TIMEOUT_MS);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const callerSignal = init.signal;
  const onCallerAbort = () => controller.abort();
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort();
    else callerSignal.addEventListener("abort", onCallerAbort, { once: true });
  }
  try {
    let res: Response;
    try {
      res = await fetch(`${API_BASE}${path}`, {
        credentials: "include",
        ...init,
        signal: controller.signal,
        headers: {
          ...(init.body != null && !(init.body instanceof FormData)
            ? { "content-type": "application/json" }
            : {}),
          ...init.headers,
        },
      });
    } catch (cause) {
      if (controller.signal.aborted) {
        if (callerSignal?.aborted) throw cause;
        throw timeoutError(timeoutMs);
      }
      const error = new ApiError(0, translate("request.network"), {
        error: cause instanceof Error ? cause.message : String(cause),
      });
      retryable.add(error);
      throw error;
    }
    try {
      return await readResponse<T>(res, path, responseType);
    } catch (cause) {
      // A body that stalls past the timer (or a caller abort) ends here.
      if (!(cause instanceof ApiError) && controller.signal.aborted) {
        if (callerSignal?.aborted) throw cause;
        throw timeoutError(timeoutMs);
      }
      throw cause;
    }
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener("abort", onCallerAbort);
  }
}

/**
 * The shared request core: JSON by default, and one retry for a GET (an
 * idempotent call) after a network error or a gateway page (audit B-53).
 */
async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const isGet = (options.method ?? "GET").toUpperCase() === "GET";
  try {
    return await send<T>(path, options);
  } catch (error) {
    if (!isGet || !(error instanceof ApiError) || !retryable.has(error)) throw error;
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    if (options.signal?.aborted) throw error;
    return send<T>(path, options);
  }
}

function get<T>(path: string, options?: RequestOptions): Promise<T> {
  return request<T>(path, options);
}

function post<T>(path: string, body?: unknown): Promise<T> {
  return request<T>(path, {
    method: "POST",
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function del<T>(path: string, body?: unknown): Promise<T> {
  return request<T>(path, {
    method: "DELETE",
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function reportFormData(req: ReportUserRequest): FormData {
  const form = new FormData();
  form.set("reportedUserId", String(req.reportedUserId));
  form.set("latitude", String(req.latitude));
  form.set("longitude", String(req.longitude));
  form.set("zoom", String(req.zoom));
  form.set("reason", req.reason);
  form.set("notes", req.notes);
  form.set("image", req.image);
  return form;
}

export function createRealClient(): OpenplaceApi {
  return {
    /* Auth */
    login: (req) => post("/login", req),
    register: (req) => post("/register", req),
    verifyRecoveryCode: (userId, code) =>
      post("/admin/users/verify-recovery-code", { userId, code }),
    logout: () => post("/auth/logout"),

    /* Anti-bot */
    getPalette: () => get("/palette"),
    addPaletteColor: (input) => post("/owner/palette", input),
    updatePaletteColor: (id, patch) => request(`/owner/palette/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),

    getSiteConfig: () => get("/site/config"),
    getAntibotConfig: () => get("/antibot/config"),
    getPaintTicket: () => get("/antibot/ticket"),
    verifyHuman: (token) => post("/antibot/verify", { token }),
    getBotFlags: (status, page) => get(withQuery("/moderator/bot-flags", { status, page })),
    getBotFlagCount: () => get("/moderator/bot-flags/count"),
    resolveBotFlag: (id, status, note, record) =>
      post(`/moderator/bot-flags/${id}/resolve`, { status, note, ...(record ? { record } : {}) }),
    requestPasswordReset: (req) => post("/auth/request-password-reset", req),
    resetPassword: (req) => post("/auth/reset-password", req),

    /* /me */
    // Never a kept copy: a tab the browser restores would show an old charge count.
    getMe: () => get("/me", { cache: "no-store" }),
    updateMe: (req: UpdateMeRequest) => post("/me/update", req),
    getProfilePictures: () => get("/me/profile-pictures"),
    uploadProfilePicture: (image) => {
      const form = new FormData();
      form.set("image", image);
      return request("/me/profile-picture", { method: "POST", body: form });
    },
    changeProfilePicture: (pictureId) =>
      post("/me/profile-picture/change", pictureId == null ? {} : { pictureId }),
    deleteAllSessions: () => del("/me/sessions"),
    setMyEmail: (email) => post("/me/email", { email }),
    unlinkMyEmail: () => post("/me/email/unlink"),
    verifyEmail: (token) => post("/me/email/verify", { token }),
    resendEmailVerification: () => post("/me/email/resend-verification"),
    setAdminUserEmail: (userId, email) => post("/admin/users/set-email", { userId, email }),

    /* Site events */
    getActiveGameEvents: () => get("/event/active"),
    getAdminGameEvents: () => get("/admin/game-events"),
    createGameEvent: (req) => post("/admin/game-events", req),
    editGameEvent: (id, changes) => post(`/admin/game-events/${id}/edit`, changes),
    endGameEvent: (id, options) => post(`/admin/game-events/${id}/end`, options),
    getMyGameEvents: () => get("/event/mine"),
    joinGameEvent: (id) => post(`/event/${id}/join`),
    uploadGameEventTarget: async (uploadId, stop, tileX, tileY, grid) =>
      request(`/admin/game-events/targets?uploadId=${uploadId}&stop=${stop}&tileX=${tileX}&tileY=${tileY}`, {
        method: "POST",
        body: (await deflateGrid(grid)) as BodyInit,
        headers: { "content-type": "application/octet-stream" },
        timeoutMs: UPLOAD_TIMEOUT_MS,
      }),
    getGameEventTemplateImage: async (id, stop, tileX, tileY) => `${API_BASE}/event/${id}/template/${stop}/${tileX}/${tileY}`,
    // The session cookie goes with the image request (same site); the time makes every refresh a new request.
    getBlindOwnImage: async (id) => `${API_BASE}/event/${id}/blind/mine.png?t=${Date.now()}`,
    /* Events extra (group B); the server's picture and video paths get the API base (events-extra-urls.ts). */
    getEventHistory: async (before, limit) => pastPageUrls(await get(withQuery("/event/history", { before, limit }))),
    getEventHistoryDetail: async (id) => pastEventUrls(await get<PastGameEventDetail>(`/event/history/${id}`)),
    getEventLeaderboard: (id) => get(`/event/${id}/leaderboard`),
    deleteGameEvent: (id) => post(`/admin/game-events/${id}/delete`),
    getEventPolls: async () => pollListUrls(await get<EventPollList>("/event/polls")),
    voteEventPoll: (pollId, optionId) => post(`/event/polls/${pollId}/vote`, { optionId }),
    getAdminEventPolls: async () => pollListUrls(await get("/admin/event-polls")),
    uploadEventPollImage: (file) =>
      request("/admin/event-polls/images", { method: "POST", body: file, headers: { "content-type": "image/png" }, timeoutMs: UPLOAD_TIMEOUT_MS }),
    createEventPoll: (req) => post("/admin/event-polls", req),
    closeEventPoll: (pollId) => post(`/admin/event-polls/${pollId}/close`),
    deleteEventPoll: (pollId) => post(`/admin/event-polls/${pollId}/delete`),
    exportMyData: (password) => post("/me/export", { password }),
    addKnownIssue: (title) => post("/admin/known-issues", { title }),
    removeKnownIssue: (id) => post(`/admin/known-issues/${id}/remove`, {}),
    deleteMe: (confirmText, password) => del("/me", { confirmText, password }),
    changeUsername: (username, password) => post("/me/username", { username, password }),
    changePassword: (currentPassword, newPassword) => post("/me/password", { currentPassword, newPassword }),

    /* Pixel / map */
    getRandomTile: (season: Season) => get(`/${season}/tile/random`),
    getPixelInfo: (season, tileX, tileY, x, y) =>
      get(withQuery(`/${season}/pixel/${tileX}/${tileY}`, { x, y })),
    batchPreviewUrl: (batchId) => `${API_BASE}${withQuery("/moderator/pixels/batch-preview", { batchId })}`,
    getRegionAt: (season, tileX, tileY, x, y) =>
      get(withQuery(`/${season}/region/${tileX}/${tileY}`, { x, y })),
    paint: (season, tileX, tileY, req: PaintRequest, options) =>
      request(`/${season}/pixel/${tileX}/${tileY}`, {
        method: "POST",
        body: JSON.stringify(req),
        headers: {
          ...(options?.commitId ? { "x-paint-commit": options.commitId } : {}),
          ...(options?.ticket ? { "x-paint-ticket": options.ticket } : {}),
        },
      }),

    /* Store & flags */
    purchase: (req) => post("/purchase", req),
    equipFlag: (id) => post(`/flag/equip/${id}`),
    createCheckoutSession: (droplets) =>
      post("/payment/create-checkout-session", { droplets }),
    getMyPurchases: () => get("/me/purchases"),

    /* Alliance */
    getMyAlliance: () => get("/alliance"),
    createAlliance: (name) => post("/alliance", { name }),
    updateAllianceDescription: (description) =>
      post("/alliance/update-description", { description }),
    renameMyAlliance: (name) => post("/alliance/rename", { name }),
    getAllianceInvites: () => get("/alliance/invites"),
    joinAlliance: async (invite) => {
      // Server quirk: 200 {"success":"true"} (string) — normalize to boolean.
      // POST since Batch 3 (audit BUG-5): the GET form stays for legacy clients.
      await post(`/alliance/join/${encodeURIComponent(invite)}`);
      return { success: true };
    },
    updateAllianceHeadquarters: (latitude, longitude) =>
      post("/alliance/update-headquarters", { latitude, longitude }),
    getAllianceMembers: (page) => get(`/alliance/members/${page}`),
    getAllianceBannedMembers: (page) => get(`/alliance/members/banned/${page}`),
    leaveAlliance: () => post("/alliance/leave"),
    giveAllianceAdmin: (promotedUserId) => post("/alliance/give-admin", { promotedUserId }),
    banAllianceMember: (bannedUserId) => post("/alliance/ban", { bannedUserId }),
    unbanAllianceMember: (unbannedUserId) => post("/alliance/unban", { unbannedUserId }),
    getAllianceLeaderboard: (mode: LeaderboardMode) => get(`/alliance/leaderboard/${mode}`),
    getAllianceTemplate: () => get("/alliance/template"),
    getAllianceTemplateImage: async (template) => {
      const bytes = new Uint8Array(
        await request<ArrayBuffer>(`/alliance/template/image?h=${template.imageHash}`, { responseType: "arrayBuffer" }),
      );
      let binary = "";
      for (let i = 0; i < bytes.length; i += 16384) binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
      return `data:${template.imageMime};base64,${btoa(binary)}`;
    },
    setAllianceTemplate: (templateId) => request("/alliance/template", { method: "PUT", body: JSON.stringify({ templateId }) }),
    removeAllianceTemplate: () => request("/alliance/template", { method: "DELETE" }),
    donateToAllianceTreasury: (amount) => post("/alliance/treasury/donate", { amount }),
    getAllianceTreasury: () => get("/alliance/treasury"),
    getAllianceProgress: () => get("/alliance/progress"),
    claimAllianceReward: (key) => post("/alliance/progress/claim", { key }),
    setAllianceImage: (kind, image) => request(`/alliance/${kind}`, { method: "PUT", body: JSON.stringify({ image }) }),
    removeAllianceImage: (kind) => request(`/alliance/${kind}`, { method: "DELETE" }),
    allianceImageUrl: (hash) => `${API_BASE}/alliance/image/${encodeURIComponent(hash)}`,
    showAllianceHeadquarters: () => post("/alliance/hq/show"),
    hideAllianceHeadquarters: () => post("/alliance/hq/hide"),
    getAllianceHqs: () => get("/alliances/hq"),
    /* Alliance social (group A) */
    getAllianceChat: (before) => get(before == null ? "/alliance/chat" : `/alliance/chat?before=${before}`),
    postAllianceChat: (body) => post("/alliance/chat", { body }),
    deleteAllianceChatMessage: (id) => del(`/alliance/chat/${id}`),
    reportAllianceChatMessage: (id, report) => post(`/alliance/chat/${id}/report`, report),
    getAllianceActivity: (before) => get(before == null ? "/alliance/activity" : `/alliance/activity?before=${before}`),
    getAllianceContributions: (sort) => get(`/alliance/contributions?sort=${sort}`),
    getAllianceInvite: () => get("/alliance/invite"),
    updateAllianceInvite: (limits) => request("/alliance/invite", { method: "PUT", body: JSON.stringify(limits) }),
    regenerateAllianceInvite: (limits) => post("/alliance/invite/regenerate", limits),
    getAllianceJoinRequests: () => get("/alliance/requests"),
    approveAllianceJoinRequest: (userId) => post("/alliance/requests/approve", { userId }),
    declineAllianceJoinRequest: (userId) => post("/alliance/requests/decline", { userId }),
    setAllianceAcceptRequests: (acceptRequests) =>
      request("/alliance/requests/settings", { method: "PUT", body: JSON.stringify({ acceptRequests }) }),
    getMyAllianceJoinRequests: () => get("/alliance/requests/mine"),
    requestToJoinAlliance: (allianceId, message) => post(`/alliances/${allianceId}/requests`, message ? { message } : {}),
    withdrawAllianceJoinRequest: (allianceId) => del(`/alliances/${allianceId}/requests`),
    getAllianceTemplatePlacement: () => get("/alliance/template/placement"),
    setAllianceTemplateHidden: (hidden) => request("/alliance/template/hidden", { method: "PUT", body: JSON.stringify({ hidden }) }),
    getPublicAlliance: (id) => get(`/alliances/${id}`),

    /* Favorites */
    addFavoriteLocation: (req) => post("/favorite-location", req),
    deleteFavoriteLocation: (id) => post("/favorite-location/delete", { id }),
    renameFavoriteLocation: (id, name) => post("/favorite-location/rename", { id, name }),

    /* Account templates */
    getTemplates: () => get("/me/templates"),
    getTemplateImage: async (template) => {
      const bytes = new Uint8Array(
        await request<ArrayBuffer>(`/me/templates/${template.id}/image?h=${template.imageHash}`, { responseType: "arrayBuffer" }),
      );
      let binary = "";
      for (let i = 0; i < bytes.length; i += 16384) binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
      return `data:${template.imageMime};base64,${btoa(binary)}`;
    },
    createTemplate: (req) => post("/me/templates", req),
    updateTemplate: (id, req) => request(`/me/templates/${id}`, { method: "PUT", body: JSON.stringify(req) }),
    deleteTemplate: (id) => request(`/me/templates/${id}`, { method: "DELETE" }),

    /* Template gallery and favourite folders (group C) */
    getGallery: (query = {}) => get(withQuery("/gallery", query)),
    getMyGallery: () => get("/gallery/mine"),
    galleryImageUrl: (entry, kind) => `${API_BASE}/gallery/${entry.id}/${kind}.png?h=${encodeURIComponent(entry.imageHash)}`,
    publishGalleryTemplate: (req) => post("/gallery", req),
    importGalleryTemplate: (id) => post(`/gallery/${id}/import`),
    reportGalleryTemplate: (id, notes) => post(`/gallery/${id}/report`, notes ? { notes } : {}),
    deleteGalleryTemplate: (id) => request(`/gallery/${id}`, { method: "DELETE" }),
    createFavoriteFolder: (name) => post("/favorite-folder", { name }),
    renameFavoriteFolder: (id, name) => post("/favorite-folder/rename", { id, name }),
    deleteFavoriteFolder: (id) => post("/favorite-folder/delete", { id }),
    reorderFavoriteFolders: (ids) => post("/favorite-folder/reorder", { ids }),
    moveFavoriteLocation: (id, folderId) => post("/favorite-location/move", { id, folderId }),

    /* Leaderboards */
    getRegionLeaderboard: (mode, country = 0, limit = 50) =>
      get(withQuery(`/leaderboard/region/${mode}/${country}`, { limit })),
    getCountryLeaderboard: (mode) => get(`/leaderboard/country/${mode}`),
    getPlayerLeaderboard: (mode) => get(`/leaderboard/player/${mode}`),
    getAllianceLeaderboardTop: (mode) => get(`/leaderboard/alliance/${mode}`),
    getRegionPlayersLeaderboard: (city, mode) =>
      get(`/leaderboard/region/players/${city}/${mode}`),
    getRegionAlliancesLeaderboard: (city, mode) =>
      get(`/leaderboard/region/alliances/${city}/${mode}`),
    getRegionClaim: (city) => get(`/alliances/region/${city}`),
    getTopAlliances: () => get("/alliance-levels/top"),

    getRegionPoints: () => get("/region/points"),
    getActivityHeatmap: (window) => get(withQuery("/heatmap", { window })),
    getGriefHeatmap: () => get("/moderator/grief-heatmap"),
    getArchiveSnapshots: () => get("/archive/snapshots"),
    getStatusSummary: () => get("/status/summary"),
    getMaintenance: () => get("/maintenance"),
    setMaintenance: (req) => post("/admin/maintenance", req),

    /* Notifications */
    getNotificationCount: () => get("/notification/count"),
    getNotificationPage: () => get("/notification/page"),
    markNotificationsRead: (notificationIds) =>
      post("/notification/mark-read", { notificationIds }),
    markAllNotificationsRead: () => post("/notification/mark-read/all"),
    deleteAllNotifications: () => post("/notification/delete/all"),
    deleteNotifications: (notificationIds) => post("/notification/delete", { notificationIds }),

    /* Reports */
    reportUser: (req) =>
      request("/report-user", { method: "POST", body: reportFormData(req) }),
    adminBanUser: (req) =>
      request("/admin/ban-user", { method: "POST", body: reportFormData(req) }),
    moderatorTimeoutUser: (req) =>
      request("/moderator/timeout-user", { method: "POST", body: reportFormData(req) }),

    /* Moderator */
    getModeratorTickets: (page = 1, limit = 20) =>
      get(withQuery("/moderator/tickets", { page, limit })),
    getModeratorUsers: (userIds) => post("/moderator/users", { userIds }),
    getModeratorUserTickets: (userId) => get(withQuery("/moderator/users/tickets", { userId })),
    getModeratorOpenTicketsCount: () => get("/moderator/open-tickets-count"),
    getModeratorSevereOpenTicketsCount: () => post("/moderator/severe-open-tickets-count"),
    assignNewModeratorTickets: () => post("/moderator/assign-new-tickets"),
    setTicketStatus: (req) => post("/moderator/set-ticket-status", req),
    countMyModeratorTickets: () => get("/moderator/count-my-tickets"),
    getTicketThread: (id) => get(`/moderator/tickets/${encodeURIComponent(id)}/thread`),
    sendTicketMessage: (id, req) => post(`/moderator/tickets/${encodeURIComponent(id)}/messages`, req),
    reopenTicket: (id) => post(`/moderator/tickets/${encodeURIComponent(id)}/reopen`, {}),
    getTicketTranscript: (id) => get(`/moderator/tickets/${encodeURIComponent(id)}/transcript`),
    getUserReports: (userId) => get(`/moderator/users/${userId}/reports`),
    getDiscordTicketCount: () => get("/moderator/discord-tickets/count"),
    getRelatedReports: (id) => get(`/moderator/tickets/${encodeURIComponent(id)}/related`),
    searchTickets: (q) => get(withQuery("/moderator/ticket-search", { q })),
    getDiscordTickets: (status, page, ticket) => get(withQuery("/moderator/discord-tickets", { status, page, ticket })),
    getDiscordTicket: (id) => get(`/moderator/discord-tickets/${id}`),
    replyToDiscordTicket: (id, { body, note, pictures = [] }) => {
      const path = `/moderator/discord-tickets/${id}/messages`;
      if (pictures.length === 0) return post(path, { body, ...(note ? { note } : {}) });
      const form = new FormData();
      form.set("body", body);
      if (note) form.set("note", "true");
      for (const picture of pictures) form.append("pictures", picture);
      return request(path, { method: "POST", body: form });
    },
    discordFileUrl: (key) => `${API_BASE}/moderator/discord-files/${encodeURIComponent(key)}`,
    getDiscordTranscript: (id) => get(`/moderator/discord-tickets/${id}/transcript`),
    claimTicket: (id, claimed) => post(`/moderator/tickets/${encodeURIComponent(id)}/claim`, { claimed }),
    // Binary answer through the shared request core: timeout, 401
    // broadcast and error mapping like every other call (audit B-65).
    getPixelArea: async (season, tileX, tileY, x0, y0, x1, y1) =>
      new Uint32Array(
        await request<ArrayBuffer>(
          withQuery(`/moderator/pixel-area/${season}/${tileX}/${tileY}`, { x0, y0, x1, y1 }),
          { responseType: "arrayBuffer" },
        ),
      ),

    /* Admin */
    getAdminUser: (id) => get(withQuery("/admin/users", { id })),
    getAdminUserNotes: (userId) => get(withQuery("/admin/users/notes", { userId })),
    searchAdminUsers: (q) => get(withQuery("/admin/users/search", { q })),
    getSameIpAccounts: (userId) => get(withQuery("/admin/users/same-ip", { userId })),
    addAdminUserNote: (userId, note) => post("/admin/users/notes", { userId, note }),
    getAdminUserTickets: (id) => get(withQuery("/admin/users/tickets", { id })),
    getAdminUserPurchases: (userId) => get(withQuery("/admin/users/purchases", { userId })),
    setAdminUserDroplets: (userId, droplets) =>
      post("/admin/users/set-user-droplets", { userId, droplets }),
    setAdminUserVpnAllowed: (userId, allowed) => post("/admin/users/set-vpn-allowed", { userId, allowed }),
    setAdminUserRole: (userId, role) => post("/admin/users/set-role", { userId, role }),
    setAdminUserName: (userId, name) => post("/admin/users/set-name", { userId, name }),
    setAdminUserLoginName: (userId, name) => post("/admin/users/set-login-name", { userId, name }),
    renameAlliance: (allianceId, name) => post("/admin/alliances/rename", { allianceId, name }),
    banAllianceMembers: (allianceId, reason) =>
      post("/admin/alliances/ban-all", { allianceId, ...(reason ? { reason } : {}) }),
    setAllianceOwner: (allianceId, userId) =>
      post("/admin/alliances/set-owner", { allianceId, userId }),
    deleteAllianceImage: (allianceId, kind) => post("/admin/alliances/image-delete", { allianceId, kind }),
    getAdminTickets: () => get("/admin/tickets"),
    getAdminClosedTickets: (range) => get(withQuery("/admin/closed-tickets", range ?? {})),
    getAdminClosedReports: (range) => get(withQuery("/admin/closed-reports", range ?? {})),
    getAdminOpenTicketsCount: () => get("/admin/open-tickets-count"),
    getAdminSevereOpenTicketsCount: () => post("/admin/severe-open-tickets-count"),
    assignNewAdminTickets: () => post("/admin/assign-new-tickets"),
    countAllTickets: () => get("/admin/count-all-tickets"),
    countAllReports: () => get("/admin/count-all-reports"),
    getAdminActivity: () => get("/admin/stats/activity"),
    previewAreaRollback: (season, x0, y0, x1, y1, from, to, userId) =>
      post("/admin/pixels/rollback/preview", { season, x0, y0, x1, y1, from, to, ...(userId ? { userId } : {}) }),
    rollbackArea: (season, x0, y0, x1, y1, from, to, userId) =>
      post("/admin/pixels/rollback", { season, x0, y0, x1, y1, from, to, ...(userId ? { userId } : {}) }),
    previewTemplateRestore: (templateId) => post("/moderator/template-restore/preview", { templateId }),
    restoreFromTemplate: (templateId, confirmCount) =>
      post("/moderator/template-restore", { templateId, ...(confirmCount === undefined ? {} : { confirmCount }) }),
    fileRestoreRequest: (req) => post("/restore-requests", req),
    getRestoreRequestCount: () => get("/moderator/restore-requests/count"),
    getRestoreRequests: (status) => get(`/moderator/restore-requests?status=${status}`),
    restoreRequestImageUrl: (id) => `${API_BASE}/moderator/restore-requests/${id}/image`,
    previewRestoreRequest: (id) => post(`/moderator/restore-requests/${id}/preview`),
    runRestoreRequest: (id, confirmCount) => post(`/moderator/restore-requests/${id}/restore`, confirmCount === undefined ? {} : { confirmCount }),
    dismissRestoreRequest: (id) => post(`/moderator/restore-requests/${id}/dismiss`),
    getAdminAlliance: (id) => get(`/admin/alliances/${id}`),
    getAdminAllianceFull: (id) => get(`/admin/alliances/${id}/full`),
    searchAdminAlliances: (q) => get(withQuery("/admin/alliances/search", { q })),
    removeBan: (userId, opId) => post("/admin/remove-ban", { userId, ...(opId ? { opId } : {}) }),
    removeTimeout: (userId) => post("/admin/remove-timeout", { userId }),

    /* Appeals (routes/appeal.ts in the backend patch). */
    getMyAppealEligibility: () => get("/appeal/eligibility"),
    submitAppeal: (message) => post("/appeal", { message }),
    getMyAppeals: () => get("/appeal/mine"),
    getAppeals: (status) => get(withQuery("/appeal", { status })),
    getPendingAppealCount: () => get("/appeal/pending-count"),
    claimAppeals: (count) => post("/appeal/claim", { count }),
    resolveAppeal: (id, decision, reviewNote) =>
      post(`/appeal/${id}/resolve`, { decision, reviewNote }),

    /* Audit logs — FRONTEND EXTENSION (legacy /admin/logs). */
    getAuditLogs: (filters = {}) => get(withQuery("/admin/logs", filters)),

    /* Ban waves — FRONTEND EXTENSION (legacy /admin/ban-wave). */
    getBanWaves: () => get("/admin/ban-wave"),
    createBanWave: (userIds, reason) => post("/admin/ban-wave", { userIds, reason }),
    executeBanWave: (id) => post(`/admin/ban-wave/execute`, { id }),

    /* Discord */
    getDiscordConfigured: () => get("/discord/configured"),
    getDiscordAuthUrl: () => post("/discord/auth-url"),
    unlinkDiscord: () => post("/discord/unlink"),
    getDiscordBotLink: () => get("/discord/bot-link"),
    createDiscordLinkCode: () => post("/discord/bot-link/code"),
    setChargesFullDm: (enabled) => post("/me/charges-full-dm", { enabled }),
    setAutoBuy: (product) => post("/me/auto-buy", { product }),
    setRailButtons: (pinned) => post("/me/rail-buttons", { pinned }),

    /* Misc */
    health: () => get("/health"),
    autocomplete: (text, signal) =>
      request(withQuery("/v1/autocomplete", { text }), signal ? { signal } : {}),
    checkRobots: () => get("/checkrobots"),

    /* Convenience */
    getFavoriteLocations: async () => (await get<{ favoriteLocations: never[] }>("/me")).favoriteLocations,
    getNotifications: async () => (await get<{ notifications: never[] }>("/notification/page")).notifications,

    /* Pixel moderation (staff recycle bin — /moderator/pixels/*) */
    clearPixelArea: (season: Season, x0: number, y0: number, x1: number, y1: number, userIds?: number[]) =>
      post(`/moderator/pixels/clear-area`, { season, x0, y0, x1, y1, ...(userIds ? { userIds } : {}) }),
    getAreaPainters: (season: Season, x0: number, y0: number, x1: number, y1: number) =>
      post(`/moderator/pixels/area-painters`, { season, x0, y0, x1, y1 }),
    getAreaPixels: (season: Season, x0: number, y0: number, x1: number, y1: number, userIds: number[]) =>
      post(`/moderator/pixels/area-pixels`, { season, x0, y0, x1, y1, userIds }),
    browseTickets: (filters = {}) => get(withQuery("/moderator/tickets/browse", filters)),
    wipeUserPixels: (userId, opId) => post("/moderator/pixels/wipe-user", { userId, ...(opId ? { opId } : {}) }),
    getPixelDeletions: (userId) =>
      get(withQuery("/moderator/pixels/deletions", { userId: userId || undefined })),
    restorePixelBatch: (batchId, opId) => post("/moderator/pixels/restore", { batchId, ...(opId ? { opId } : {}) }),
    getPixelOpProgress: (opId) => get(withQuery("/moderator/pixels/progress", { opId })),
    getModerationLogs: (filters = {}) => get(withQuery("/admin/moderation-logs", filters)),
    moderationLogImageUrl: (id) => `${API_BASE}/admin/moderation-logs/${id}/image`,
    sendAdminNotification: (req) => post("/admin/notifications", req),
    restoreUserPixels: (userId, opId) => post("/moderator/pixels/restore-user", { userId, ...(opId ? { opId } : {}) }),
    getStaffUserProfile: (userId) => get(withQuery("/moderator/users/profile", { userId })),
    staffDeletePicture: (pictureId) => post("/moderator/users/pfp/delete", { pictureId }),
    staffRestorePicture: (pictureId) => post("/moderator/users/pfp/restore", { pictureId }),
    staffResetPicture: (userId) => post("/moderator/users/reset-pfp", { userId }),
    staffResetName: (userId) => post("/moderator/users/reset-name", { userId }),
    staffPunish: (userId, action, reason, opId) =>
      post("/moderator/users/punish", { userId, action, reason, ...(opId ? { opId } : {}) }),
    adminSendPasswordReset: (userId) => post("/admin/users/send-password-reset", { userId }),

    /* Group D: profiles, friends, showcase, streak, wrap-up, report status */
    getUserProfile: (userId) => get(`/users/${userId}`),
    showcaseImageUrl: (userId, slot, version) => `${API_BASE}/users/${userId}/showcase/${slot}.png?v=${version}`,
    setShowcase: (slot, req) => request(`/me/showcase/${slot}`, { method: "PUT", body: JSON.stringify(req) }),
    removeShowcase: (slot) => request(`/me/showcase/${slot}`, { method: "DELETE" }),
    getFriends: () => get("/friends"),
    requestFriend: (userId) => post("/friends/request", { userId }),
    giveKudos: (userId) => post(`/users/${userId}/kudos`, {}),
    acceptFriend: (userId) => post("/friends/accept", { userId }),
    declineFriend: (userId) => post("/friends/decline", { userId }),
    removeFriend: (userId) => post("/friends/remove", { userId }),
    setSocialSettings: (patch) => post("/me/social-settings", patch),
    claimStreak: () => post("/me/streak/claim"),
    getWrapped: (year) => get(withQuery("/me/wrapped", { year })),
    getMyReports: (page) => get(withQuery("/report-user/mine", { page })),
    answerReport: (id, body) => post(`/report-user/${encodeURIComponent(id)}/messages`, { body }),

    /* Group F: account linking */
    getLinkForm: () => get("/me/link-form"),
    submitLinkForm: (answers) => post("/me/link-form", { answers }),
    getAdminLinkRequests: (status, page) => get(withQuery("/admin/link-requests", { status, page })),
    getAdminLinkRequestsPending: () => get("/admin/link-requests/pending-count"),
    approveLinkRequest: (id) => post(`/admin/link-requests/${id}/approve`),
    declineLinkRequest: (id, note) => post(`/admin/link-requests/${id}/decline`, note ? { note } : {}),
    removeFormLink: (userId) => post("/admin/users/unlink-form", { userId }),
  };
}
