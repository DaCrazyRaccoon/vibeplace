-- Rollback of 20261217000000_restore_stamp: the table RestoreStamp moves to
-- the archive database <database>_patch_archive (nothing is dropped).
-- The pre-check stops this file before any change when the archive already
-- holds it.
-- Pixels written by a restore from template show the staff member again.
SET NAMES utf8mb4;
SET @archive = CONCAT(DATABASE(), '_patch_archive');
SET @stop = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = @archive AND TABLE_NAME IN ('RestoreStamp')),
	CONCAT(@archive, ' holds a RestoreStamp table already; move it away first'), NULL);
EXECUTE IMMEDIATE IF(@stop IS NULL, 'DO 0', CONCAT('SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Rollback of 20261217000000 stopped before any change: ', @stop, ''''));

EXECUTE IMMEDIATE CONCAT('CREATE DATABASE IF NOT EXISTS `', @archive, '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
EXECUTE IMMEDIATE CONCAT('RENAME TABLE `RestoreStamp` TO `', @archive, '`.`RestoreStamp`');
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20261217000000_restore_stamp';
