/**
 * Locks every method of the real client (src/api/client.ts) to the exact
 * URL, HTTP method and JSON body it sends today. One table row per method,
 * plus the optional-argument variants the code visibly handles.
 */
import { inflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRealClient } from "@/api/client";
import type { OpenplaceApi } from "@/api/interface";
import type { ReportUserRequest } from "@/api/types";

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

interface Row {
  name: string;
  call: (api: OpenplaceApi) => Promise<unknown>;
  method: Method;
  path: string;
  /** Parsed JSON body; absent = no body must be sent. */
  body?: unknown;
}

const rows: Row[] = [
  /* Auth */
  { name: "login", call: (a) => a.login({ username: "u", password: "p" }), method: "POST", path: "/login", body: { username: "u", password: "p" } },
  { name: "register", call: (a) => a.register({ username: "u", password: "p", email: "e@x.test", rulesAccepted: true, ageConfirmed: true }), method: "POST", path: "/register", body: { username: "u", password: "p", email: "e@x.test", rulesAccepted: true, ageConfirmed: true } },
  { name: "login with a human-check token", call: (a) => a.login({ username: "u", password: "p", turnstileToken: "tok" }), method: "POST", path: "/login", body: { username: "u", password: "p", turnstileToken: "tok" } },

  /* Anti-bot */
  { name: "getAntibotConfig", call: (a) => a.getAntibotConfig(), method: "GET", path: "/antibot/config" },
  { name: "getPalette", call: (a) => a.getPalette(), method: "GET", path: "/palette" },
  {
    name: "addPaletteColor",
    call: (a) => a.addPaletteColor({ name: "Mint", hex: "#AAFFCC", paid: true, price: 500 }),
    method: "POST",
    path: "/owner/palette",
    body: { name: "Mint", hex: "#AAFFCC", paid: true, price: 500 },
  },
  {
    name: "updatePaletteColor",
    call: (a) => a.updatePaletteColor(64, { paid: false }),
    method: "PATCH",
    path: "/owner/palette/64",
    body: { paid: false },
  },
  { name: "getPaintTicket", call: (a) => a.getPaintTicket(), method: "GET", path: "/antibot/ticket" },
  { name: "verifyHuman", call: (a) => a.verifyHuman("tok"), method: "POST", path: "/antibot/verify", body: { token: "tok" } },
  { name: "getBotFlags", call: (a) => a.getBotFlags("open"), method: "GET", path: "/moderator/bot-flags?status=open" },
  { name: "getBotFlags with page", call: (a) => a.getBotFlags("all", 2), method: "GET", path: "/moderator/bot-flags?status=all&page=2" },
  { name: "getBotFlagCount", call: (a) => a.getBotFlagCount(), method: "GET", path: "/moderator/bot-flags/count" },
  { name: "resolveBotFlag with note", call: (a) => a.resolveBotFlag(7, "actioned", "bot"), method: "POST", path: "/moderator/bot-flags/7/resolve", body: { status: "actioned", note: "bot" } },
  { name: "resolveBotFlag without note", call: (a) => a.resolveBotFlag(7, "cleared"), method: "POST", path: "/moderator/bot-flags/7/resolve", body: { status: "cleared" } },
  { name: "resolveBotFlag with a staff note", call: (a) => a.resolveBotFlag(7, "cleared", undefined, true), method: "POST", path: "/moderator/bot-flags/7/resolve", body: { status: "cleared", record: true } },
  { name: "verifyRecoveryCode", call: (a) => a.verifyRecoveryCode(7, "abcd"), method: "POST", path: "/admin/users/verify-recovery-code", body: { userId: 7, code: "abcd" } },
  { name: "logout", call: (a) => a.logout(), method: "POST", path: "/auth/logout" },
  { name: "requestPasswordReset", call: (a) => a.requestPasswordReset({ email: "e@x.test" }), method: "POST", path: "/auth/request-password-reset", body: { email: "e@x.test" } },
  { name: "resetPassword", call: (a) => a.resetPassword({ token: "t", password: "p" }), method: "POST", path: "/auth/reset-password", body: { token: "t", password: "p" } },

  /* /me */
  { name: "getMe", call: (a) => a.getMe(), method: "GET", path: "/me" },
  { name: "updateMe", call: (a) => a.updateMe({ name: "n", showLastPixel: false }), method: "POST", path: "/me/update", body: { name: "n", showLastPixel: false } },
  { name: "getProfilePictures", call: (a) => a.getProfilePictures(), method: "GET", path: "/me/profile-pictures" },
  { name: "changeProfilePicture(id)", call: (a) => a.changeProfilePicture(3), method: "POST", path: "/me/profile-picture/change", body: { pictureId: 3 } },
  { name: "changeProfilePicture(null) sends {}", call: (a) => a.changeProfilePicture(null), method: "POST", path: "/me/profile-picture/change", body: {} },
  { name: "changeProfilePicture(0) keeps the zero", call: (a) => a.changeProfilePicture(0), method: "POST", path: "/me/profile-picture/change", body: { pictureId: 0 } },
  { name: "deleteAllSessions", call: (a) => a.deleteAllSessions(), method: "DELETE", path: "/me/sessions" },
  { name: "setMyEmail", call: (a) => a.setMyEmail("e@x.test"), method: "POST", path: "/me/email", body: { email: "e@x.test" } },
  { name: "unlinkMyEmail", call: (a) => a.unlinkMyEmail(), method: "POST", path: "/me/email/unlink" },
  { name: "verifyEmail", call: (a) => a.verifyEmail("tok"), method: "POST", path: "/me/email/verify", body: { token: "tok" } },
  { name: "resendEmailVerification", call: (a) => a.resendEmailVerification(), method: "POST", path: "/me/email/resend-verification" },
  { name: "setAdminUserEmail", call: (a) => a.setAdminUserEmail(4, ""), method: "POST", path: "/admin/users/set-email", body: { userId: 4, email: "" } },
  { name: "addKnownIssue", call: (a) => a.addKnownIssue("Slow tiles"), method: "POST", path: "/admin/known-issues", body: { title: "Slow tiles" } },
  { name: "removeKnownIssue", call: (a) => a.removeKnownIssue(4), method: "POST", path: "/admin/known-issues/4/remove", body: {} },
  { name: "exportMyData", call: (a) => a.exportMyData("pw"), method: "POST", path: "/me/export", body: { password: "pw" } },
  { name: "deleteMe", call: (a) => a.deleteMe("DELETE", "pw"), method: "DELETE", path: "/me", body: { confirmText: "DELETE", password: "pw" } },
  { name: "changeUsername", call: (a) => a.changeUsername("panda", "pw"), method: "POST", path: "/me/username", body: { username: "panda", password: "pw" } },
  { name: "changePassword", call: (a) => a.changePassword("old", "new-pass-1"), method: "POST", path: "/me/password", body: { currentPassword: "old", newPassword: "new-pass-1" } },

  /* Site events */
  { name: "getActiveGameEvents", call: (a) => a.getActiveGameEvents(), method: "GET", path: "/event/active" },
  { name: "getMyGameEvents", call: (a) => a.getMyGameEvents(), method: "GET", path: "/event/mine" },
  { name: "joinGameEvent", call: (a) => a.joinGameEvent(7), method: "POST", path: "/event/7/join" },
  { name: "getAdminGameEvents", call: (a) => a.getAdminGameEvents(), method: "GET", path: "/admin/game-events" },
  { name: "createGameEvent", call: (a) => a.createGameEvent({ title: "t", tiles: [{ x: 1, y: 2 }], endsAt: "2026-01-01", rewardDroplets: 5, lowerCooldown: true }), method: "POST", path: "/admin/game-events", body: { title: "t", tiles: [{ x: 1, y: 2 }], endsAt: "2026-01-01", rewardDroplets: 5, lowerCooldown: true } },
  { name: "editGameEvent", call: (a) => a.editGameEvent(9, { title: "New" }), method: "POST", path: "/admin/game-events/9/edit", body: { title: "New" } },
  { name: "endGameEvent (no rewards)", call: (a) => a.endGameEvent(9, { rewards: false }), method: "POST", path: "/admin/game-events/9/end", body: { rewards: false } },
  { name: "endGameEvent", call: (a) => a.endGameEvent(9), method: "POST", path: "/admin/game-events/9/end" },
  /* Events extra (group B) */
  { name: "getEventHistoryDetail", call: (a) => a.getEventHistoryDetail(7), method: "GET", path: "/event/history/7" },
  { name: "getEventLeaderboard", call: (a) => a.getEventLeaderboard(7), method: "GET", path: "/event/7/leaderboard" },
  { name: "deleteGameEvent", call: (a) => a.deleteGameEvent(7), method: "POST", path: "/admin/game-events/7/delete" },
  { name: "voteEventPoll", call: (a) => a.voteEventPoll(3, 12), method: "POST", path: "/event/polls/3/vote", body: { optionId: 12 } },
  { name: "createEventPoll", call: (a) => a.createEventPoll({ title: "Next", closesAt: "2026-12-20T00:00:00.000Z", options: [{ title: "A", imageId: 1 }, { title: "B", imageId: 2 }] }), method: "POST", path: "/admin/event-polls", body: { title: "Next", closesAt: "2026-12-20T00:00:00.000Z", options: [{ title: "A", imageId: 1 }, { title: "B", imageId: 2 }] } },
  { name: "closeEventPoll", call: (a) => a.closeEventPoll(3), method: "POST", path: "/admin/event-polls/3/close" },
  { name: "deleteEventPoll", call: (a) => a.deleteEventPoll(3), method: "POST", path: "/admin/event-polls/3/delete" },

  /* Pixel / map */
  { name: "getRandomTile", call: (a) => a.getRandomTile("s0"), method: "GET", path: "/s0/tile/random" },
  { name: "getPixelInfo", call: (a) => a.getPixelInfo("s0", 1, 2, 3, 4), method: "GET", path: "/s0/pixel/1/2?x=3&y=4" },
  { name: "getRegionAt", call: (a) => a.getRegionAt("s0", 1, 2, 3, 4), method: "GET", path: "/s0/region/1/2?x=3&y=4" },
  { name: "paint", call: (a) => a.paint("s0", 1, 2, { colors: [5, 0], coords: [1, 1, 2, 2] }), method: "POST", path: "/s0/pixel/1/2", body: { colors: [5, 0], coords: [1, 1, 2, 2] } },

  /* Store & flags */
  { name: "purchase", call: (a) => a.purchase({ product: { id: 70, amount: 2 } }), method: "POST", path: "/purchase", body: { product: { id: 70, amount: 2 } } },
  { name: "equipFlag", call: (a) => a.equipFlag(12), method: "POST", path: "/flag/equip/12" },
  { name: "equipFlag(0) unequips", call: (a) => a.equipFlag(0), method: "POST", path: "/flag/equip/0" },
  { name: "createCheckoutSession", call: (a) => a.createCheckoutSession(500), method: "POST", path: "/payment/create-checkout-session", body: { droplets: 500 } },
  { name: "getMyPurchases", call: (a) => a.getMyPurchases(), method: "GET", path: "/me/purchases" },

  /* Alliance */
  { name: "getMyAlliance", call: (a) => a.getMyAlliance(), method: "GET", path: "/alliance" },
  { name: "createAlliance", call: (a) => a.createAlliance("Owls"), method: "POST", path: "/alliance", body: { name: "Owls" } },
  { name: "updateAllianceDescription", call: (a) => a.updateAllianceDescription("d"), method: "POST", path: "/alliance/update-description", body: { description: "d" } },
  { name: "renameMyAlliance", call: (a) => a.renameMyAlliance("Owls"), method: "POST", path: "/alliance/rename", body: { name: "Owls" } },
  { name: "getAllianceInvites", call: (a) => a.getAllianceInvites(), method: "GET", path: "/alliance/invites" },
  { name: "updateAllianceHeadquarters", call: (a) => a.updateAllianceHeadquarters(1.5, -2.5), method: "POST", path: "/alliance/update-headquarters", body: { latitude: 1.5, longitude: -2.5 } },
  { name: "getAllianceMembers", call: (a) => a.getAllianceMembers(2), method: "GET", path: "/alliance/members/2" },
  { name: "getAllianceBannedMembers", call: (a) => a.getAllianceBannedMembers(3), method: "GET", path: "/alliance/members/banned/3" },
  { name: "leaveAlliance", call: (a) => a.leaveAlliance(), method: "POST", path: "/alliance/leave" },
  { name: "giveAllianceAdmin", call: (a) => a.giveAllianceAdmin(9), method: "POST", path: "/alliance/give-admin", body: { promotedUserId: 9 } },
  { name: "banAllianceMember", call: (a) => a.banAllianceMember(9), method: "POST", path: "/alliance/ban", body: { bannedUserId: 9 } },
  { name: "unbanAllianceMember", call: (a) => a.unbanAllianceMember(9), method: "POST", path: "/alliance/unban", body: { unbannedUserId: 9 } },
  { name: "getAllianceLeaderboard", call: (a) => a.getAllianceLeaderboard("week"), method: "GET", path: "/alliance/leaderboard/week" },
  { name: "getAllianceTemplate", call: (a) => a.getAllianceTemplate(), method: "GET", path: "/alliance/template" },
  { name: "setAllianceTemplate", call: (a) => a.setAllianceTemplate(7), method: "PUT", path: "/alliance/template", body: { templateId: 7 } },
  { name: "removeAllianceTemplate", call: (a) => a.removeAllianceTemplate(), method: "DELETE", path: "/alliance/template" },
  { name: "donateToAllianceTreasury", call: (a) => a.donateToAllianceTreasury(250), method: "POST", path: "/alliance/treasury/donate", body: { amount: 250 } },
  { name: "getAllianceTreasury", call: (a) => a.getAllianceTreasury(), method: "GET", path: "/alliance/treasury" },
  { name: "getAllianceProgress", call: (a) => a.getAllianceProgress(), method: "GET", path: "/alliance/progress" },
  { name: "claimAllianceReward", call: (a) => a.claimAllianceReward("daily-2k"), method: "POST", path: "/alliance/progress/claim", body: { key: "daily-2k" } },
  { name: "setAllianceImage avatar", call: (a) => a.setAllianceImage("avatar", "data:image/png;base64,AAAA"), method: "PUT", path: "/alliance/avatar", body: { image: "data:image/png;base64,AAAA" } },
  { name: "setAllianceImage banner", call: (a) => a.setAllianceImage("banner", "data:image/webp;base64,AAAA"), method: "PUT", path: "/alliance/banner", body: { image: "data:image/webp;base64,AAAA" } },
  { name: "removeAllianceImage avatar", call: (a) => a.removeAllianceImage("avatar"), method: "DELETE", path: "/alliance/avatar" },
  { name: "removeAllianceImage banner", call: (a) => a.removeAllianceImage("banner"), method: "DELETE", path: "/alliance/banner" },
  { name: "showAllianceHeadquarters", call: (a) => a.showAllianceHeadquarters(), method: "POST", path: "/alliance/hq/show" },
  { name: "hideAllianceHeadquarters", call: (a) => a.hideAllianceHeadquarters(), method: "POST", path: "/alliance/hq/hide" },
  { name: "getSiteConfig", call: (a) => a.getSiteConfig(), method: "GET", path: "/site/config" },
  { name: "getAllianceHqs", call: (a) => a.getAllianceHqs(), method: "GET", path: "/alliances/hq" },
  /* Alliance social (group A) */
  { name: "getAllianceChat", call: (a) => a.getAllianceChat(), method: "GET", path: "/alliance/chat" },
  { name: "getAllianceChat before a message", call: (a) => a.getAllianceChat(40), method: "GET", path: "/alliance/chat?before=40" },
  { name: "postAllianceChat", call: (a) => a.postAllianceChat("hi"), method: "POST", path: "/alliance/chat", body: { body: "hi" } },
  { name: "deleteAllianceChatMessage", call: (a) => a.deleteAllianceChatMessage(7), method: "DELETE", path: "/alliance/chat/7" },
  { name: "reportAllianceChatMessage", call: (a) => a.reportAllianceChatMessage(7, { reason: "hate-speech", notes: "rude" }), method: "POST", path: "/alliance/chat/7/report", body: { reason: "hate-speech", notes: "rude" } },
  { name: "getAllianceActivity", call: (a) => a.getAllianceActivity(), method: "GET", path: "/alliance/activity" },
  { name: "getAllianceActivity before an entry", call: (a) => a.getAllianceActivity(9), method: "GET", path: "/alliance/activity?before=9" },
  { name: "getAllianceContributions", call: (a) => a.getAllianceContributions("donated"), method: "GET", path: "/alliance/contributions?sort=donated" },
  { name: "getAllianceInvite", call: (a) => a.getAllianceInvite(), method: "GET", path: "/alliance/invite" },
  { name: "updateAllianceInvite", call: (a) => a.updateAllianceInvite({ expiresInDays: 7, maxUses: 10 }), method: "PUT", path: "/alliance/invite", body: { expiresInDays: 7, maxUses: 10 } },
  { name: "regenerateAllianceInvite", call: (a) => a.regenerateAllianceInvite({ expiresInDays: null, maxUses: null }), method: "POST", path: "/alliance/invite/regenerate", body: { expiresInDays: null, maxUses: null } },
  { name: "getAllianceJoinRequests", call: (a) => a.getAllianceJoinRequests(), method: "GET", path: "/alliance/requests" },
  { name: "approveAllianceJoinRequest", call: (a) => a.approveAllianceJoinRequest(5), method: "POST", path: "/alliance/requests/approve", body: { userId: 5 } },
  { name: "declineAllianceJoinRequest", call: (a) => a.declineAllianceJoinRequest(5), method: "POST", path: "/alliance/requests/decline", body: { userId: 5 } },
  { name: "setAllianceAcceptRequests", call: (a) => a.setAllianceAcceptRequests(false), method: "PUT", path: "/alliance/requests/settings", body: { acceptRequests: false } },
  { name: "getMyAllianceJoinRequests", call: (a) => a.getMyAllianceJoinRequests(), method: "GET", path: "/alliance/requests/mine" },
  { name: "requestToJoinAlliance", call: (a) => a.requestToJoinAlliance(3, "hello"), method: "POST", path: "/alliances/3/requests", body: { message: "hello" } },
  { name: "requestToJoinAlliance without a message", call: (a) => a.requestToJoinAlliance(3), method: "POST", path: "/alliances/3/requests", body: {} },
  { name: "withdrawAllianceJoinRequest", call: (a) => a.withdrawAllianceJoinRequest(3), method: "DELETE", path: "/alliances/3/requests" },
  { name: "getAllianceTemplatePlacement", call: (a) => a.getAllianceTemplatePlacement(), method: "GET", path: "/alliance/template/placement" },
  { name: "setAllianceTemplateHidden", call: (a) => a.setAllianceTemplateHidden(true), method: "PUT", path: "/alliance/template/hidden", body: { hidden: true } },
  { name: "getPublicAlliance", call: (a) => a.getPublicAlliance(3), method: "GET", path: "/alliances/3" },

  /* Favorites */
  { name: "addFavoriteLocation", call: (a) => a.addFavoriteLocation({ latitude: 1, longitude: 2, name: "Home" }), method: "POST", path: "/favorite-location", body: { latitude: 1, longitude: 2, name: "Home" } },
  { name: "deleteFavoriteLocation", call: (a) => a.deleteFavoriteLocation(4), method: "POST", path: "/favorite-location/delete", body: { id: 4 } },
  { name: "renameFavoriteLocation", call: (a) => a.renameFavoriteLocation(4, "Work"), method: "POST", path: "/favorite-location/rename", body: { id: 4, name: "Work" } },

  /* Account templates */
  { name: "getTemplates", call: (a) => a.getTemplates(), method: "GET", path: "/me/templates" },
  { name: "createTemplate", call: (a) => a.createTemplate({ name: "Castle", image: "data:image/png;base64,AAAA", gx: 10, gy: 20, w: 30, h: 40, opacity: 0.5, visible: true, locked: false, aspectLock: true, easyPaint: false, disabled: [7], sortOrder: 2 }), method: "POST", path: "/me/templates", body: { name: "Castle", image: "data:image/png;base64,AAAA", gx: 10, gy: 20, w: 30, h: 40, opacity: 0.5, visible: true, locked: false, aspectLock: true, easyPaint: false, disabled: [7], sortOrder: 2 } },
  { name: "updateTemplate sends only the fields given", call: (a) => a.updateTemplate(5, { name: "Renamed", gx: 11 }), method: "PUT", path: "/me/templates/5", body: { name: "Renamed", gx: 11 } },
  { name: "deleteTemplate", call: (a) => a.deleteTemplate(5), method: "DELETE", path: "/me/templates/5" },
  /* Template gallery and favourite folders (group C) */
  { name: "getGallery", call: (a) => a.getGallery(), method: "GET", path: "/gallery" },
  { name: "getGallery with a search, sort and page", call: (a) => a.getGallery({ q: "cat face", sort: "popular", offset: 24 }), method: "GET", path: "/gallery?q=cat+face&sort=popular&offset=24" },
  { name: "getMyGallery", call: (a) => a.getMyGallery(), method: "GET", path: "/gallery/mine" },
  { name: "publishGalleryTemplate", call: (a) => a.publishGalleryTemplate({ templateId: 5, title: "Castle", description: "Big", tags: ["fort"] }), method: "POST", path: "/gallery", body: { templateId: 5, title: "Castle", description: "Big", tags: ["fort"] } },
  { name: "importGalleryTemplate", call: (a) => a.importGalleryTemplate(9), method: "POST", path: "/gallery/9/import" },
  { name: "reportGalleryTemplate", call: (a) => a.reportGalleryTemplate(9), method: "POST", path: "/gallery/9/report", body: {} },
  { name: "reportGalleryTemplate with notes", call: (a) => a.reportGalleryTemplate(9, "Not pixel art"), method: "POST", path: "/gallery/9/report", body: { notes: "Not pixel art" } },
  { name: "deleteGalleryTemplate", call: (a) => a.deleteGalleryTemplate(9), method: "DELETE", path: "/gallery/9" },
  { name: "createFavoriteFolder", call: (a) => a.createFavoriteFolder("Cities"), method: "POST", path: "/favorite-folder", body: { name: "Cities" } },
  { name: "renameFavoriteFolder", call: (a) => a.renameFavoriteFolder(3, "Towns"), method: "POST", path: "/favorite-folder/rename", body: { id: 3, name: "Towns" } },
  { name: "deleteFavoriteFolder", call: (a) => a.deleteFavoriteFolder(3), method: "POST", path: "/favorite-folder/delete", body: { id: 3 } },
  { name: "reorderFavoriteFolders", call: (a) => a.reorderFavoriteFolders([6, 5]), method: "POST", path: "/favorite-folder/reorder", body: { ids: [6, 5] } },
  { name: "moveFavoriteLocation", call: (a) => a.moveFavoriteLocation(4, 3), method: "POST", path: "/favorite-location/move", body: { id: 4, folderId: 3 } },
  { name: "moveFavoriteLocation out of its folder", call: (a) => a.moveFavoriteLocation(4, null), method: "POST", path: "/favorite-location/move", body: { id: 4, folderId: null } },

  /* Leaderboards */
  { name: "getRegionLeaderboard defaults country 0 / limit 50", call: (a) => a.getRegionLeaderboard("today"), method: "GET", path: "/leaderboard/region/today/0?limit=50" },
  { name: "getRegionLeaderboard with country and limit", call: (a) => a.getRegionLeaderboard("all-time", 5, 10), method: "GET", path: "/leaderboard/region/all-time/5?limit=10" },
  { name: "getCountryLeaderboard", call: (a) => a.getCountryLeaderboard("month"), method: "GET", path: "/leaderboard/country/month" },
  { name: "getPlayerLeaderboard", call: (a) => a.getPlayerLeaderboard("all-time"), method: "GET", path: "/leaderboard/player/all-time" },
  { name: "getAllianceLeaderboardTop", call: (a) => a.getAllianceLeaderboardTop("week"), method: "GET", path: "/leaderboard/alliance/week" },
  { name: "getRegionPlayersLeaderboard", call: (a) => a.getRegionPlayersLeaderboard(7, "today"), method: "GET", path: "/leaderboard/region/players/7/today" },
  { name: "getRegionAlliancesLeaderboard", call: (a) => a.getRegionAlliancesLeaderboard(7, "today"), method: "GET", path: "/leaderboard/region/alliances/7/today" },
  { name: "getRegionClaim", call: (a) => a.getRegionClaim(7), method: "GET", path: "/alliances/region/7" },
  { name: "getTopAlliances", call: (a) => a.getTopAlliances(), method: "GET", path: "/alliance-levels/top" },
  { name: "getRegionPoints", call: (a) => a.getRegionPoints(), method: "GET", path: "/region/points" },
  { name: "getArchiveSnapshots", call: (a) => a.getArchiveSnapshots(), method: "GET", path: "/archive/snapshots" },
  { name: "getStatusSummary", call: (a) => a.getStatusSummary(), method: "GET", path: "/status/summary" },
  { name: "getMaintenance", call: (a) => a.getMaintenance(), method: "GET", path: "/maintenance" },
  { name: "setMaintenance", call: (a) => a.setMaintenance({ on: true, message: "Back soon" }), method: "POST", path: "/admin/maintenance", body: { on: true, message: "Back soon" } },
  { name: "getActivityHeatmap", call: (a) => a.getActivityHeatmap("7d"), method: "GET", path: "/heatmap?window=7d" },
  { name: "getGriefHeatmap", call: (a) => a.getGriefHeatmap(), method: "GET", path: "/moderator/grief-heatmap" },

  /* Notifications */
  { name: "getNotificationCount", call: (a) => a.getNotificationCount(), method: "GET", path: "/notification/count" },
  { name: "getNotificationPage", call: (a) => a.getNotificationPage(), method: "GET", path: "/notification/page" },
  { name: "markNotificationsRead", call: (a) => a.markNotificationsRead([1, 2]), method: "POST", path: "/notification/mark-read", body: { notificationIds: [1, 2] } },
  { name: "markAllNotificationsRead", call: (a) => a.markAllNotificationsRead(), method: "POST", path: "/notification/mark-read/all" },
  { name: "deleteAllNotifications", call: (a) => a.deleteAllNotifications(), method: "POST", path: "/notification/delete/all" },
  { name: "deleteNotifications", call: (a) => a.deleteNotifications([-1]), method: "POST", path: "/notification/delete", body: { notificationIds: [-1] } },

  /* Moderator */
  { name: "getModeratorTickets defaults page 1 / limit 20", call: (a) => a.getModeratorTickets(), method: "GET", path: "/moderator/tickets?page=1&limit=20" },
  { name: "getModeratorTickets with page and limit", call: (a) => a.getModeratorTickets(3, 5), method: "GET", path: "/moderator/tickets?page=3&limit=5" },
  { name: "getModeratorUsers", call: (a) => a.getModeratorUsers([1, 2]), method: "POST", path: "/moderator/users", body: { userIds: [1, 2] } },
  { name: "getModeratorUserTickets", call: (a) => a.getModeratorUserTickets(4), method: "GET", path: "/moderator/users/tickets?userId=4" },
  { name: "getModeratorOpenTicketsCount", call: (a) => a.getModeratorOpenTicketsCount(), method: "GET", path: "/moderator/open-tickets-count" },
  { name: "getModeratorSevereOpenTicketsCount is a POST", call: (a) => a.getModeratorSevereOpenTicketsCount(), method: "POST", path: "/moderator/severe-open-tickets-count" },
  { name: "assignNewModeratorTickets", call: (a) => a.assignNewModeratorTickets(), method: "POST", path: "/moderator/assign-new-tickets" },
  { name: "setTicketStatus", call: (a) => a.setTicketStatus({ ticketId: "t1", status: "ban", assignedReason: "bot", opId: "op" }), method: "POST", path: "/moderator/set-ticket-status", body: { ticketId: "t1", status: "ban", assignedReason: "bot", opId: "op" } },
  { name: "countMyModeratorTickets", call: (a) => a.countMyModeratorTickets(), method: "GET", path: "/moderator/count-my-tickets" },

  /* Admin */
  { name: "getAdminUser", call: (a) => a.getAdminUser(3), method: "GET", path: "/admin/users?id=3" },
  { name: "getAdminUserNotes", call: (a) => a.getAdminUserNotes(3), method: "GET", path: "/admin/users/notes?userId=3" },
  { name: "searchAdminUsers", call: (a) => a.searchAdminUsers("zeb ra"), method: "GET", path: "/admin/users/search?q=zeb+ra" },
  { name: "getSameIpAccounts", call: (a) => a.getSameIpAccounts(3), method: "GET", path: "/admin/users/same-ip?userId=3" },
  { name: "addAdminUserNote", call: (a) => a.addAdminUserNote(3, "note"), method: "POST", path: "/admin/users/notes", body: { userId: 3, note: "note" } },
  { name: "getAdminUserTickets", call: (a) => a.getAdminUserTickets(3), method: "GET", path: "/admin/users/tickets?id=3" },
  { name: "getAdminUserPurchases", call: (a) => a.getAdminUserPurchases(3), method: "GET", path: "/admin/users/purchases?userId=3" },
  { name: "setAdminUserDroplets (delta may be negative)", call: (a) => a.setAdminUserDroplets(3, -50), method: "POST", path: "/admin/users/set-user-droplets", body: { userId: 3, droplets: -50 } },
  { name: "setAdminUserVpnAllowed", call: (a) => a.setAdminUserVpnAllowed(3, true), method: "POST", path: "/admin/users/set-vpn-allowed", body: { userId: 3, allowed: true } },
  { name: "setAdminUserRole", call: (a) => a.setAdminUserRole(3, "moderator"), method: "POST", path: "/admin/users/set-role", body: { userId: 3, role: "moderator" } },
  { name: "setAdminUserLoginName", call: (a) => a.setAdminUserLoginName(3, "neo_1"), method: "POST", path: "/admin/users/set-login-name", body: { userId: 3, name: "neo_1" } },
  { name: "setAdminUserName", call: (a) => a.setAdminUserName(3, "Neo"), method: "POST", path: "/admin/users/set-name", body: { userId: 3, name: "Neo" } },
  { name: "renameAlliance", call: (a) => a.renameAlliance(2, "Cats"), method: "POST", path: "/admin/alliances/rename", body: { allianceId: 2, name: "Cats" } },
  { name: "banAllianceMembers without reason", call: (a) => a.banAllianceMembers(2), method: "POST", path: "/admin/alliances/ban-all", body: { allianceId: 2 } },
  { name: "banAllianceMembers with reason", call: (a) => a.banAllianceMembers(2, "bot"), method: "POST", path: "/admin/alliances/ban-all", body: { allianceId: 2, reason: "bot" } },
  { name: "banAllianceMembers drops an empty reason", call: (a) => a.banAllianceMembers(2, ""), method: "POST", path: "/admin/alliances/ban-all", body: { allianceId: 2 } },
  { name: "setAllianceOwner", call: (a) => a.setAllianceOwner(2, 3), method: "POST", path: "/admin/alliances/set-owner", body: { allianceId: 2, userId: 3 } },
  { name: "deleteAllianceImage", call: (a) => a.deleteAllianceImage(2, "banner"), method: "POST", path: "/admin/alliances/image-delete", body: { allianceId: 2, kind: "banner" } },
  { name: "getAdminTickets", call: (a) => a.getAdminTickets(), method: "GET", path: "/admin/tickets" },
  { name: "getAdminClosedTickets without range", call: (a) => a.getAdminClosedTickets(), method: "GET", path: "/admin/closed-tickets" },
  { name: "getAdminClosedTickets with range", call: (a) => a.getAdminClosedTickets({ start: "2026-01-01", end: "2026-02-01" }), method: "GET", path: "/admin/closed-tickets?start=2026-01-01&end=2026-02-01" },
  { name: "getAdminClosedReports without range", call: (a) => a.getAdminClosedReports(), method: "GET", path: "/admin/closed-reports" },
  { name: "getAdminClosedReports with range", call: (a) => a.getAdminClosedReports({ start: "a", end: "b" }), method: "GET", path: "/admin/closed-reports?start=a&end=b" },
  { name: "getAdminClosedReports encodes the range (audit S-16)", call: (a) => a.getAdminClosedReports({ start: "2026-01-01T00:00:00Z", end: "a&b" }), method: "GET", path: "/admin/closed-reports?start=2026-01-01T00%3A00%3A00Z&end=a%26b" },
  { name: "getAdminOpenTicketsCount", call: (a) => a.getAdminOpenTicketsCount(), method: "GET", path: "/admin/open-tickets-count" },
  { name: "getAdminSevereOpenTicketsCount is a POST", call: (a) => a.getAdminSevereOpenTicketsCount(), method: "POST", path: "/admin/severe-open-tickets-count" },
  { name: "assignNewAdminTickets", call: (a) => a.assignNewAdminTickets(), method: "POST", path: "/admin/assign-new-tickets" },
  { name: "countAllTickets", call: (a) => a.countAllTickets(), method: "GET", path: "/admin/count-all-tickets" },
  { name: "previewAreaRollback", call: (a) => a.previewAreaRollback("s0", 1, 2, 3, 4, "F", "T"), method: "POST", path: "/admin/pixels/rollback/preview", body: { season: "s0", x0: 1, y0: 2, x1: 3, y1: 4, from: "F", to: "T" } },
  { name: "rollbackArea for one player", call: (a) => a.rollbackArea("s0", 1, 2, 3, 4, "F", "T", 9), method: "POST", path: "/admin/pixels/rollback", body: { season: "s0", x0: 1, y0: 2, x1: 3, y1: 4, from: "F", to: "T", userId: 9 } },
  { name: "previewTemplateRestore", call: (a) => a.previewTemplateRestore(7), method: "POST", path: "/moderator/template-restore/preview", body: { templateId: 7 } },
  {
    name: "fileRestoreRequest",
    call: (a) => a.fileRestoreRequest({ x0: 1, y0: 2, x1: 3, y1: 4, snapshotId: "20261220-0000", notes: "n" }),
    method: "POST",
    path: "/restore-requests",
    body: { x0: 1, y0: 2, x1: 3, y1: 4, snapshotId: "20261220-0000", notes: "n" },
  },
  { name: "getRestoreRequestCount", call: (a) => a.getRestoreRequestCount(), method: "GET", path: "/moderator/restore-requests/count" },
  { name: "getRestoreRequests", call: (a) => a.getRestoreRequests("open"), method: "GET", path: "/moderator/restore-requests?status=open" },
  { name: "previewRestoreRequest", call: (a) => a.previewRestoreRequest(4), method: "POST", path: "/moderator/restore-requests/4/preview" },
  { name: "runRestoreRequest", call: (a) => a.runRestoreRequest(4, 32), method: "POST", path: "/moderator/restore-requests/4/restore", body: { confirmCount: 32 } },
  { name: "dismissRestoreRequest", call: (a) => a.dismissRestoreRequest(4), method: "POST", path: "/moderator/restore-requests/4/dismiss" },
  { name: "restoreFromTemplate", call: (a) => a.restoreFromTemplate(7), method: "POST", path: "/moderator/template-restore", body: { templateId: 7 } },
  { name: "restoreFromTemplate with the confirmed count", call: (a) => a.restoreFromTemplate(7, 120), method: "POST", path: "/moderator/template-restore", body: { templateId: 7, confirmCount: 120 } },
  { name: "getAdminActivity", call: (a) => a.getAdminActivity(), method: "GET", path: "/admin/stats/activity" },
  { name: "countAllReports", call: (a) => a.countAllReports(), method: "GET", path: "/admin/count-all-reports" },
  { name: "getAdminAlliance", call: (a) => a.getAdminAlliance(2), method: "GET", path: "/admin/alliances/2" },
  { name: "getAdminAllianceFull", call: (a) => a.getAdminAllianceFull(2), method: "GET", path: "/admin/alliances/2/full" },
  { name: "searchAdminAlliances encodes the query", call: (a) => a.searchAdminAlliances("a&b c"), method: "GET", path: "/admin/alliances/search?q=a%26b+c" },
  { name: "removeBan without opId", call: (a) => a.removeBan(3), method: "POST", path: "/admin/remove-ban", body: { userId: 3 } },
  { name: "removeBan with opId", call: (a) => a.removeBan(3, "op1"), method: "POST", path: "/admin/remove-ban", body: { userId: 3, opId: "op1" } },
  { name: "removeTimeout", call: (a) => a.removeTimeout(3), method: "POST", path: "/admin/remove-timeout", body: { userId: 3 } },

  /* Appeals */
  { name: "getMyAppealEligibility", call: (a) => a.getMyAppealEligibility(), method: "GET", path: "/appeal/eligibility" },
  { name: "submitAppeal", call: (a) => a.submitAppeal("please"), method: "POST", path: "/appeal", body: { message: "please" } },
  { name: "getMyAppeals", call: (a) => a.getMyAppeals(), method: "GET", path: "/appeal/mine" },
  { name: "getAppeals", call: (a) => a.getAppeals("pending"), method: "GET", path: "/appeal?status=pending" },
  { name: "getAppeals(all)", call: (a) => a.getAppeals("all"), method: "GET", path: "/appeal?status=all" },
  { name: "getTicketThread", call: (a) => a.getTicketThread("t 1"), method: "GET", path: "/moderator/tickets/t%201/thread" },
  { name: "sendTicketMessage", call: (a) => a.sendTicketMessage("t1", { body: "hi", note: true }), method: "POST", path: "/moderator/tickets/t1/messages", body: { body: "hi", note: true } },
  { name: "claimTicket", call: (a) => a.claimTicket("t1", true), method: "POST", path: "/moderator/tickets/t1/claim", body: { claimed: true } },
  { name: "reopenTicket", call: (a) => a.reopenTicket("t1"), method: "POST", path: "/moderator/tickets/t1/reopen", body: {} },
  { name: "getTicketTranscript", call: (a) => a.getTicketTranscript("t1"), method: "GET", path: "/moderator/tickets/t1/transcript" },
  { name: "getUserReports", call: (a) => a.getUserReports(7), method: "GET", path: "/moderator/users/7/reports" },
  { name: "answerReport", call: (a) => a.answerReport("t1", "hi"), method: "POST", path: "/report-user/t1/messages", body: { body: "hi" } },
  { name: "getDiscordTicketCount", call: (a) => a.getDiscordTicketCount(), method: "GET", path: "/moderator/discord-tickets/count" },
  { name: "getDiscordTickets", call: (a) => a.getDiscordTickets("closed", 2), method: "GET", path: "/moderator/discord-tickets?status=closed&page=2" },
  { name: "getDiscordTicket", call: (a) => a.getDiscordTicket(7), method: "GET", path: "/moderator/discord-tickets/7" },
  { name: "replyToDiscordTicket", call: (a) => a.replyToDiscordTicket(7, { body: "hi" }), method: "POST", path: "/moderator/discord-tickets/7/messages", body: { body: "hi" } },
  { name: "getDiscordTickets for one ticket", call: (a) => a.getDiscordTickets("open", 1, 7), method: "GET", path: "/moderator/discord-tickets?status=open&page=1&ticket=7" },
  { name: "getRelatedReports", call: (a) => a.getRelatedReports("t1"), method: "GET", path: "/moderator/tickets/t1/related" },
  { name: "searchTickets", call: (a) => a.searchTickets("a b"), method: "GET", path: "/moderator/ticket-search?q=a+b" },
  { name: "getDiscordTranscript", call: (a) => a.getDiscordTranscript(7), method: "GET", path: "/moderator/discord-tickets/7/transcript" },
  { name: "getPendingAppealCount", call: (a) => a.getPendingAppealCount(), method: "GET", path: "/appeal/pending-count" },
  { name: "claimAppeals", call: (a) => a.claimAppeals(5), method: "POST", path: "/appeal/claim", body: { count: 5 } },
  { name: "resolveAppeal with note", call: (a) => a.resolveAppeal("ap1", "approved", "ok"), method: "POST", path: "/appeal/ap1/resolve", body: { decision: "approved", reviewNote: "ok" } },
  { name: "resolveAppeal without note omits reviewNote", call: (a) => a.resolveAppeal("ap1", "rejected"), method: "POST", path: "/appeal/ap1/resolve", body: { decision: "rejected" } },

  /* Audit logs / ban waves */
  { name: "getAuditLogs without filters", call: (a) => a.getAuditLogs(), method: "GET", path: "/admin/logs" },
  { name: "getAuditLogs skips undefined and empty-string filters, keeps 0", call: (a) => a.getAuditLogs({ actorId: 1, action: "", targetType: undefined, page: 0, start: "2026-01-01" }), method: "GET", path: "/admin/logs?actorId=1&page=0&start=2026-01-01" },
  { name: "getBanWaves", call: (a) => a.getBanWaves(), method: "GET", path: "/admin/ban-wave" },
  { name: "createBanWave", call: (a) => a.createBanWave([1, 2], "bot"), method: "POST", path: "/admin/ban-wave", body: { userIds: [1, 2], reason: "bot" } },
  { name: "executeBanWave", call: (a) => a.executeBanWave(3), method: "POST", path: "/admin/ban-wave/execute", body: { id: 3 } },

  /* Discord */
  { name: "getDiscordConfigured", call: (a) => a.getDiscordConfigured(), method: "GET", path: "/discord/configured" },
  { name: "getDiscordAuthUrl is a POST", call: (a) => a.getDiscordAuthUrl(), method: "POST", path: "/discord/auth-url" },
  { name: "unlinkDiscord", call: (a) => a.unlinkDiscord(), method: "POST", path: "/discord/unlink" },
  { name: "getDiscordBotLink", call: (a) => a.getDiscordBotLink(), method: "GET", path: "/discord/bot-link" },
  { name: "createDiscordLinkCode is a POST", call: (a) => a.createDiscordLinkCode(), method: "POST", path: "/discord/bot-link/code" },
  { name: "setChargesFullDm", call: (a) => a.setChargesFullDm(true), method: "POST", path: "/me/charges-full-dm", body: { enabled: true } },
  { name: "setAutoBuy", call: (a) => a.setAutoBuy(80), method: "POST", path: "/me/auto-buy", body: { product: 80 } },
  { name: "setAutoBuy off", call: (a) => a.setAutoBuy(null), method: "POST", path: "/me/auto-buy", body: { product: null } },
  { name: "setRailButtons", call: (a) => a.setRailButtons(["help"]), method: "POST", path: "/me/rail-buttons", body: { pinned: ["help"] } },
  { name: "setRailButtons default", call: (a) => a.setRailButtons(null), method: "POST", path: "/me/rail-buttons", body: { pinned: null } },

  /* Misc */
  { name: "health", call: (a) => a.health(), method: "GET", path: "/health" },
  { name: "autocomplete encodes the text", call: (a) => a.autocomplete("Par is/é"), method: "GET", path: "/v1/autocomplete?text=Par+is%2F%C3%A9" },
  { name: "checkRobots", call: (a) => a.checkRobots(), method: "GET", path: "/checkrobots" },

  /* Pixel moderation */
  { name: "clearPixelArea without userIds", call: (a) => a.clearPixelArea("s0", 1, 2, 3, 4), method: "POST", path: "/moderator/pixels/clear-area", body: { season: "s0", x0: 1, y0: 2, x1: 3, y1: 4 } },
  { name: "clearPixelArea with userIds", call: (a) => a.clearPixelArea("s0", 1, 2, 3, 4, [9]), method: "POST", path: "/moderator/pixels/clear-area", body: { season: "s0", x0: 1, y0: 2, x1: 3, y1: 4, userIds: [9] } },
  { name: "clearPixelArea keeps an empty userIds array", call: (a) => a.clearPixelArea("s0", 1, 2, 3, 4, []), method: "POST", path: "/moderator/pixels/clear-area", body: { season: "s0", x0: 1, y0: 2, x1: 3, y1: 4, userIds: [] } },
  { name: "getAreaPainters", call: (a) => a.getAreaPainters("s0", 1, 2, 3, 4), method: "POST", path: "/moderator/pixels/area-painters", body: { season: "s0", x0: 1, y0: 2, x1: 3, y1: 4 } },
  { name: "getAreaPixels", call: (a) => a.getAreaPixels("s0", 1, 2, 3, 4, [9, 12]), method: "POST", path: "/moderator/pixels/area-pixels", body: { season: "s0", x0: 1, y0: 2, x1: 3, y1: 4, userIds: [9, 12] } },
  { name: "browseTickets without filters", call: (a) => a.browseTickets(), method: "GET", path: "/moderator/tickets/browse" },
  { name: "browseTickets with filters (skips empty strings)", call: (a) => a.browseTickets({ status: "open", reason: "", page: 2, limit: 10 }), method: "GET", path: "/moderator/tickets/browse?status=open&page=2&limit=10" },
  { name: "wipeUserPixels without opId", call: (a) => a.wipeUserPixels(3), method: "POST", path: "/moderator/pixels/wipe-user", body: { userId: 3 } },
  { name: "wipeUserPixels with opId", call: (a) => a.wipeUserPixels(3, "op"), method: "POST", path: "/moderator/pixels/wipe-user", body: { userId: 3, opId: "op" } },
  { name: "getPixelDeletions without user", call: (a) => a.getPixelDeletions(), method: "GET", path: "/moderator/pixels/deletions" },
  { name: "getPixelDeletions with user", call: (a) => a.getPixelDeletions(5), method: "GET", path: "/moderator/pixels/deletions?userId=5" },
  { name: "getPixelDeletions(0) drops the falsy user id", call: (a) => a.getPixelDeletions(0), method: "GET", path: "/moderator/pixels/deletions" },
  { name: "restorePixelBatch without opId", call: (a) => a.restorePixelBatch("b1"), method: "POST", path: "/moderator/pixels/restore", body: { batchId: "b1" } },
  { name: "restorePixelBatch with opId", call: (a) => a.restorePixelBatch("b1", "op"), method: "POST", path: "/moderator/pixels/restore", body: { batchId: "b1", opId: "op" } },
  { name: "getPixelOpProgress", call: (a) => a.getPixelOpProgress("op-1"), method: "GET", path: "/moderator/pixels/progress?opId=op-1" },
  { name: "getModerationLogs without filters", call: (a) => a.getModerationLogs(), method: "GET", path: "/admin/moderation-logs" },
  { name: "getModerationLogs with filters", call: (a) => a.getModerationLogs({ page: 1, limit: 50, action: "", actorId: 0, targetUserId: 9 }), method: "GET", path: "/admin/moderation-logs?page=1&limit=50&actorId=0&targetUserId=9" },
  { name: "sendAdminNotification", call: (a) => a.sendAdminNotification({ target: "all", icon: "info", title: "t", message: "m" }), method: "POST", path: "/admin/notifications", body: { target: "all", icon: "info", title: "t", message: "m" } },
  { name: "restoreUserPixels without opId", call: (a) => a.restoreUserPixels(3), method: "POST", path: "/moderator/pixels/restore-user", body: { userId: 3 } },
  { name: "restoreUserPixels with opId", call: (a) => a.restoreUserPixels(3, "op"), method: "POST", path: "/moderator/pixels/restore-user", body: { userId: 3, opId: "op" } },
  { name: "getStaffUserProfile", call: (a) => a.getStaffUserProfile(3), method: "GET", path: "/moderator/users/profile?userId=3" },
  { name: "staffDeletePicture", call: (a) => a.staffDeletePicture(1), method: "POST", path: "/moderator/users/pfp/delete", body: { pictureId: 1 } },
  { name: "staffRestorePicture", call: (a) => a.staffRestorePicture(1), method: "POST", path: "/moderator/users/pfp/restore", body: { pictureId: 1 } },
  { name: "staffResetPicture", call: (a) => a.staffResetPicture(3), method: "POST", path: "/moderator/users/reset-pfp", body: { userId: 3 } },
  { name: "staffResetName", call: (a) => a.staffResetName(3), method: "POST", path: "/moderator/users/reset-name", body: { userId: 3 } },
  { name: "staffPunish minimal (reason omitted from JSON)", call: (a) => a.staffPunish(3, "ban"), method: "POST", path: "/moderator/users/punish", body: { userId: 3, action: "ban" } },
  { name: "staffPunish with reason and opId", call: (a) => a.staffPunish(3, "timeout", "griefing", "op"), method: "POST", path: "/moderator/users/punish", body: { userId: 3, action: "timeout", reason: "griefing", opId: "op" } },
  { name: "staffPunish drops an empty opId", call: (a) => a.staffPunish(3, "timeout", "r", ""), method: "POST", path: "/moderator/users/punish", body: { userId: 3, action: "timeout", reason: "r" } },
  { name: "adminSendPasswordReset", call: (a) => a.adminSendPasswordReset(3), method: "POST", path: "/admin/users/send-password-reset", body: { userId: 3 } },
  // Group D: profiles, friends, showcase, streak, wrap-up, report status.
  { name: "getUserProfile", call: (a) => a.getUserProfile(7), method: "GET", path: "/users/7" },
  { name: "setShowcase", call: (a) => a.setShowcase(1, { title: "Owl", x: 10, y: 20, w: 32, h: 48 }), method: "PUT", path: "/me/showcase/1", body: { title: "Owl", x: 10, y: 20, w: 32, h: 48 } },
  { name: "removeShowcase", call: (a) => a.removeShowcase(2), method: "DELETE", path: "/me/showcase/2" },
  { name: "getFriends", call: (a) => a.getFriends(), method: "GET", path: "/friends" },
  { name: "requestFriend", call: (a) => a.requestFriend(7), method: "POST", path: "/friends/request", body: { userId: 7 } },
  { name: "giveKudos", call: (a) => a.giveKudos(7), method: "POST", path: "/users/7/kudos", body: {} },
  { name: "acceptFriend", call: (a) => a.acceptFriend(7), method: "POST", path: "/friends/accept", body: { userId: 7 } },
  { name: "declineFriend", call: (a) => a.declineFriend(7), method: "POST", path: "/friends/decline", body: { userId: 7 } },
  { name: "removeFriend", call: (a) => a.removeFriend(7), method: "POST", path: "/friends/remove", body: { userId: 7 } },
  { name: "setSocialSettings", call: (a) => a.setSocialSettings({ showOnline: false }), method: "POST", path: "/me/social-settings", body: { showOnline: false } },
  { name: "claimStreak", call: (a) => a.claimStreak(), method: "POST", path: "/me/streak/claim" },
  { name: "getWrapped", call: (a) => a.getWrapped(), method: "GET", path: "/me/wrapped" },
  { name: "getWrapped with a year", call: (a) => a.getWrapped(2025), method: "GET", path: "/me/wrapped?year=2025" },
  { name: "getMyReports", call: (a) => a.getMyReports(), method: "GET", path: "/report-user/mine" },
  { name: "getMyReports page 2", call: (a) => a.getMyReports(2), method: "GET", path: "/report-user/mine?page=2" },
  // Group F: account linking.
  { name: "getLinkForm", call: (a) => a.getLinkForm(), method: "GET", path: "/me/link-form" },
  { name: "submitLinkForm", call: (a) => a.submitLinkForm(["a", "b"]), method: "POST", path: "/me/link-form", body: { answers: ["a", "b"] } },
  { name: "getAdminLinkRequests", call: (a) => a.getAdminLinkRequests(), method: "GET", path: "/admin/link-requests" },
  { name: "getAdminLinkRequests with a filter and a page", call: (a) => a.getAdminLinkRequests("declined", 2), method: "GET", path: "/admin/link-requests?status=declined&page=2" },
  { name: "getAdminLinkRequestsPending", call: (a) => a.getAdminLinkRequestsPending(), method: "GET", path: "/admin/link-requests/pending-count" },
  { name: "approveLinkRequest", call: (a) => a.approveLinkRequest(4), method: "POST", path: "/admin/link-requests/4/approve" },
  { name: "declineLinkRequest without a note", call: (a) => a.declineLinkRequest(4), method: "POST", path: "/admin/link-requests/4/decline", body: {} },
  { name: "declineLinkRequest with a note", call: (a) => a.declineLinkRequest(4, "Who invited you?"), method: "POST", path: "/admin/link-requests/4/decline", body: { note: "Who invited you?" } },
  { name: "removeFormLink", call: (a) => a.removeFormLink(7), method: "POST", path: "/admin/users/unlink-form", body: { userId: 7 } },
];

let fetchMock: ReturnType<typeof vi.fn>;
let api: OpenplaceApi;

function jsonOk(body: unknown = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  fetchMock = vi.fn(() => Promise.resolve(jsonOk()));
  vi.stubGlobal("fetch", fetchMock);
  api = createRealClient();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("event templates", () => {
  it("uploadGameEventTarget POSTs the deflated grid as bytes", async () => {
    const grid = new Uint8Array(1_000_000);
    grid[5] = 7;
    await api.uploadGameEventTarget("up-1", 2, 300, 301, grid);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/admin/game-events/targets?uploadId=up-1&stop=2&tileX=300&tileY=301");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ "content-type": "application/octet-stream" });
    const sent = init.body as Uint8Array;
    expect(sent.byteLength).toBeGreaterThan(0);
    expect(sent.byteLength).toBeLessThan(10_000);
    const inflated = new Uint8Array(inflateSync(sent));
    expect(inflated).toHaveLength(1_000_000);
    expect(inflated[5]).toBe(7);
  });

  it("getGameEventTemplateImage builds the image address without a request", async () => {
    await expect(api.getGameEventTemplateImage(4, 1, 300, 301)).resolves.toBe("/event/4/template/1/300/301");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("events extra (group B)", () => {
  const option = { id: 5, title: "Fox", imageUrl: "/event/polls/3/options/5/image.png?v=abc", width: 64, height: 64, votes: null, percent: null };
  const poll = { id: 3, title: "Next", createdAt: "", closesAt: "", closedAt: null, open: true, winnerOptionId: null, totalVotes: null, options: [option] };

  it("getEventHistory sends the page and keeps the server's picture and video paths", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonOk({ events: [{ id: 7, imageUrl: "/event/history/7/image.png?v=h", timelapseUrl: null }], nextBefore: null })));
    const page = await api.getEventHistory("2026-12-01T00:00:00.000Z", 5);
    expect(fetchMock.mock.calls[0][0]).toBe("/event/history?before=2026-12-01T00%3A00%3A00.000Z&limit=5");
    expect(page.events[0].imageUrl).toBe("/event/history/7/image.png?v=h");
    expect(page.events[0].timelapseUrl).toBeNull();
    await api.getEventHistory();
    expect(fetchMock.mock.calls[1][0]).toBe("/event/history");
  });

  it("getEventPolls and getAdminEventPolls GET their lists", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonOk({ polls: [poll], voteBlock: null, rules: { minAccountAgeHours: 24, minPixels: 100 } })));
    const list = await api.getEventPolls();
    expect(fetchMock.mock.calls[0][0]).toBe("/event/polls");
    expect(list.polls[0].options[0].imageUrl).toBe(option.imageUrl);
    await api.getAdminEventPolls();
    expect(fetchMock.mock.calls[1][0]).toBe("/admin/event-polls");
  });

  it("uploadEventPollImage POSTs the PNG as bytes", async () => {
    const file = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
    await api.uploadEventPollImage(file);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/admin/event-polls/images");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ "content-type": "image/png" });
    expect(init.body).toBe(file);
  });
});

describe("account templates", () => {
  it("getTemplateImage GETs the bytes and returns them as a data URL of the stored type", async () => {
    // Every byte value, and more than one 16384-byte chunk.
    const bytes = new Uint8Array(40_000);
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 7) % 256;
    fetchMock.mockResolvedValue(new Response(bytes, { status: 200, headers: { "content-type": "image/webp" } }));
    const image = await api.getTemplateImage({ id: 5, imageHash: "abc123", imageMime: "image/webp" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/me/templates/5/image?h=abc123");
    expect(init.method).toBeUndefined();
    expect(init.credentials).toBe("include");
    expect(init.body).toBeUndefined();
    expect(image).toBe(`data:image/webp;base64,${Buffer.from(bytes).toString("base64")}`);
  });

  it("allianceImageUrl builds the public image URL without a request", () => {
    expect(api.allianceImageUrl("ab/c1")).toMatch(/\/alliance\/image\/ab%2Fc1$/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("galleryImageUrl builds the public picture URLs without a request", () => {
    expect(api.galleryImageUrl({ id: 9, imageHash: "ab12" }, "thumb")).toMatch(/\/gallery\/9\/thumb\.png\?h=ab12$/);
    expect(api.galleryImageUrl({ id: 9, imageHash: "ab12" }, "image")).toMatch(/\/gallery\/9\/image\.png\?h=ab12$/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("getAllianceTemplateImage GETs the bytes by hash and returns them as a data URL", async () => {
    const bytes = new Uint8Array(20_000);
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 11) % 256;
    fetchMock.mockResolvedValue(new Response(bytes, { status: 200, headers: { "content-type": "image/png" } }));
    const image = await api.getAllianceTemplateImage({ imageHash: "abc123", imageMime: "image/png" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/alliance/template/image?h=abc123");
    expect(init.method).toBeUndefined();
    expect(image).toBe(`data:image/png;base64,${Buffer.from(bytes).toString("base64")}`);
  });

  it("getTemplateImage passes on a 404", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: "Template not found", status: 404 }), { status: 404, headers: { "content-type": "application/json" } }));
    await expect(api.getTemplateImage({ id: 5, imageHash: "abc", imageMime: "image/png" })).rejects.toMatchObject({ status: 404, message: "Template not found" });
  });
});

describe("JSON endpoints", () => {
  it.each(rows)("$name", async (row) => {
    await row.call(api);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(row.path);
    expect(init.credentials).toBe("include");
    if (row.method === "GET") {
      expect(init.method).toBeUndefined();
    } else {
      expect(init.method).toBe(row.method);
    }
    if ("body" in row) {
      expect(init.headers).toEqual({ "content-type": "application/json" });
      expect(JSON.parse(String(init.body))).toEqual(row.body);
    } else {
      expect(init.body).toBeUndefined();
      expect(init.headers).toEqual({});
    }
  });

  it("covers every method of the real client except the special-cased ones", () => {
    const special = new Set([
      "uploadProfilePicture",
      "joinAlliance",
      "reportUser",
      "adminBanUser",
      "moderatorTimeoutUser",
      "getPixelArea",
      "getFavoriteLocations",
      "getNotifications",
      "moderationLogImageUrl",
      "restoreRequestImageUrl",
      // Sync URL builder (Batch 4, BUG-49) — no request to table.
      "batchPreviewUrl",
      "discordFileUrl",
      // Binary upload and URL builder of event templates: covered below.
      "uploadGameEventTarget",
      "getGameEventTemplateImage",
      "getBlindOwnImage",
      // Events extra (group B): lists whose answers are rewritten, and a binary upload: covered above.
      "getEventHistory",
      "getEventPolls",
      "getAdminEventPolls",
      "uploadEventPollImage",
      // Binary download of an account template's image: covered above.
      "getTemplateImage",
      "getAllianceTemplateImage",
      // Sync URL builder of alliance avatars and banners: covered below.
      "allianceImageUrl",
      // Sync URL builder of gallery pictures: covered above.
      "galleryImageUrl",
      // Sync URL builder of showcase pictures (Group D): covered in mock-social.test.ts.
      "showcaseImageUrl",
    ]);
    const covered = new Set(rows.map((row) => row.name.split(" ")[0].replace(/\(.*$/, "")));
    const missing = Object.keys(api).filter((key) => !special.has(key) && !covered.has(key));
    expect(missing).toEqual([]);
  });
});

describe("multipart report endpoints", () => {
  const image = new Blob(["jpeg"], { type: "image/jpeg" });
  const req: ReportUserRequest = {
    reportedUserId: 7,
    latitude: 1.5,
    longitude: -2.25,
    zoom: 12,
    reason: "griefing",
    notes: "five chars at least",
    image,
  };

  it.each([
    ["reportUser", (a: OpenplaceApi) => a.reportUser(req), "/report-user"],
    ["adminBanUser", (a: OpenplaceApi) => a.adminBanUser(req), "/admin/ban-user"],
    ["moderatorTimeoutUser", (a: OpenplaceApi) => a.moderatorTimeoutUser(req), "/moderator/timeout-user"],
  ])("%s POSTs a FormData with stringified fields", async (_name, call, path) => {
    await call(api);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(path);
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("include");
    expect(init.headers).toEqual({});
    expect(init.body).toBeInstanceOf(FormData);
    const form = init.body as FormData;
    expect(form.get("reportedUserId")).toBe("7");
    expect(form.get("latitude")).toBe("1.5");
    expect(form.get("longitude")).toBe("-2.25");
    expect(form.get("zoom")).toBe("12");
    expect(form.get("reason")).toBe("griefing");
    expect(form.get("notes")).toBe("five chars at least");
    expect(form.get("image")).toBeInstanceOf(Blob);
    expect([...form.keys()]).toEqual([
      "reportedUserId",
      "latitude",
      "longitude",
      "zoom",
      "reason",
      "notes",
      "image",
    ]);
  });
});
