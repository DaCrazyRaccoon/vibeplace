-- Rollback of 20260926000002_clamp_negative_pixels_painted: adds the old
-- negative value back to each account that the migration set to 0
-- (pixelsPainted + old value: with no paint since the upgrade that is the old
-- value exactly; a later paint count stays on top of it). The backup table
-- then moves to the archive database <database>_patch_archive.
-- The pre-check stops this file before any change when the backup table is
-- missing or the archive already holds one.
SET NAMES utf8mb4;
SET @archive = CONCAT(DATABASE(), '_patch_archive');
SET @stop = CASE
	WHEN NOT EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'User_pixelsPainted_pre_patch')
		THEN 'the table User_pixelsPainted_pre_patch is missing'
	WHEN EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = @archive AND TABLE_NAME = 'User_pixelsPainted_pre_patch')
		THEN CONCAT(@archive, '.User_pixelsPainted_pre_patch exists already; move it away first')
	ELSE NULL END;
EXECUTE IMMEDIATE IF(@stop IS NULL, 'DO 0', CONCAT('SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Rollback of 20260926000002 stopped before any change: ', @stop, ''''));

EXECUTE IMMEDIATE CONCAT('CREATE DATABASE IF NOT EXISTS `', @archive, '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');

UPDATE `User` `u`
JOIN `User_pixelsPainted_pre_patch` `b` ON `b`.`userId` = `u`.`id`
SET `u`.`pixelsPainted` = `u`.`pixelsPainted` + `b`.`pixelsPainted`;

EXECUTE IMMEDIATE CONCAT('RENAME TABLE `User_pixelsPainted_pre_patch` TO `', @archive, '`.`User_pixelsPainted_pre_patch`');
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20260926000002_clamp_negative_pixels_painted';
