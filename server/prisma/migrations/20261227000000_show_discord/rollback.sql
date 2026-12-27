-- Rollback of 20261227000000_show_discord: the column
-- UserSocialSettings.showDiscord is dropped after the rows that turned it off
-- went to the archive database <database>_patch_archive (table
-- UserSocialSettings_showDiscord: userId, showDiscord). The pre-check stops
-- this file before any change when the archive already holds it.
SET NAMES utf8mb4;
SET @archive = CONCAT(DATABASE(), '_patch_archive');
SET @stop = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = @archive AND TABLE_NAME IN ('UserSocialSettings_showDiscord')),
	CONCAT(@archive, ' holds a UserSocialSettings_showDiscord table already; move it away first'), NULL);
EXECUTE IMMEDIATE IF(@stop IS NULL, 'DO 0', CONCAT('SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Rollback of 20261227000000 stopped before any change: ', @stop, ''''));

EXECUTE IMMEDIATE CONCAT('CREATE DATABASE IF NOT EXISTS `', @archive, '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
EXECUTE IMMEDIATE CONCAT('CREATE TABLE `', @archive, '`.`UserSocialSettings_showDiscord` AS SELECT `userId`, `showDiscord` FROM `UserSocialSettings` WHERE `showDiscord` = false');

ALTER TABLE `UserSocialSettings` DROP COLUMN IF EXISTS `showDiscord`;
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20261227000000_show_discord';
