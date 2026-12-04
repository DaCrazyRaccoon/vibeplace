-- Rollback of 20260905000007_batch6_overview_versions: drops the two
-- counters of the overview cache. Their values first go to the archive
-- database <database>_patch_archive (table OverviewTile_versions).
-- The pre-check stops this file before any change when that archive table
-- exists already.
SET NAMES utf8mb4;
SET @archive = CONCAT(DATABASE(), '_patch_archive');
SET @stop = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = @archive AND TABLE_NAME = 'OverviewTile_versions'),
	CONCAT(@archive, '.OverviewTile_versions exists already; move it away first'), NULL);
EXECUTE IMMEDIATE IF(@stop IS NULL, 'DO 0', CONCAT('SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Rollback of 20260905000007 stopped before any change: ', @stop, ''''));

EXECUTE IMMEDIATE CONCAT('CREATE DATABASE IF NOT EXISTS `', @archive, '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
EXECUTE IMMEDIATE CONCAT('CREATE TABLE `', @archive, '`.`OverviewTile_versions` AS SELECT `id`, `version`, `renderedVersion` FROM `OverviewTile`');

ALTER TABLE `OverviewTile` DROP COLUMN IF EXISTS `version`, DROP COLUMN IF EXISTS `renderedVersion`;
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20260905000007_batch6_overview_versions';
