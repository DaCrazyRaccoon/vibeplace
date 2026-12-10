/**
 * The one name rule: a login name and a display name are 3 to 16 letters,
 * digits, _ or -. Server: usernameRegex in services/user.ts.
 */
export const NAME_PATTERN = /^[\w-]{3,16}$/;
export const NAME_MAX_LENGTH = 16;
