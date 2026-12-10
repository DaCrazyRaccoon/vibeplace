export interface UpdateUserValidationInput {
	nickname?: string;
	discord?: string;
}

/**
 * The type and Discord checks of POST /me/update. The display name rule
 * (UserService.displayNameError) is checked in UserService.updateUser,
 * because it applies only to a name that differs from the stored one.
 */
export function validateUpdateUser(input: UpdateUserValidationInput): string | null {
	const { nickname, discord } = input;

	if (nickname !== undefined && typeof nickname !== "string") {
		return "Invalid nickname format";
	}

	if (discord !== undefined && typeof discord !== "string") {
		return "Invalid discord format";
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
