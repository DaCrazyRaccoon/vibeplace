-- Rollback of 20260905000001_batch6_indexes: drops the added indexes (no data change).
-- Run it before the rollback of 20260905000000 (that one puts the shared names back).
SET NAMES utf8mb4;
DROP INDEX IF EXISTS `User_name_key` ON `User`;
DROP INDEX IF EXISTS `Session_userId_idx` ON `Session`;
DROP INDEX IF EXISTS `Session_expiresAt_idx` ON `Session`;
DROP INDEX IF EXISTS `PasswordResetToken_expiresAt_idx` ON `PasswordResetToken`;
DROP INDEX IF EXISTS `EmailVerificationToken_expiresAt_idx` ON `EmailVerificationToken`;
DROP INDEX IF EXISTS `Ticket_resolution_createdAt_idx` ON `Ticket`;
DROP INDEX IF EXISTS `UserRegionStats_timePeriod_idx` ON `UserRegionStats`;
DROP INDEX IF EXISTS `UserRegionStats_regionCityId_timePeriod_idx` ON `UserRegionStats`;
DROP INDEX IF EXISTS `Region_name_btree_idx` ON `Region`;
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20260905000001_batch6_indexes';
