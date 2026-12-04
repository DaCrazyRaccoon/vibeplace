-- Batch 6 (audit D16, D17): drop indexes that are a strict prefix of another index.
-- Pixel_season_tileX_tileY_idx is a prefix of the unique (season, tileX, tileY, x, y) key;
-- UserRegionStats_userId_idx is a prefix of the unique key (the FK on userId keeps using it);
-- UserRegionStats_regionCityId_idx is a prefix of (regionCityId, userId).
-- Prisma treats the first two as implied by the unique keys, so its drift check ignores them.
DROP INDEX IF EXISTS `Pixel_season_tileX_tileY_idx` ON `Pixel`;
DROP INDEX IF EXISTS `UserRegionStats_userId_idx` ON `UserRegionStats`;
DROP INDEX IF EXISTS `UserRegionStats_regionCityId_idx` ON `UserRegionStats`;
