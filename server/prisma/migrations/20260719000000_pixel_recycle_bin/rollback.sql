-- Rollback of 20260719000000_pixel_recycle_bin: the recycle bin DeletedPixel
-- moves to the archive database <database>_patch_archive (nothing is
-- dropped). Upstream has no bin: the pixels in it stay off the canvas, and
-- the archive keeps them. The pre-check stops this file before any change
-- when the archive already holds a DeletedPixel table.
SET NAMES utf8mb4;
SET @archive = CONCAT(DATABASE(), '_patch_archive');
SET @stop = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = @archive AND TABLE_NAME = 'DeletedPixel'),
	CONCAT(@archive, '.DeletedPixel exists already; move it away first'), NULL);
EXECUTE IMMEDIATE IF(@stop IS NULL, 'DO 0', CONCAT('SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Rollback of 20260719000000 stopped before any change: ', @stop, ''''));

EXECUTE IMMEDIATE CONCAT('CREATE DATABASE IF NOT EXISTS `', @archive, '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
EXECUTE IMMEDIATE CONCAT('RENAME TABLE `DeletedPixel` TO `', @archive, '`.`DeletedPixel`');
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20260719000000_pixel_recycle_bin';
