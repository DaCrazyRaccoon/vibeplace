-- Rollback of 20260905000009_batch6_ban_provenance: drops the column
-- User.bannedViaUserId. Its values first go to the archive database
-- <database>_patch_archive (table User_bannedViaUserId: id, bannedViaUserId).
-- The pre-check stops this file before any change when that archive table
-- exists already.
SET NAMES utf8mb4;
SET @archive = CONCAT(DATABASE(), '_patch_archive');
SET @stop = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = @archive AND TABLE_NAME = 'User_bannedViaUserId'),
	CONCAT(@archive, '.User_bannedViaUserId exists already; move it away first'), NULL);
EXECUTE IMMEDIATE IF(@stop IS NULL, 'DO 0', CONCAT('SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Rollback of 20260905000009 stopped before any change: ', @stop, ''''));

EXECUTE IMMEDIATE CONCAT('CREATE DATABASE IF NOT EXISTS `', @archive, '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
EXECUTE IMMEDIATE CONCAT('CREATE TABLE `', @archive, '`.`User_bannedViaUserId` AS SELECT `id`, `bannedViaUserId` FROM `User` WHERE `bannedViaUserId` IS NOT NULL');

DROP INDEX IF EXISTS `User_bannedViaUserId_idx` ON `User`;
ALTER TABLE `User` DROP COLUMN IF EXISTS `bannedViaUserId`;
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20260905000009_batch6_ban_provenance';
