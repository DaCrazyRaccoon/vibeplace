-- Rollback of 20261214000000_gallery_bookmarks: the tables FavoriteFolder,
-- TemplateGalleryEntry and TemplateGalleryImport move to the archive database
-- <database>_patch_archive (nothing is dropped), and the column
-- FavoriteLocation.folderId is dropped after the rows that have a folder went
-- to the archive (table FavoriteLocation_folderId: id, folderId). The
-- pre-check stops this file before any change when the archive already holds
-- one of them. The favourite locations themselves stay.
SET NAMES utf8mb4;
SET @archive = CONCAT(DATABASE(), '_patch_archive');
SET @stop = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = @archive AND TABLE_NAME IN ('FavoriteFolder', 'TemplateGalleryEntry', 'TemplateGalleryImport', 'FavoriteLocation_folderId')),
	CONCAT(@archive, ' holds a gallery or bookmark folder table already; move it away first'), NULL);
EXECUTE IMMEDIATE IF(@stop IS NULL, 'DO 0', CONCAT('SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Rollback of 20261214000000 stopped before any change: ', @stop, ''''));

EXECUTE IMMEDIATE CONCAT('CREATE DATABASE IF NOT EXISTS `', @archive, '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
EXECUTE IMMEDIATE CONCAT('RENAME TABLE `FavoriteFolder` TO `', @archive, '`.`FavoriteFolder`');
EXECUTE IMMEDIATE CONCAT('RENAME TABLE `TemplateGalleryEntry` TO `', @archive, '`.`TemplateGalleryEntry`');
EXECUTE IMMEDIATE CONCAT('RENAME TABLE `TemplateGalleryImport` TO `', @archive, '`.`TemplateGalleryImport`');
EXECUTE IMMEDIATE CONCAT('CREATE TABLE `', @archive, '`.`FavoriteLocation_folderId` AS SELECT `id`, `folderId` FROM `FavoriteLocation` WHERE `folderId` IS NOT NULL');

ALTER TABLE `FavoriteLocation` DROP COLUMN IF EXISTS `folderId`;
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20261214000000_gallery_bookmarks';
