export interface UpdateUserValidationInput {
	nickname?: string;
	discord?: string;
}

function hasValidCharacters(str: string): boolean {
	// Angle brackets, javascript: URLs and inline handlers. The bare word
	// "script" is allowed again (audit B2-19: it rejected "Descripta").
	const blockedPattern = /<|>|javascript:|on\w+\s*=/i;
	return !blockedPattern.test(str);
}


export function validateUpdateUser(input: UpdateUserValidationInput): string | null {
	const { nickname, discord } = input;

	if (nickname !== undefined && typeof nickname !== "string") {
		return "Invalid nickname format";
	}

	if (discord !== undefined && typeof discord !== "string") {
		return "Invalid discord format";
	}

	if (nickname !== undefined) {
		const trimmedNickname = nickname.trim();
		if (trimmedNickname.length === 0) {
			return "The nickname cannot be empty";
		}
		if (!hasValidCharacters(trimmedNickname)) {
			return "The nickname contains invalid characters (HTML/script tags not allowed)";
		}
		if (trimmedNickname.length > 16) {
			return "The nickname has more than 16 characters";
		}
	}

	if (discord) {
		const trimmedDiscord = discord.trim();
		if (trimmedDiscord.length > 32) {
			return "The discord has more than 32 characters";
		}
		const discordPattern = /^[\w.]+$/;
		if (trimmedDiscord.length > 0 && !discordPattern.test(trimmedDiscord)) {
			return "Invalid discord username format";
		}
	}

	return null;
}
