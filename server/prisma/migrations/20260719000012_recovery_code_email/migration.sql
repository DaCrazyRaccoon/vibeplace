-- Emailed recovery-code copies: alongside the bcrypt hash (verification),
-- store the code AES-encrypted with EMAIL_ENCRYPTION_KEY (same scheme as
-- linked emails) so a copy can be mailed once the player verifies their
-- address. NULL for accounts that predate recovery codes or servers
-- without the encryption key.
ALTER TABLE `User` ADD COLUMN `recoveryCodeEnc` TEXT NULL;
