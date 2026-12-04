-- Rollback of 20260905000002_batch6_redundant_indexes: recreates the three indexes.
-- The Pixel index build reads the whole table (minutes on the production table).
SET NAMES utf8mb4;
CREATE INDEX IF NOT EXISTS `Pixel_season_tileX_tileY_idx` ON `Pixel`(`season`, `tileX`, `tileY`);
CREATE INDEX IF NOT EXISTS `UserRegionStats_userId_idx` ON `UserRegionStats`(`userId`);
CREATE INDEX IF NOT EXISTS `UserRegionStats_regionCityId_idx` ON `UserRegionStats`(`regionCityId`);
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20260905000002_batch6_redundant_indexes';
