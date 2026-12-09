-- Rollback of 20261210000000_custom_colors: the tables PaletteColor and
-- UserColor move to the archive database <database>_patch_archive (nothing
-- is dropped). The pre-check stops this file before any change when the
-- archive already holds one of them.
-- UserTemplate.disabled stays VARCHAR(1024): narrowing it could cut a stored
-- list, and the rollback of 20261207000000_user_templates moves the whole
-- table to the archive anyway.
-- Pixel rows painted with a custom colour (colorId 64 and above) stay as
-- they are; upstream code does not know these ids and draws them transparent.
SET NAMES utf8mb4;
SET @archive = CONCAT(DATABASE(), '_patch_archive');
SET @stop = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = @archive AND TABLE_NAME IN ('PaletteColor', 'UserColor')),
	CONCAT(@archive, ' holds PaletteColor or UserColor already; move them away first'), NULL);
EXECUTE IMMEDIATE IF(@stop IS NULL, 'DO 0', CONCAT('SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Rollback of 20261210000000 stopped before any change: ', @stop, ''''));

EXECUTE IMMEDIATE CONCAT('CREATE DATABASE IF NOT EXISTS `', @archive, '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
EXECUTE IMMEDIATE CONCAT('RENAME TABLE `PaletteColor` TO `', @archive, '`.`PaletteColor`');
EXECUTE IMMEDIATE CONCAT('RENAME TABLE `UserColor` TO `', @archive, '`.`UserColor`');
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20261210000000_custom_colors';
