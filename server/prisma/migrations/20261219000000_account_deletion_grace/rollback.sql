-- Rollback of 20261219000000_account_deletion_grace: the column
-- User.deletionRequestedAt is dropped after the rows with a pending request
-- went to the archive database <database>_patch_archive (table
-- User_deletionRequestedAt: id, deletionRequestedAt). The pre-check stops this
-- file before any change when the archive already holds it. Pending requests
-- are then forgotten: those accounts are not deleted.
SET NAMES utf8mb4;
SET @archive = CONCAT(DATABASE(), '_patch_archive');
SET @stop = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = @archive AND TABLE_NAME IN ('User_deletionRequestedAt')),
	CONCAT(@archive, ' holds a User_deletionRequestedAt table already; move it away first'), NULL);
EXECUTE IMMEDIATE IF(@stop IS NULL, 'DO 0', CONCAT('SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Rollback of 20261219000000 stopped before any change: ', @stop, ''''));

EXECUTE IMMEDIATE CONCAT('CREATE DATABASE IF NOT EXISTS `', @archive, '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
EXECUTE IMMEDIATE CONCAT('CREATE TABLE `', @archive, '`.`User_deletionRequestedAt` AS SELECT `id`, `deletionRequestedAt` FROM `User` WHERE `deletionRequestedAt` IS NOT NULL');

DROP INDEX IF EXISTS `User_deletionRequestedAt_idx` ON `User`;
ALTER TABLE `User` DROP COLUMN IF EXISTS `deletionRequestedAt`;
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20261219000000_account_deletion_grace';
