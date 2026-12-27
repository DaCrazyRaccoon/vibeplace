-- Rollback of 20261226000000_notice_update_note: the column
-- SystemNotification.updateNote is dropped after the rows that have it went to
-- the archive database <database>_patch_archive (table
-- SystemNotification_updateNote: id, updateNote). The pre-check stops this
-- file before any change when the archive already holds it.
SET NAMES utf8mb4;
SET @archive = CONCAT(DATABASE(), '_patch_archive');
SET @stop = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = @archive AND TABLE_NAME IN ('SystemNotification_updateNote')),
	CONCAT(@archive, ' holds a SystemNotification_updateNote table already; move it away first'), NULL);
EXECUTE IMMEDIATE IF(@stop IS NULL, 'DO 0', CONCAT('SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Rollback of 20261226000000 stopped before any change: ', @stop, ''''));

EXECUTE IMMEDIATE CONCAT('CREATE DATABASE IF NOT EXISTS `', @archive, '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
EXECUTE IMMEDIATE CONCAT('CREATE TABLE `', @archive, '`.`SystemNotification_updateNote` AS SELECT `id`, `updateNote` FROM `SystemNotification` WHERE `updateNote` IS NOT NULL');

ALTER TABLE `SystemNotification` DROP COLUMN IF EXISTS `updateNote`;
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20261226000000_notice_update_note';
