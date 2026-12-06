/**
 * The site's name, shown in the UI and the page title. Set at build time:
 * `npm run build:vibeplace` (mode "vibeplace", .env.vibeplace) builds the
 * vibeplace.art alpha; every other build keeps the openplace name.
 * index.html gets the same name from vite.config.ts (brandHtml).
 */
export const BRAND_NAME: string = import.meta.env.VITE_BRAND_NAME?.trim() || "openplace";

/** The logo and favicon (a file in public/). Same build-time rule as the name. */
/**
 * The invite link of the community Discord server, shown where the Account
 * page tells players to type /link there. Build-time, like the name; only a
 * discord.gg or discord.com/invite address is accepted, anything else = none.
 */
export function discordInvite(): string | null {
  const value = import.meta.env.VITE_DISCORD_INVITE_URL?.trim() ?? "";
  return /^https:\/\/(discord\.gg|discord\.com\/invite)\/[A-Za-z0-9-]{2,64}$/.test(value) ? value : null;
}

export const BRAND_LOGO: string = import.meta.env.VITE_BRAND_LOGO?.trim() || "/logo-512x512.png";
