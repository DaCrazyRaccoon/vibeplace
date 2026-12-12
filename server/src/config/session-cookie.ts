/**
 * Name of the session cookie. Cookies are shared by every port of one host,
 * so two sites on one machine (localhost:8080 and localhost:8081) need
 * different names or signing in to one signs the visitor out of the other.
 * SESSION_COOKIE_NAME: letters, digits, "_" and "-"; anything else means "j".
 */
const wanted = process.env["SESSION_COOKIE_NAME"]?.trim() ?? "";
export const SESSION_COOKIE: string = /^[\w-]{1,48}$/.test(wanted) ? wanted : "j";
