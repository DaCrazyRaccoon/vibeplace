-- Rollback of 20260926000001_deleted_pixel_indexes: drops the two indexes
-- (no data change).
SET NAMES utf8mb4;
DROP INDEX IF EXISTS `DeletedPixel_paintedBy_expiresAt_idx` ON `DeletedPixel`;
DROP INDEX IF EXISTS `DeletedPixel_batchId_paintedBy_idx` ON `DeletedPixel`;
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20260926000001_deleted_pixel_indexes';
