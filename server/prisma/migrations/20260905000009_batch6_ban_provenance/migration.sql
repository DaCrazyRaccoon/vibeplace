-- Batch 6 (audit BUG-13): remember which user's ban cascaded to this one over a shared IP, so an
-- unban lifts the cascade too. NULL for every existing row; nothing else changes.
ALTER TABLE `User` ADD COLUMN `bannedViaUserId` INTEGER NULL;
CREATE INDEX `User_bannedViaUserId_idx` ON `User`(`bannedViaUserId`);
