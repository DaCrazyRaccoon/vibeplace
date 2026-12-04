-- Rollback of 20260926000003_legacy_email_original: the table
-- LegacyEmailOriginal moves to the archive database <database>_patch_archive
-- (nothing is dropped). scripts/return-to-upstream.ts reads it BEFORE this
-- file runs. The pre-check stops this file before any change when the
-- archive already holds a LegacyEmailOriginal table.
SET NAMES utf8mb4;
SET @archive = CONCAT(DATABASE(), '_patch_archive');
SET @stop = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = @archive AND TABLE_NAME = 'LegacyEmailOriginal'),
	CONCAT(@archive, '.LegacyEmailOriginal exists already; move it away first'), NULL);
EXECUTE IMMEDIATE IF(@stop IS NULL, 'DO 0', CONCAT('SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Rollback of 20260926000003 stopped before any change: ', @stop, ''''));

EXECUTE IMMEDIATE CONCAT('CREATE DATABASE IF NOT EXISTS `', @archive, '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
EXECUTE IMMEDIATE CONCAT('RENAME TABLE `LegacyEmailOriginal` TO `', @archive, '`.`LegacyEmailOriginal`');
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20260926000003_legacy_email_original';
