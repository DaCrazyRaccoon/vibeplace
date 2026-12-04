-- Rollback of 20260719000006_event_attachments: drops the four attachment
-- columns of SystemNotification. Their values first go to the archive
-- database <database>_patch_archive, table SystemNotification_attachments.
-- The pre-check stops this file before any change when that archive table
-- exists already.
SET NAMES utf8mb4;
SET @archive = CONCAT(DATABASE(), '_patch_archive');
SET @stop = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = @archive AND TABLE_NAME = 'SystemNotification_attachments'),
	CONCAT(@archive, '.SystemNotification_attachments exists already; move it away first'), NULL);
EXECUTE IMMEDIATE IF(@stop IS NULL, 'DO 0', CONCAT('SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Rollback of 20260719000006 stopped before any change: ', @stop, ''''));

EXECUTE IMMEDIATE CONCAT('CREATE DATABASE IF NOT EXISTS `', @archive, '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
EXECUTE IMMEDIATE CONCAT('CREATE TABLE `', @archive, '`.`SystemNotification_attachments` AS SELECT `id`, `locationLat`, `locationLng`, `locationZoom`, `templateCode` FROM `SystemNotification` WHERE `locationLat` IS NOT NULL OR `locationLng` IS NOT NULL OR `locationZoom` IS NOT NULL OR `templateCode` IS NOT NULL');

ALTER TABLE `SystemNotification`
    DROP COLUMN IF EXISTS `locationLat`,
    DROP COLUMN IF EXISTS `locationLng`,
    DROP COLUMN IF EXISTS `locationZoom`,
    DROP COLUMN IF EXISTS `templateCode`;
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20260719000006_event_attachments';
