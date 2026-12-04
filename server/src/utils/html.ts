const HTML_ESCAPES: Record<string, string> = {
	"<": "&lt;",
	">": "&gt;",
	"'": "&#39;",
	"\"": "&quot;",
	"&": "&amp;"
};

/**
 * HTML-escapes the five special characters, then trims (audit S-14: one
 * copy instead of two). Alliance descriptions and Discord handles are stored
 * in this escaped form, as before; nicknames are stored as typed.
 */
export function escapeHtmlAndTrim(text: string): string {
	return text.replaceAll(/["&'<>]/g, char => HTML_ESCAPES[char] ?? char)
		.trim();
}
