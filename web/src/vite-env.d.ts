/// <reference types="vite/client" />

/** The build-time variables the app reads (audit S-15). */
interface ImportMetaEnv {
  /** "real" = the HTTP client; anything else = the in-browser mock (api/index.ts). */
  readonly VITE_API_MODE?: string;
  /** Prefix of every backend URL; unset = same origin (api/base.ts). */
  readonly VITE_API_BASE?: string;
  /** The site name (src/brand.ts); unset = openplace; .env.vibeplace sets vibeplace. */
  readonly VITE_BRAND_NAME?: string;
  readonly VITE_BRAND_LOGO?: string;
  /** Invite link of the community Discord server (src/brand.ts); unset = no link shown. */
  readonly VITE_DISCORD_INVITE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
