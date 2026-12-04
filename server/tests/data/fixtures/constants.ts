/**
 * Facts shared by the synthetic fixture builders and the tests that load the
 * fixtures. No imports, so a test can read them without loading sharp or
 * bcrypt. Every value here is invented for the tests: no real password, key,
 * player, address or place.
 */

/** Password of every account in both synthetic fixtures (bcrypt, cost 10). */
export const FIXTURE_PASSWORD = "synthetic-fixture-pass";

/**
 * EMAIL_ENCRYPTION_KEY that the fixtures' ciphertexts (`enc:v1:…`) and
 * email hashes use. A test sets it before it imports the app.
 */
export const FIXTURE_EMAIL_KEY = "synthetic-fixture-email-key-not-a-secret";

/** Seed of build-preview-sample.ts (current schema). */
export const PREVIEW_SAMPLE_SEED = 20_260_923;

/** Seed of build-upstream-sample.ts (upstream 8918adc schema). */
export const UPSTREAM_SAMPLE_SEED = 8_918_000;

/** Every timestamp in the preview sample is before this instant. */
export const PREVIEW_REFERENCE_TIME = "2026-09-01T12:00:00.000Z";
