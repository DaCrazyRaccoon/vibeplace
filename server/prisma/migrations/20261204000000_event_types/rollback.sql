-- Rollback of 20261204000000_event_types: the tables GameEventMember,
-- GameEventAward and GameEventTarget move to the archive database
-- <database>_patch_archive (nothing in them is dropped), then the new columns
-- of GameEvent and SystemNotification are removed. Their values first go to
-- the archive tables GameEvent_types and SystemNotification_eventId. Events
-- of another type than 'classic' stay as rows without type, settings and
-- progress, so end them before this runs. The pre-check stops this file before any change
-- when the archive already holds one of the tables or a typed event is
-- still running.
SET NAMES utf8mb4;
SET @archive = CONCAT(DATABASE(), '_patch_archive');
SET @stop = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = @archive AND TABLE_NAME IN ('GameEventMember', 'GameEventAward', 'GameEventTarget', 'GameEvent_types', 'SystemNotification_eventId')),
	CONCAT(@archive, ' holds GameEventMember, GameEventAward, GameEventTarget, GameEvent_types or SystemNotification_eventId already; move them away first'), NULL);
SET @stop = IF(@stop IS NULL AND EXISTS (SELECT 1 FROM `GameEvent` WHERE `type` <> 'classic' AND `endedAt` IS NULL),
	'an event of another type than classic has not ended; end it first', @stop);
EXECUTE IMMEDIATE IF(@stop IS NULL, 'DO 0', CONCAT('SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Rollback of 20261204000000 stopped before any change: ', @stop, ''''));

EXECUTE IMMEDIATE CONCAT('CREATE DATABASE IF NOT EXISTS `', @archive, '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
EXECUTE IMMEDIATE CONCAT('RENAME TABLE `GameEventMember` TO `', @archive, '`.`GameEventMember`');
EXECUTE IMMEDIATE CONCAT('RENAME TABLE `GameEventAward` TO `', @archive, '`.`GameEventAward`');
EXECUTE IMMEDIATE CONCAT('RENAME TABLE `GameEventTarget` TO `', @archive, '`.`GameEventTarget`');
EXECUTE IMMEDIATE CONCAT('CREATE TABLE `', @archive, '`.`GameEvent_types` AS SELECT `id`, `type`, `config`, `state` FROM `GameEvent` WHERE `type` <> ''classic'' OR `config` IS NOT NULL OR `state` IS NOT NULL');
EXECUTE IMMEDIATE CONCAT('CREATE TABLE `', @archive, '`.`SystemNotification_eventId` AS SELECT `id`, `eventId` FROM `SystemNotification` WHERE `eventId` IS NOT NULL');
ALTER TABLE `SystemNotification` DROP COLUMN `eventId`;
ALTER TABLE `GameEvent` DROP COLUMN `type`, DROP COLUMN `config`, DROP COLUMN `state`;
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20261204000000_event_types';
