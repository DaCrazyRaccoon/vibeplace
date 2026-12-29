/**
 * The single adapter boundary. UI code NEVER fetches directly — it consumes
 * `api` from src/api/index.ts, which is either the real HTTP client
 * (VITE_API_MODE=real) or the in-browser mock (default).
 *
 * Every method maps to a backend route (upstream openplace or the SPA patch;
 * see protocol.md and protocol-spa-patch.md in the backend) unless marked
 * FRONTEND EXTENSION: those have no backend route (only the mock answers
 * them); the owner keeps them (audit L-14).
 */
import type {
  KnownIssue, RegionInfo } from "./types";
import type {
  PaletteColorInput,
  PaletteColorPatch,
  PaletteEntry,
  PaletteResponse,
  DiscordLinkCode,
  ActiveGameEvent,
  ActivityHeatmap,
  HeatmapWindow,
  ArchiveSnapshot,
  AdminGameEvent,
  CreateGameEventRequest,
  EditGameEventRequest,
  MyGameEvent,
  AdminAllianceFull,
  AreaPainter,
  AreaPixels,
  BrowseTicketFilters,
  BrowseTicketsResponse,
  AdminNotificationRequest,
  ModerationLogFilters,
  StaffUserProfile,
  ModerationLogsResponse,
  AdminAllianceSummary,
  AdminTicketsResponse,
  AdminUserDetail,
  AdminUserNote,
  AdminUserSearchResult,
  SameIpAccounts,
  AdminUserTicketStats,
  Alliance,
  AllianceBannedMember,
  AllianceHqMarker,
  AllianceImageKind,
  AllianceProgress,
  AllianceTreasury,
  AllianceLeaderboardEntry,
  AllianceMember,
  AllianceTemplateInfo,
  AllianceTemplateView,
  Appeal,
  AppealEligibility,
  AppealStatus,
  AuditLogEntry,
  AutocompleteFeatureCollection,
  BanReason,
  BanWave,
  CheckoutSession,
  CheckRobotsRules,
  FavoriteLocation,
  FavoriteFolder,
  GalleryEntry,
  GalleryLimits,
  GalleryListResponse,
  GalleryPublishRequest,
  GallerySort,
  TemplateListResponse,
  TemplateMeta,
  TemplateWriteRequest,
  LeaderboardEntry,
  LeaderboardMode,
  MeProfile,
  ModeratorStats,
  ModeratorTicketsPage,
  ModeratorUserLookup,
  NotificationItem,
  NotificationPage,
  Page,
  PaintRequest,
  PaintResponse,
  PixelDeletionsResponse,
  PixelInfo,
  PixelRestoreResult,
  PasswordResetResult,
  PixelWipeResult,
  ProfilePictureEntry,
  AntibotConfig,
  BotFlagList,
  BotFlagStatus,
  PaintRequestOptions,
  PurchaseRecord,
  PurchaseRequest,
  RandomTileResponse,
  ReportCountsByReason,
  AdminActivity,
  StatusSummary,
  MaintenanceRequest,
  MaintenanceState,
  AreaRollbackPreview,
  AreaRollbackResult,
  RestoreRequest,
  RestoreRequestStatus,
  TemplateRestorePreview,
  TemplateRestoreResult,
  ReportUserRequest,
  Season,
  SetTicketStatusRequest,
  SuccessResponse,
  TicketCountsByReason,
  UpdateMeRequest,
  UploadProfilePictureResponse,
  UserTickets,
} from "./types";

export interface OpenplaceApi {
  /* ---------------- Auth (cookie session `j`) ---------------- */
  /** `turnstileToken`: the human check, when the server asks for one. */
  login(req: { username: string; password: string; turnstileToken?: string }): Promise<SuccessResponse>;
  register(req: {
    username: string;
    password: string;
    email: string;
    /** Must be true — creating an account means agreeing to the rules. */
    rulesAccepted: boolean;
    /** Must be true: the person confirms they are old enough (13 or older). */
    ageConfirmed: boolean;
    turnstileToken?: string;
  }): Promise<SuccessResponse & { recoveryCode?: string }>;

  /* ---------------- Anti-bot (routes/antibot.ts in the backend patch) ---------------- */
  /** The owner's switches that change what the pages show. */
  getSiteConfig(): Promise<import("./types").SiteConfig>;
  getAntibotConfig(): Promise<AntibotConfig>;
  /** A short-lived signed paint ticket for this session. */
  getPaintTicket(): Promise<{ ticket: string; expiresAt: number }>;
  /** The paint step-up: a passed human check lets this account paint for a while. */
  verifyHuman(token: string): Promise<{ ok: true; verifiedUntil: number }>;
  /** Staff: the bot review queue. */
  getBotFlags(status: BotFlagStatus | "all", page?: number): Promise<BotFlagList>;
  getBotFlagCount(): Promise<{ open: number; enabled: boolean }>;
  /** Staff: "cleared" = not a bot; "actioned" = punished with the usual tools. */
  resolveBotFlag(id: number, status: Exclude<BotFlagStatus, "open">, note?: string, record?: boolean): Promise<SuccessResponse>;
  /** Admin: check a player-supplied recovery code against the stored hash. */
  verifyRecoveryCode(userId: number, code: string): Promise<{ match: boolean; hasCode: boolean }>;
  logout(): Promise<SuccessResponse>;
  requestPasswordReset(req: { email: string }): Promise<SuccessResponse>;
  resetPassword(req: { token: string; password: string }): Promise<SuccessResponse>;

  /* ---------------- /me ---------------- */
  getMe(): Promise<MeProfile>;
  updateMe(req: UpdateMeRequest): Promise<SuccessResponse>;
  getProfilePictures(): Promise<ProfilePictureEntry[]>;
  /** multipart upload; costs 20_000 droplets server-side. */
  uploadProfilePicture(image: Blob | File): Promise<UploadProfilePictureResponse>;
  changeProfilePicture(pictureId: number | null): Promise<SuccessResponse>;
  deleteAllSessions(): Promise<SuccessResponse>;
  /**
   * Link/replace the account email (encrypted at rest server-side).
   * One-time for players — the server 403s once an email is set.
   */
  setMyEmail(email: string): Promise<SuccessResponse>;
  /** Staff-only server-side; kept for compatibility (players get a 403). */
  unlinkMyEmail(): Promise<SuccessResponse>;
  /** Redeem the emailed verification link's token. */
  verifyEmail(token: string): Promise<SuccessResponse>;
  resendEmailVerification(): Promise<SuccessResponse>;
  /** Admin: set (or clear with "") a user's email — restarts verification. */
  setAdminUserEmail(userId: number, email: string): Promise<SuccessResponse>;
  /** Typed display name plus the current password. */
  /** `deletesAt`: the server waits a grace period (signing in cancels); absent: deleted at once. */
  /** POST /me/export: everything the account holds about its owner, as JSON. */
  exportMyData(password: string): Promise<Record<string, unknown>>;
  deleteMe(confirmText: string, password: string): Promise<SuccessResponse & { deletesAt?: string }>;
  /** Verified accounts only, once per 30 days; 429 carries `nextChangeAt`. */
  changeUsername(username: string, password: string): Promise<SuccessResponse & { username: string }>;
  /** Verified accounts only; signs every other device out. */
  changePassword(currentPassword: string, newPassword: string): Promise<SuccessResponse>;

  /* ---------------- Pixel / map ---------------- */
  getRandomTile(season: Season): Promise<RandomTileResponse>;
  /** Region under one pixel, without the painter lookup (audit P20). */
  getRegionAt(season: Season, tileX: number, tileY: number, x: number, y: number): Promise<{ region: RegionInfo }>;
  /** Image URL of a recycle-bin batch preview (audit BUG-49: built on the API base, never hard-coded). */
  batchPreviewUrl(batchId: string): string;
  getPixelInfo(
    season: Season,
    tileX: number,
    tileY: number,
    x: number,
    y: number,
  ): Promise<PixelInfo>;
  /** CORE paint. 403 charges/colour, 451 suspension, 401 refresh. */
  paint(season: Season, tileX: number, tileY: number, req: PaintRequest, options?: PaintRequestOptions): Promise<PaintResponse>;

  /* ---------------- Palette ---------------- */
  /** Every colour of the game, built-in and custom. Public. */
  getPalette(): Promise<PaletteResponse>;
  /** Owner only. 409 when the colour exists already or no id is left. */
  addPaletteColor(input: PaletteColorInput): Promise<{ color: PaletteEntry }>;
  /** Owner only. 409 when a colour in use changes its hex. */
  updatePaletteColor(id: number, patch: PaletteColorPatch): Promise<{ color: PaletteEntry }>;

  /* ---------------- Store & flags ---------------- */
  /** Product 100 (a colour): `variant` is the colour id, charged at that colour's price. */
  purchase(req: PurchaseRequest): Promise<SuccessResponse>;
  /** id 0 = unequip; 1..251 must be owned in flagsBitmap. */
  equipFlag(id: number): Promise<SuccessResponse>;
  /** FRONTEND EXTENSION — backend returns 404 plain text today. */
  createCheckoutSession(droplets: number): Promise<CheckoutSession>;
  /** FRONTEND EXTENSION — purchase/entitlement history. */
  getMyPurchases(): Promise<PurchaseRecord[]>;

  /* ---------------- Alliance ---------------- */
  getMyAlliance(): Promise<Alliance>;
  createAlliance(name: string): Promise<{ id: number }>;
  updateAllianceDescription(description: string): Promise<SuccessResponse>;
  /** Leaders, once every 7 days. 400 name_taken, empty_name, max_characters or rename_wait. */
  renameMyAlliance(name: string): Promise<{ success: true; name: string }>;
  getAllianceInvites(): Promise<string[]>;
  /** Server returns {"success":"true"} (string!) — normalized to SuccessResponse here. */
  joinAlliance(invite: string): Promise<SuccessResponse>;
  /** Leader. The first headquarters is free; a move is paid from the treasury (costs.hqMove). */
  updateAllianceHeadquarters(latitude: number, longitude: number): Promise<SuccessResponse & { treasury?: number }>;
  getAllianceMembers(page: number): Promise<Page<AllianceMember>>;
  getAllianceBannedMembers(page: number): Promise<Page<AllianceBannedMember>>;
  leaveAlliance(): Promise<SuccessResponse>;
  giveAllianceAdmin(promotedUserId: number): Promise<Record<string, never>>;
  banAllianceMember(bannedUserId: number): Promise<SuccessResponse>;
  unbanAllianceMember(unbannedUserId: number): Promise<SuccessResponse>;
  getAllianceLeaderboard(mode: LeaderboardMode): Promise<AllianceLeaderboardEntry[]>;
  /** The alliance template with its shared progress and the member board (members). */
  getAllianceTemplate(): Promise<AllianceTemplateView>;
  /** The image of the alliance template as a data URL (members). */
  getAllianceTemplateImage(template: Pick<AllianceTemplateInfo, "imageHash" | "imageMime">): Promise<string>;
  /** Leader: copy one of my account templates as the alliance template. */
  setAllianceTemplate(templateId: number): Promise<SuccessResponse>;
  /** Leader: remove the alliance template. */
  removeAllianceTemplate(): Promise<SuccessResponse>;
  /** Give my droplets to the alliance treasury (whole droplets, never taken back). */
  donateToAllianceTreasury(amount: number): Promise<{ success: true; treasury: number; droplets: number }>;
  getAllianceTreasury(): Promise<AllianceTreasury>;
  /** Achievements and missions of my alliance, with what I claimed. */
  getAllianceProgress(): Promise<AllianceProgress>;
  claimAllianceReward(key: string): Promise<{ success: true; reward: number; droplets: number }>;
  /** Leader: upload the avatar or banner (a png, jpeg or webp data URL), paid from the treasury. */
  setAllianceImage(kind: AllianceImageKind, image: string): Promise<{ success: true; hash: string; treasury: number }>;
  /** Leader: remove the avatar or banner (free, no refund). */
  removeAllianceImage(kind: AllianceImageKind): Promise<SuccessResponse>;
  /** Public URL of an alliance avatar or banner (no request). */
  allianceImageUrl(hash: string): string;
  /** Leader: show the headquarters on everyone's map (paid once from the treasury). */
  showAllianceHeadquarters(): Promise<{ success: true; treasury: number }>;
  /** Off the public map (leaders). Free, and showing it again is free too. */
  hideAllianceHeadquarters(): Promise<{ success: true }>;
  /** Public: every headquarters shown on the map. */
  getAllianceHqs(): Promise<AllianceHqMarker[]>;
  /* Alliance social (group A) */
  /** Alliance chat: the newest 50 messages, or the 50 before `before`, oldest first. */
  getAllianceChat(before?: number): Promise<import("./types").AllianceChatPage>;
  postAllianceChat(body: string): Promise<{ message: import("./types").AllianceChatMessage }>;
  /** The author or a leader. */
  deleteAllianceChatMessage(id: number): Promise<SuccessResponse>;
  /** Reports a chat message of another member to the moderators: once per message. */
  reportAllianceChatMessage(id: number, report: { reason: import("./types").BanReason; notes?: string }): Promise<SuccessResponse>;
  getAllianceActivity(before?: number): Promise<import("./types").AllianceActivityPage>;
  getAllianceContributions(sort: import("./types").AllianceContributionSort): Promise<import("./types").AllianceContributions>;
  /** Leader: the invite link with its limits and uses. */
  getAllianceInvite(): Promise<import("./types").AllianceInviteInfo>;
  updateAllianceInvite(limits: import("./types").AllianceInviteLimits): Promise<import("./types").AllianceInviteInfo>;
  /** Leader: a new code; the old one stops working. */
  regenerateAllianceInvite(limits: import("./types").AllianceInviteLimits): Promise<import("./types").AllianceInviteInfo>;
  /** Leader: open join requests. */
  getAllianceJoinRequests(): Promise<import("./types").AllianceJoinRequests>;
  approveAllianceJoinRequest(userId: number): Promise<SuccessResponse>;
  declineAllianceJoinRequest(userId: number): Promise<SuccessResponse>;
  setAllianceAcceptRequests(acceptRequests: boolean): Promise<{ success: true; acceptRequests: boolean }>;
  getMyAllianceJoinRequests(): Promise<import("./types").MyAllianceJoinRequests>;
  requestToJoinAlliance(allianceId: number, message?: string): Promise<SuccessResponse>;
  withdrawAllianceJoinRequest(allianceId: number): Promise<SuccessResponse>;
  /** Where the alliance template goes on my map, and whether I hid it. */
  getAllianceTemplatePlacement(): Promise<import("./types").AllianceTemplatePlacement>;
  setAllianceTemplateHidden(hidden: boolean): Promise<{ success: true; hidden: boolean }>;
  /** Public: what everyone may see of an alliance. */
  getPublicAlliance(id: number): Promise<import("./types").PublicAlliance>;

  /* ---------------- Favorite locations ---------------- */
  addFavoriteLocation(req: {
    latitude: number;
    longitude: number;
    name?: string;
  }): Promise<{ id: number; success: true }>;
  deleteFavoriteLocation(id: number): Promise<SuccessResponse>;
  renameFavoriteLocation(id: number, name: string): Promise<SuccessResponse>;

  /* ---------------- Account templates ---------------- */
  getTemplates(): Promise<TemplateListResponse>;
  /** The image of an account template as a data URL (the exact bytes that were saved). */
  getTemplateImage(template: Pick<TemplateMeta, "id" | "imageHash" | "imageMime">): Promise<string>;
  createTemplate(req: TemplateWriteRequest): Promise<{ template: TemplateMeta }>;
  updateTemplate(id: number, req: Partial<TemplateWriteRequest>): Promise<{ template: TemplateMeta }>;
  deleteTemplate(id: number): Promise<SuccessResponse>;

  /* ---------------- Template gallery and favourite folders (group C) ---------------- */
  /** Published templates, 24 a page (public). */
  getGallery(query?: { q?: string; sort?: GallerySort; before?: number; offset?: number }): Promise<GalleryListResponse>;
  /** The caller's own entries, newest first, each with `removed`. */
  getMyGallery(): Promise<{ entries: GalleryEntry[]; limits: GalleryLimits }>;
  /** URL of an entry's PNG ("image") or its small copy for the grid ("thumb"). Sync. */
  galleryImageUrl(entry: Pick<GalleryEntry, "id" | "imageHash">, kind: "image" | "thumb"): string;
  publishGalleryTemplate(req: GalleryPublishRequest): Promise<{ entry: GalleryEntry }>;
  /** Counts an import (once per account, never the author's own). */
  importGalleryTemplate(id: number): Promise<{ imports: number; counted: boolean }>;
  reportGalleryTemplate(id: number, notes?: string): Promise<SuccessResponse>;
  /** The author deletes the entry; staff take another account's entry down. */
  deleteGalleryTemplate(id: number): Promise<SuccessResponse>;
  createFavoriteFolder(name: string): Promise<{ success: true; folder: FavoriteFolder }>;
  renameFavoriteFolder(id: number, name: string): Promise<SuccessResponse>;
  /** Its favourites stay, without a folder. */
  deleteFavoriteFolder(id: number): Promise<SuccessResponse>;
  /** Every folder id of the account, in the new order. */
  reorderFavoriteFolders(ids: number[]): Promise<SuccessResponse>;
  /** Files a favourite in a folder; null takes it out. */
  moveFavoriteLocation(id: number, folderId: number | null): Promise<SuccessResponse>;

  /* ---------------- Leaderboards (public) ---------------- */
  getRegionLeaderboard(mode: LeaderboardMode, country?: number, limit?: number): Promise<LeaderboardEntry[]>;
  getCountryLeaderboard(mode: LeaderboardMode): Promise<LeaderboardEntry[]>;
  getPlayerLeaderboard(mode: LeaderboardMode): Promise<LeaderboardEntry[]>;
  getAllianceLeaderboardTop(mode: LeaderboardMode): Promise<LeaderboardEntry[]>;
  getRegionPlayersLeaderboard(city: number, mode: LeaderboardMode): Promise<LeaderboardEntry[]>;
  getRegionAlliancesLeaderboard(city: number, mode: LeaderboardMode): Promise<LeaderboardEntry[]>;
  /** GET /alliances/region/:city: the alliance holding a city, if any. */
  getRegionClaim(city: number): Promise<import("./types").RegionClaim>;
  /** The alliances at the top level, for their crest. Public. */
  getTopAlliances(): Promise<{ alliances: import("./types").TopAlliance[] }>;

  /** All region sites as [lat, lng] — borders are their Voronoi cells. */
  getRegionPoints(): Promise<{ points: [number, number][] }>;

  /** Where painting happened in the window, per 100 x 100 pixel cell (public). */
  getActivityHeatmap(window: HeatmapWindow): Promise<ActivityHeatmap>;
  /** Staff: reports, restore requests and rollbacks of the last 7 days, one cell per tile. */
  getGriefHeatmap(): Promise<ActivityHeatmap>;

  /* ---------------- Canvas archive (public) ---------------- */
  /** Snapshots of the canvas archive, oldest first. */
  getArchiveSnapshots(): Promise<{ snapshots: ArchiveSnapshot[] }>;

  /* ---------------- Status page (public) ---------------- */
  /** Is the site working now, and its uptime over 90 days. */
  getStatusSummary(): Promise<StatusSummary>;

  /* ---------------- Maintenance banner ---------------- */
  /** Public: is the maintenance banner on, and its text. */
  getMaintenance(): Promise<MaintenanceState>;
  /** Admins: switch the banner or change its text. */
  setMaintenance(req: MaintenanceRequest): Promise<MaintenanceState>;
  /** Admins: add or remove a line under "Known issues" on /status. Both answer the new list. */
  addKnownIssue(title: string): Promise<{ knownIssues: KnownIssue[] }>;
  removeKnownIssue(id: number): Promise<{ knownIssues: KnownIssue[] }>;

  /* ---------------- Notifications ---------------- */
  getNotificationCount(): Promise<{ count: number }>;
  getNotificationPage(): Promise<NotificationPage>;
  markNotificationsRead(notificationIds: number[]): Promise<SuccessResponse>;
  markAllNotificationsRead(): Promise<SuccessResponse>;
  /** Delete for this user (broadcasts are hidden; active events refuse). */
  deleteNotifications(notificationIds: number[]): Promise<SuccessResponse>;
  /** Everything in the inbox but the notices of running events. */
  deleteAllNotifications(): Promise<SuccessResponse>;

  /* ---------------- Reports ---------------- */
  reportUser(req: ReportUserRequest): Promise<Record<string, never>>;
  /** admin only — creates + immediately resolves a ticket as ban. */
  adminBanUser(req: ReportUserRequest): Promise<Record<string, never>>;
  /** admin only (despite the /moderator path) — 3-day timeout. */
  moderatorTimeoutUser(req: ReportUserRequest): Promise<Record<string, never>>;

  /* ---------------- Moderator (role !== "user") ---------------- */
  getModeratorTickets(page?: number, limit?: number): Promise<ModeratorTicketsPage>;
  getModeratorUsers(userIds: number[]): Promise<{ users: ModeratorUserLookup[] }>;
  getModeratorUserTickets(userId: number): Promise<UserTickets>;
  getModeratorOpenTicketsCount(): Promise<{ tickets: number }>;
  getModeratorSevereOpenTicketsCount(): Promise<{ tickets: number }>;
  assignNewModeratorTickets(): Promise<{ newTicketsIds: string[] }>;
  setTicketStatus(req: SetTicketStatusRequest): Promise<Record<string, never>>;
  /** Open tickets the caller claimed. */
  countMyModeratorTickets(): Promise<number>;
  getTicketThread(ticketId: string): Promise<import("./types").TicketThread>;
  /** To the reporter, or a note only staff see. */
  sendTicketMessage(ticketId: string, req: { body: string; note?: boolean; to?: "reported" }): Promise<{ messages: import("./types").TicketMessage[] }>;
  reopenTicket(ticketId: string): Promise<{ success: true }>;
  getTicketTranscript(ticketId: string): Promise<import("./types").TicketTranscript>;
  getUserReports(userId: number): Promise<import("./types").UserReports>;
  /** `enabled` is false on a site without the Discord bot. */
  getDiscordTicketCount(): Promise<{ enabled: boolean; open: number }>;
  getRelatedReports(ticketId: string): Promise<import("./types").RelatedReports>;
  /** Website and Discord tickets by words, a player or an id. */
  searchTickets(q: string): Promise<import("./types").TicketSearchResult>;
  /** One page, or only the ticket with that number, open or closed. */
  getDiscordTickets(status: "open" | "closed", page?: number, ticket?: number): Promise<import("./types").DiscordTicketsPage>;
  getDiscordTicket(id: number): Promise<import("./types").DiscordTicketThread>;
  /** The bot posts it in the ticket's channel as "<name>: <text>". */
  replyToDiscordTicket(id: number, reply: import("./types").DiscordReply): Promise<import("./types").DiscordTicketThread>;
  discordFileUrl(key: string): string;
  getDiscordTranscript(id: number): Promise<import("./types").TicketTranscript>;
  claimTicket(ticketId: string, claimed: boolean): Promise<{ claimedBy: import("./types").TicketClaimant | null }>;
  /** Bulk "who painted" — little-endian uint32 user ids, row-major. */
  getPixelArea(
    season: Season,
    tileX: number,
    tileY: number,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ): Promise<Uint32Array>;

  /* ---------------- Admin (role === "admin") ---------------- */
  getAdminUser(id: number): Promise<AdminUserDetail>;
  getAdminUserNotes(userId: number): Promise<{ notes: AdminUserNote[] }>;
  /** Admin: players whose login name or display name matches (2 to 32 characters, 20 at most). */
  searchAdminUsers(q: string): Promise<{ results: AdminUserSearchResult[] }>;
  /** Admin: the accounts that share an IP address with this one. */
  getSameIpAccounts(userId: number): Promise<SameIpAccounts>;
  addAdminUserNote(userId: number, note: string): Promise<Record<string, never>>;
  getAdminUserTickets(id: number): Promise<AdminUserTicketStats>;
  getAdminUserPurchases(userId: number): Promise<{ purchases?: PurchaseRecord[] }>;
  /** droplets is a DELTA added to the current balance (may be negative). */
  setAdminUserDroplets(userId: number, droplets: number): Promise<SuccessResponse>;
  /** Admin-only role management; the server rejects changing your own role. */
  setAdminUserVpnAllowed(userId: number, allowed: boolean): Promise<SuccessResponse>;
  setAdminUserRole(userId: number, role: "user" | "moderator" | "admin"): Promise<SuccessResponse>;
  /** Admin: set a user's display name to a chosen value (3-32 chars). */
  setAdminUserName(userId: number, name: string): Promise<{ success: true; name: string }>;
  /** Changes the name the player signs in with (sign-up rules, unique); the player is notified. */
  setAdminUserLoginName(userId: number, name: string): Promise<{ success: true; loginName: string }>;
  /** Admin: rename an alliance (unique, 1-32 chars). */
  renameAlliance(allianceId: number, name: string): Promise<{ success: true; name: string }>;
  /**
   * Admin: ban every regular member of an alliance (staff are skipped).
   * `success` is false when some bans failed; `failed` lists their user ids.
   */
  banAllianceMembers(
    allianceId: number,
    reason?: string,
  ): Promise<{ success: boolean; banned: number; skipped: number; failed?: number[] }>;
  /** Admin: transfer alliance leadership to a member (sole admin). */
  setAllianceOwner(allianceId: number, userId: number): Promise<SuccessResponse>;
  /** Admin: delete an alliance's avatar or banner (logged, no refund). */
  deleteAllianceImage(allianceId: number, kind: AllianceImageKind): Promise<SuccessResponse>;
  getAdminTickets(): Promise<AdminTicketsResponse>;
  getAdminClosedTickets(range?: { start: string; end: string }): Promise<AdminTicketsResponse | ModeratorStats>;
  getAdminClosedReports(range?: { start: string; end: string }): Promise<AdminTicketsResponse | ModeratorStats>;
  getAdminOpenTicketsCount(): Promise<{ tickets: number }>;
  getAdminSevereOpenTicketsCount(): Promise<{ tickets: number }>;
  assignNewAdminTickets(): Promise<{ newTicketsIds: string[] }>;
  countAllTickets(): Promise<TicketCountsByReason>;
  countAllReports(): Promise<ReportCountsByReason>;
  getAdminActivity(): Promise<AdminActivity>;
  /** Area rollback (admins and the owner): `from` and `to` are ISO-8601 times. */
  previewAreaRollback(
    season: Season, x0: number, y0: number, x1: number, y1: number, from: string, to: string, userId?: number,
  ): Promise<AreaRollbackPreview>;
  rollbackArea(
    season: Season, x0: number, y0: number, x1: number, y1: number, from: string, to: string, userId?: number,
  ): Promise<AreaRollbackResult>;
  /** Restore from template (staff): repaint the canvas from one of the caller's own account templates. */
  previewTemplateRestore(templateId: number): Promise<TemplateRestorePreview>;
  /** `confirmCount`: the count the preview showed; 409 with the new counts when the canvas moved since. */
  restoreFromTemplate(templateId: number, confirmCount?: number): Promise<TemplateRestoreResult>;
  /** Restore requests: a player asks staff to paint an area back from an archive snapshot. */
  fileRestoreRequest(req: { x0: number; y0: number; x1: number; y1: number; snapshotId: string; notes: string }): Promise<{ success: true; id: number }>;
  /** How many restore requests are open (staff badge). */
  getRestoreRequestCount(): Promise<{ count: number }>;
  getRestoreRequests(status: RestoreRequestStatus): Promise<{ requests: RestoreRequest[] }>;
  restoreRequestImageUrl(id: number): string;
  previewRestoreRequest(id: number): Promise<TemplateRestorePreview>;
  runRestoreRequest(id: number, confirmCount?: number): Promise<TemplateRestoreResult>;
  dismissRestoreRequest(id: number): Promise<{ success: true }>;
  getAdminAlliance(id: number): Promise<AdminAllianceSummary>;
  getAdminAllianceFull(id: number): Promise<AdminAllianceFull>;
  searchAdminAlliances(q: string): Promise<{ results: AdminAllianceSummary[] }>;
  removeBan(userId: number, opId?: string): Promise<Record<string, never>>;
  removeTimeout(userId: number): Promise<Record<string, never>>;

  /* ---------------- Appeals (routes/appeal.ts in the backend patch) ---------------- */
  getMyAppealEligibility(): Promise<AppealEligibility>;
  submitAppeal(message: string): Promise<Appeal>;
  getMyAppeals(): Promise<Appeal[]>;
  /** staff: pending queue */
  getAppeals(status: AppealStatus | "all"): Promise<Appeal[]>;
  getPendingAppealCount(): Promise<{ count: number }>;
  /** staff: claim a batch of open appeals */
  claimAppeals(count: number): Promise<{ claimed: Appeal[] }>;
  /** staff: approve reverses the suspension; reject records the result. */
  resolveAppeal(id: string, decision: "approved" | "rejected", reviewNote?: string): Promise<Appeal>;

  /* ---------------- Site events (tile events with droplet rewards) ---------------- */
  /** Public: running events, for the map outlines. */
  getActiveGameEvents(): Promise<{ events: ActiveGameEvent[] }>;
  /** `shareCodes` "server": the server makes template share codes itself, the browser sends none. */
  getAdminGameEvents(): Promise<{ events: AdminGameEvent[]; shareCodes?: "server" | "browser" }>;
  /** `shareCodes`: how many of the wanted codes the server made, when it makes them. */
  createGameEvent(req: CreateGameEventRequest): Promise<{ success: true; id: number; shareCodes?: { made: number; wanted: number } }>;
  /** Admin: change a running event (texts, end time, droplet amounts). */
  editGameEvent(id: number, changes: EditGameEventRequest): Promise<SuccessResponse>;
  /** Ends now and settles the payout immediately; with `rewards: false` it ends without paying anything. */
  endGameEvent(id: number, options?: { rewards: false }): Promise<SuccessResponse>;
  /** The signed-in player's part in the running typed events (clash team, droplets earned). */
  getMyGameEvents(): Promise<{ events: MyGameEvent[] }>;
  /** Colour clash: get a team. Joining again answers the same team. */
  joinGameEvent(id: number): Promise<{ success: true; team: number; teamColorId: number; teamColors?: number[]; teamName?: string }>;
  /**
   * Admin: the template of ONE tile of one stop, sent before createGameEvent.
   * `grid` is 1000x1000 colour ids, row by row, 0 = no target.
   */
  uploadGameEventTarget(uploadId: string, stop: number, tileX: number, tileY: number, grid: Uint8Array): Promise<{ success: true; total: number }>;
  /** URL of the template image of one tile of an unlocked stop, or null. */
  getGameEventTemplateImage(id: number, stop: number, tileX: number, tileY: number): Promise<string | null>;
  /** Blind canvas: the signed-in player's own pixels in the box, a tile-sized PNG URL (cache-busted); null when there is none. */
  getBlindOwnImage(id: number): Promise<string | null>;

  /* ---------------- Events extra (group B): history, leaderboards, template polls ---------------- */
  /** Public: ended events, newest first. `before`: the `nextBefore` of the page above. */
  getEventHistory(before?: string, limit?: number): Promise<import("./types-events-extra").PastGameEventPage>;
  /** Public: one ended event with its leaderboard, and the caller's own row when signed in. */
  getEventHistoryDetail(id: number): Promise<import("./types-events-extra").PastGameEventDetail>;
  /** Public: the first 50 players of a running event, and the caller's own rank when signed in. */
  getEventLeaderboard(id: number): Promise<import("./types-events-extra").EventLeaderboard>;
  /** Admin: remove an ended event with its picture and video. */
  deleteGameEvent(id: number): Promise<SuccessResponse>;
  /** Public: the open template polls and those closed in the last days. */
  getEventPolls(): Promise<import("./types-events-extra").EventPollList>;
  /** Cast the vote of the signed-in player, or move it. */
  voteEventPoll(pollId: number, optionId: number): Promise<SuccessResponse>;
  /** Admin: every poll with its counts. */
  getAdminEventPolls(): Promise<{ polls: import("./types-events-extra").EventPoll[] }>;
  /** Admin: the PNG of one option, sent before createEventPoll. */
  uploadEventPollImage(file: Blob): Promise<{ success: true; imageId: number; width: number; height: number }>;
  createEventPoll(req: import("./types-events-extra").CreateEventPollRequest): Promise<{ success: true; id: number }>;
  closeEventPoll(pollId: number): Promise<SuccessResponse>;
  deleteEventPoll(pollId: number): Promise<SuccessResponse>;

  /* ---------------- Audit logs (FRONTEND EXTENSION, legacy /admin/logs) ---------------- */
  getAuditLogs(filters?: {
    actorId?: number;
    targetType?: AuditLogEntry["targetType"];
    action?: string;
    start?: string;
    end?: string;
    page?: number;
  }): Promise<{ entries: AuditLogEntry[]; total: number }>;

  /* ---------------- Ban waves (FRONTEND EXTENSION, legacy /admin/ban-wave) ---------------- */
  getBanWaves(): Promise<{ waves: BanWave[] }>;
  createBanWave(userIds: number[], reason: BanReason): Promise<BanWave>;
  /** Executes an explicitly queued wave. 0-user executions return executedCount 0. */
  executeBanWave(id: number): Promise<BanWave>;

  /* ---------------- Discord ---------------- */
  getDiscordConfigured(): Promise<{ configured: boolean }>;
  getDiscordAuthUrl(): Promise<{ url: string }>;
  unlinkDiscord(): Promise<{ success: true; message: string }>;
  /** Link codes for the Discord bot (`/link` in Discord). Always answers; `enabled` false = off. */
  getDiscordBotLink(): Promise<{ enabled: boolean }>;
  /** A new link code such as "ABCD-EFGH". 503 when off, 400 when already linked, 429 after 5 codes an hour. */
  createDiscordLinkCode(): Promise<DiscordLinkCode>;
  /** The "charges are full" Discord DM. On: 503 when the bot is off, 400 without a linked Discord account. */
  setChargesFullDm(enabled: boolean): Promise<{ success: true; chargesFullDm: boolean }>;
  /** The auto buy choice of the account: a repeatable upgrade (70 or 80) or null for off. 400 for anything else. */
  setAutoBuy(product: number | null): Promise<{ success: true; autoBuyProduct: number | null }>;
  /** The map rail buttons the account keeps in view; null = the default set. 400 for unknown or repeated ids. */
  setRailButtons(pinned: string[] | null): Promise<{ success: true; railButtons: string[] | null }>;

  /* ---------------- Misc ---------------- */
  health(): Promise<Record<string, never>>;
  /** `signal` aborts a superseded lookup (audit: SearchBar in-flight requests). */
  autocomplete(text: string, signal?: AbortSignal): Promise<AutocompleteFeatureCollection>;
  checkRobots(): Promise<CheckRobotsRules>;

  /* ---------------- Convenience getters ---------------- */
  /** Favorite locations are embedded in /me; helper re-fetches /me. */
  getFavoriteLocations(): Promise<FavoriteLocation[]>;
  /** Unread notification for badge rendering — convenience alias. */
  getNotifications(): Promise<NotificationItem[]>;

  /* ---------------- Pixel moderation (staff, recycle bin) ---------------- */
  // Every deletion below moves rows into a recycle bin; they stay restorable
  // for the appeal window (default 90 days) and are purged for good after.
  // Bans wipe automatically; lifting a ban restores the ban-caused batch.

  /**
   * Staff: delete every pixel in a global-pixel rectangle — or only the
   * pixels painted by `userIds` when given.
   */
  clearPixelArea(
    season: Season,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    userIds?: number[],
  ): Promise<{
    cleared: number;
    /** null when nothing was cleared (e.g. only staff pixels in the area). */
    batchId: string | null;
    tiles: number;
    /** Moderator wipes keep staff pixels; this many were kept (server X-12). */
    keptStaffPixels?: number;
  }>;
  /** Staff: who painted inside a rectangle, with live pixel counts. */
  getAreaPainters(
    season: Season,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ): Promise<{ painters: AreaPainter[] }>;
  /** Staff: where `userIds` (1 to 1000) have live pixels inside a rectangle. */
  getAreaPixels(
    season: Season,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    userIds: number[],
  ): Promise<AreaPixels>;
  /** Staff: unified ticket browser — all tickets with filters + bin state. */
  browseTickets(filters?: BrowseTicketFilters): Promise<BrowseTicketsResponse>;
  /** Admin: the moderation audit trail (every staff action, filterable). */
  getModerationLogs(filters?: ModerationLogFilters): Promise<ModerationLogsResponse>;
  /** Admin: URL of the PNG preview attached to a log entry ("" = none). */
  moderationLogImageUrl(id: number): string;
  /** Admin: notify one user or broadcast to everyone (icon presets). */
  sendAdminNotification(req: AdminNotificationRequest): Promise<SuccessResponse>;
  /** Staff: move ALL pixels painted by a user into the recycle bin. */
  wipeUserPixels(userId: number, opId?: string): Promise<PixelWipeResult>;
  /** Staff: recent recycle-bin batches (optionally one user's). */
  getPixelDeletions(userId?: number): Promise<PixelDeletionsResponse>;
  /** Staff: restore one batch (skips pixels painted over since). */
  restorePixelBatch(batchId: string, opId?: string): Promise<PixelRestoreResult>;
  /** Staff: restore all of a user's wiped/ban-wiped pixels still in the bin. */
  restoreUserPixels(userId: number, opId?: string): Promise<PixelRestoreResult>;
  /** Progress of a running wipe/restore identified by a client opId. */
  getPixelOpProgress(opId: string): Promise<{ done: number; total: number; finished: boolean }>;

  /* ------------- Profile moderation (staff: pfp + name) ------------- */
  getStaffUserProfile(userId: number): Promise<StaffUserProfile>;
  staffDeletePicture(pictureId: number): Promise<SuccessResponse>;
  staffRestorePicture(pictureId: number): Promise<SuccessResponse>;
  /** Reset the current pfp to default — no droplet refund. */
  staffResetPicture(userId: number): Promise<SuccessResponse>;
  /** Reset the display name to a neutral default — no refund. */
  staffResetName(userId: number): Promise<{ success: true; name: string }>;
  /** Direct punish without a ticket: 3-day timeout or ban. */
  staffPunish(userId: number, action: "timeout" | "ban", reason?: string, opId?: string): Promise<SuccessResponse>;
  /** Admin: issue + deliver a password-reset link (layered channels). */
  adminSendPasswordReset(userId: number): Promise<PasswordResetResult>;

  /* ------------- Group D: profiles, friends, showcase, streak, wrap-up, report status ------------- */
  /** Public. 404 for an unknown, deleted or disabled account; a banned one answers `suspended`. */
  getUserProfile(userId: number): Promise<import("./types-social").UserProfileResponse>;
  /** URL of the PNG of one showcase slot, as the canvas is now. */
  showcaseImageUrl(userId: number, slot: number, version: number): string;
  /** Puts an area of the canvas in a slot (0 to 2) of the own profile; a taken slot is replaced. */
  setShowcase(slot: number, req: import("./types-social").ShowcaseRequest): Promise<{ success: true; entry: import("./types-social").ShowcaseEntry }>;
  removeShowcase(slot: number): Promise<SuccessResponse>;
  getFriends(): Promise<import("./types-social").FriendsResponse>;
  /** Sends a request; a request already open from that player makes the two friends at once. */
  requestFriend(userId: number): Promise<import("./types-social").FriendActionResponse>;
  /** POST /users/:id/kudos: thanks a player (no reward). */
  giveKudos(userId: number): Promise<{ success: true; count: number; left: number }>;
  acceptFriend(userId: number): Promise<import("./types-social").FriendActionResponse>;
  declineFriend(userId: number): Promise<import("./types-social").FriendActionResponse>;
  /** Ends a friendship or takes back the own open request. */
  removeFriend(userId: number): Promise<import("./types-social").FriendActionResponse>;
  setSocialSettings(patch: Partial<import("./types-social").SocialSettings>): Promise<{ success: true; social: import("./types-social").SocialSettings }>;
  /** Today's streak reward. 400 before the first pixel of the day, 409 once claimed. */
  claimStreak(): Promise<import("./types-social").StreakClaimResponse>;
  /** The caller's year. 404 for an account outside the audience (the owner only, for now). */
  getWrapped(year?: number): Promise<import("./types-social").WrappedYear>;
  /** The caller's own reports and what became of them, 20 a page. */
  getMyReports(page?: number): Promise<import("./types-social").MyReportsResponse>;
  answerReport(ticketId: string, body: string): Promise<{ messages: import("./types-social").MyReportMessage[] }>;

  /* Group F: account linking (types-link.ts) */
  /** The link form of this server, the caller's own latest request and whether the account is linked. */
  getLinkForm(): Promise<import("./types-link").LinkFormView>;
  /** One answer per question. 404 form off, 409 linked, pending or declined less than 24 hours ago, 403 suspended. */
  submitLinkForm(answers: string[]): Promise<{ success: true } & import("./types-link").LinkFormView>;
  /** Admin: link requests, 20 a page. Pending is the default filter. */
  getAdminLinkRequests(status?: import("./types-link").LinkRequestFilter, page?: number): Promise<import("./types-link").AdminLinkRequestsPage>;
  /** Admin: how many requests wait for a decision. */
  getAdminLinkRequestsPending(): Promise<{ count: number }>;
  /** Admin: approves a pending request and links the account. 409 once decided. */
  approveLinkRequest(id: number): Promise<{ success: true; userId: number }>;
  /** Admin: declines a pending request; the optional note is shown to the player. */
  declineLinkRequest(id: number, note?: string): Promise<{ success: true; userId: number }>;
  /** Admin: removes the form link of an account. 404 without one. */
  removeFormLink(userId: number): Promise<SuccessResponse>;
}
