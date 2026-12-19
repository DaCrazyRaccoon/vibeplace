-- Rollback of 20261219000400_alliance_rename: the column AllianceExtra.renamedAt
-- is dropped after the rows that have it went to the archive database
-- <database>_patch_archive (table AllianceExtra_renamedAt: allianceId,
-- renamedAt). The pre-check stops this file before any change when the
-- archive already holds it. The names themselves stay as they are.
SET NAMES utf8mb4;
SET @archive = CONCAT(DATABASE(), '_patch_archive');
SET @stop = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = @archive AND TABLE_NAME IN ('AllianceExtra_renamedAt')),
	CONCAT(@archive, ' holds an AllianceExtra_renamedAt table already; move it away first'), NULL);
EXECUTE IMMEDIATE IF(@stop IS NULL, 'DO 0', CONCAT('SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Rollback of 20261219000400 stopped before any change: ', @stop, ''''));

EXECUTE IMMEDIATE CONCAT('CREATE DATABASE IF NOT EXISTS `', @archive, '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
EXECUTE IMMEDIATE CONCAT('CREATE TABLE `', @archive, '`.`AllianceExtra_renamedAt` AS SELECT `allianceId`, `renamedAt` FROM `AllianceExtra` WHERE `renamedAt` IS NOT NULL');

ALTER TABLE `AllianceExtra` DROP COLUMN IF EXISTS `renamedAt`;
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20261219000400_alliance_rename';
