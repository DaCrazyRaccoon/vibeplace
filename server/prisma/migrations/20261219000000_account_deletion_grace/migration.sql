-- Account deletion with a grace period (services/account-deletion.ts): the
-- moment the owner asked. The account is deleted once the grace period has
-- passed; signing in before that cancels it. Additive.
ALTER TABLE `User` ADD COLUMN `deletionRequestedAt` DATETIME(3) NULL;
CREATE INDEX `User_deletionRequestedAt_idx` ON `User`(`deletionRequestedAt`);
