-- Rollback of 20261207060000_username_changed_at: drops the column
-- User.usernameChangedAt. The rows that have a time first go to the archive
-- database <database>_patch_archive (table User_usernameChangedAt: id,
-- usernameChangedAt). The pre-check stops this file before any change when
-- that archive table exists already.
SET NAMES utf8mb4;
SET @archive = CONCAT(DATABASE(), '_patch_archive');
SET @stop = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = @archive AND TABLE_NAME = 'User_usernameChangedAt'),
	CONCAT(@archive, '.User_usernameChangedAt exists already; move it away first'), NULL);
EXECUTE IMMEDIATE IF(@stop IS NULL, 'DO 0', CONCAT('SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Rollback of 20261207060000 stopped before any change: ', @stop, ''''));

EXECUTE IMMEDIATE CONCAT('CREATE DATABASE IF NOT EXISTS `', @archive, '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
EXECUTE IMMEDIATE CONCAT('CREATE TABLE `', @archive, '`.`User_usernameChangedAt` AS SELECT `id`, `usernameChangedAt` FROM `User` WHERE `usernameChangedAt` IS NOT NULL');

ALTER TABLE `User` DROP COLUMN IF EXISTS `usernameChangedAt`;
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20261207060000_username_changed_at';
