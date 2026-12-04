-- Rollback of 20260719000003_pfp_moderation: drops the soft-delete columns
-- of ProfilePicture and their index. Their values first go to the archive
-- database <database>_patch_archive, table ProfilePicture_deletedAt.
-- Upstream has no soft delete: a picture that moderation hid is visible to
-- its owner again. The pre-check stops this file before any change when that
-- archive table exists already.
SET NAMES utf8mb4;
SET @archive = CONCAT(DATABASE(), '_patch_archive');
SET @stop = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = @archive AND TABLE_NAME = 'ProfilePicture_deletedAt'),
	CONCAT(@archive, '.ProfilePicture_deletedAt exists already; move it away first'), NULL);
EXECUTE IMMEDIATE IF(@stop IS NULL, 'DO 0', CONCAT('SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Rollback of 20260719000003 stopped before any change: ', @stop, ''''));

EXECUTE IMMEDIATE CONCAT('CREATE DATABASE IF NOT EXISTS `', @archive, '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
EXECUTE IMMEDIATE CONCAT('CREATE TABLE `', @archive, '`.`ProfilePicture_deletedAt` AS SELECT `id`, `userId`, `deletedAt`, `deletedBy` FROM `ProfilePicture` WHERE `deletedAt` IS NOT NULL OR `deletedBy` IS NOT NULL');

DROP INDEX IF EXISTS `ProfilePicture_userId_deletedAt_idx` ON `ProfilePicture`;
ALTER TABLE `ProfilePicture` DROP COLUMN IF EXISTS `deletedAt`, DROP COLUMN IF EXISTS `deletedBy`;
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20260719000003_pfp_moderation';
