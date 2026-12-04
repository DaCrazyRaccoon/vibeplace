-- Rollback of the Pixel BIGINT migration (deferred, see README.md next to
-- this file): back to INT. Same table rebuild and write pause as the forward
-- migration. The pre-check stops this file before any change when an id no
-- longer fits the signed INT range.
-- When the migration was applied under a later name, change the name in the
-- last line to that name.
SET NAMES utf8mb4;
SET @stop = CONCAT_WS('; ',
	(SELECT IF(IFNULL(MAX(`id`), 0) <= 2147483647, NULL, CONCAT('Pixel.id reaches ', MAX(`id`))) FROM `Pixel`),
	(SELECT IF(IFNULL(MAX(`id`), 0) <= 2147483647, NULL, CONCAT('DeletedPixel.id reaches ', MAX(`id`))) FROM `DeletedPixel`),
	(SELECT IF(IFNULL(MAX(`AUTO_INCREMENT`), 0) <= 2147483647, NULL, 'the next Pixel or DeletedPixel id is past the INT range')
	 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('Pixel', 'DeletedPixel'))
);
EXECUTE IMMEDIATE IF(@stop = '', 'DO 0', CONCAT('SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Rollback of the Pixel BIGINT migration stopped before any change: ', @stop, ' (INT ends at 2147483647).'''));

ALTER TABLE `Pixel` MODIFY `id` INTEGER NOT NULL AUTO_INCREMENT;
ALTER TABLE `DeletedPixel` MODIFY `id` INTEGER NOT NULL AUTO_INCREMENT;
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20260905000006_batch6_pixel_bigint';
