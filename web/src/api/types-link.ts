/**
 * Group F: account linking. An account is linked by a verified email, by
 * Discord, or by a form that an admin approved. A server may let only linked
 * accounts paint. Server: services/link.ts, routes/link.ts.
 */

export type LinkFormStatus = "none" | "pending" | "approved" | "declined";

export interface LinkMethods {
  email: boolean;
  discord: boolean;
  form: boolean;
}

/** What GET /me adds (absent on an older server). */
export interface MeLinkFields {
  /** True when one of `linkMethods` is true. */
  linked?: boolean;
  /** How this account is linked. */
  linkMethods?: LinkMethods;
  linkForm?: { enabled: boolean; status: LinkFormStatus };
  /** True when this server lets only linked accounts (and staff) paint. */
  paintRequiresLink?: boolean;
  /** True when chat, friends, votes, pictures and event droplets need a linked account (staff exempt). */
  socialRequiresLink?: boolean;
  /** Event droplets that wait until this account is linked. */
  heldDroplets?: number;
}

export interface LinkAnswer {
  question: string;
  answer: string;
}

/** The caller's own request. `staffNote` only after a decline. */
export interface MyLinkRequest {
  id: number;
  status: Exclude<LinkFormStatus, "none">;
  answers: LinkAnswer[];
  staffNote: string | null;
  createdAt: string;
  decidedAt: string | null;
}

/** GET /me/link-form. */
export interface LinkFormView {
  enabled: boolean;
  questions: string[];
  maxAnswerLength: number;
  linked: boolean;
  linkMethods: LinkMethods;
  /** The ways to link that this server offers. */
  offered: LinkMethods;
  paintRequiresLink: boolean;
  status: LinkFormStatus;
  request: MyLinkRequest | null;
  /** After a decline: when a new request is possible. */
  retryAt: string | null;
}

export type LinkRequestFilter = "pending" | "approved" | "declined" | "all";

/** A request as the admin page lists it. */
export interface AdminLinkRequest {
  id: number;
  userId: number;
  /** Display name; null for an account that is gone. */
  name: string | null;
  username: string | null;
  accountCreatedAt: string | null;
  pixelsPainted: number;
  banned: boolean;
  /** The linked Discord account, if there is one. */
  discord?: string | null;
  discordUserId?: string | null;
  /** The account has a form link right now. */
  formLinked: boolean;
  answers: LinkAnswer[];
  status: Exclude<LinkFormStatus, "none">;
  staffNote: string | null;
  decidedBy: number | null;
  decidedByName: string | null;
  createdAt: string;
  decidedAt: string | null;
}

export interface AdminLinkRequestsPage {
  requests: AdminLinkRequest[];
  page: number;
  pageSize: number;
  total: number;
  /** Requests waiting for a decision, whatever the filter. */
  pending: number;
}

/** The code of the paint 403 for an account that must link first. */
export const LINK_REQUIRED_CODE = "link_required";
