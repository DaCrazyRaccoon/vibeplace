-- Rollback of 20260719000005_notification_delete_events: the table
-- SystemNotificationHidden moves to the archive database
-- <database>_patch_archive (its foreign key goes first); the sticky-event
-- columns of SystemNotification go to the archive table
-- SystemNotification_sticky; then those columns and their index are dropped.
-- The pre-check stops this file before any change when the archive already
-- holds one of these tables.
SET NAMES utf8mb4;
SET @archive = CONCAT(DATABASE(), '_patch_archive');
SET @stop = CONCAT_WS('; ',
	(SELECT IF(COUNT(*) = 0, NULL, CONCAT(@archive, '.SystemNotificationHidden exists already')) FROM information_schema.TABLES WHERE TABLE_SCHEMA = @archive AND TABLE_NAME = 'SystemNotificationHidden'),
	(SELECT IF(COUNT(*) = 0, NULL, CONCAT(@archive, '.SystemNotification_sticky exists already')) FROM information_schema.TABLES WHERE TABLE_SCHEMA = @archive AND TABLE_NAME = 'SystemNotification_sticky')
);
EXECUTE IMMEDIATE IF(@stop = '', 'DO 0', CONCAT('SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Rollback of 20260719000005 stopped before any change: ', @stop, '; move them away first'''));

EXECUTE IMMEDIATE CONCAT('CREATE DATABASE IF NOT EXISTS `', @archive, '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
ALTER TABLE `SystemNotificationHidden` DROP FOREIGN KEY IF EXISTS `SystemNotificationHidden_systemNotificationId_fkey`;
EXECUTE IMMEDIATE CONCAT('RENAME TABLE `SystemNotificationHidden` TO `', @archive, '`.`SystemNotificationHidden`');
EXECUTE IMMEDIATE CONCAT('CREATE TABLE `', @archive, '`.`SystemNotification_sticky` AS SELECT `id`, `sticky`, `endsAt`, `endedAt`, `endedBy` FROM `SystemNotification`');

DROP INDEX IF EXISTS `SystemNotification_sticky_endedAt_idx` ON `SystemNotification`;
ALTER TABLE `SystemNotification`
    DROP COLUMN IF EXISTS `sticky`,
    DROP COLUMN IF EXISTS `endsAt`,
    DROP COLUMN IF EXISTS `endedAt`,
    DROP COLUMN IF EXISTS `endedBy`;
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20260719000005_notification_delete_events';
