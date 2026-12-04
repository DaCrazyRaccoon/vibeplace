import dotenv from "dotenv";
dotenv.config();

/** The placeholder in .env.example: anyone who read that file could forge sessions with it. */
const EXAMPLE_JWT_SECRET = "your-secret-key";
/** 32 characters ≈ 256 bits for HS256; shorter secrets only warn (the production length is unknown). */
const RECOMMENDED_JWT_SECRET_LENGTH = 32;

/** Refuses to start without a real signing secret (audit X-24). */
function readJwtSecret(): string {
	const secret = process.env["JWT_SECRET"];
	if (!secret?.trim()) {
		throw new Error("JWT_SECRET is not defined. Set it to a long random value, for example the output of: openssl rand -base64 48");
	}
	if (secret === EXAMPLE_JWT_SECRET) {
		throw new Error(`JWT_SECRET still has the example value "${EXAMPLE_JWT_SECRET}" from .env.example. Set it to a long random value, for example the output of: openssl rand -base64 48`);
	}
	if (secret.length < RECOMMENDED_JWT_SECRET_LENGTH) {
		console.warn(`[config] JWT_SECRET is shorter than ${RECOMMENDED_JWT_SECRET_LENGTH} characters. Use a longer random value (for example: openssl rand -base64 48).`);
	}
	return secret;
}

export const JWT_SECRET: string = readJwtSecret();
