-- Rollback of 20260905000005_batch6_region_stats_sentinel (Phase 3 Batch 3).
--
-- Exact inverse, from the backup table UserRegionStats_pre_patch:
--   a) each row that took the pixels of merged rows gives them back, and gets
--      its old lastPaintedAt back when it did not change since the upgrade;
--   b) every NULL that the migration turned into 0 is NULL again (only where
--      the value is still 0);
--   c) rows written after the upgrade hold 0 for "none"; upstream writes NULL;
--   d) the rows that the merge deleted return with their ids and values.
-- With no paint since the upgrade, the table is byte for byte what it was.
-- The backup table then moves to the archive database
-- <database>_patch_archive. Nothing is dropped.
--
-- The pre-check stops this file before any change when the backup table is
-- missing or the archive already holds one. a) to d) are one transaction.
SET NAMES utf8mb4;
SET @archive = CONCAT(DATABASE(), '_patch_archive');
SET @stop = CASE
	WHEN NOT EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'UserRegionStats_pre_patch')
		THEN 'the table UserRegionStats_pre_patch is missing (an older version of this migration ran here)'
	WHEN EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = @archive AND TABLE_NAME = 'UserRegionStats_pre_patch')
		THEN CONCAT(@archive, '.UserRegionStats_pre_patch exists already; move it away first')
	ELSE NULL END;
EXECUTE IMMEDIATE IF(@stop IS NULL, 'DO 0', CONCAT('SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Rollback of 20260905000005 stopped before any change: ', @stop, ''''));

EXECUTE IMMEDIATE CONCAT('CREATE DATABASE IF NOT EXISTS `', @archive, '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');

ALTER TABLE `UserRegionStats`
  MODIFY `regionCityId` INTEGER NULL,
  MODIFY `regionCountryId` INTEGER NULL,
  MODIFY `allianceId` INTEGER NULL;

START TRANSACTION;

-- a)
UPDATE `UserRegionStats` s
JOIN `UserRegionStats_pre_patch` k ON k.id = s.id
JOIN (
  SELECT mergedIntoId, SUM(pixelsPainted) AS moved, MAX(lastPaintedAt) AS last
  FROM `UserRegionStats_pre_patch`
  WHERE mergedIntoId IS NOT NULL
  GROUP BY mergedIntoId
) m ON m.mergedIntoId = s.id
SET s.lastPaintedAt = IF(s.lastPaintedAt = GREATEST(k.lastPaintedAt, m.last), k.lastPaintedAt, s.lastPaintedAt),
    s.pixelsPainted = GREATEST(s.pixelsPainted - m.moved, 0);

-- b)
UPDATE `UserRegionStats` s
JOIN `UserRegionStats_pre_patch` b ON b.id = s.id
SET s.regionCityId = IF(b.regionCityId IS NULL AND s.regionCityId = 0, NULL, s.regionCityId),
    s.regionCountryId = IF(b.regionCountryId IS NULL AND s.regionCountryId = 0, NULL, s.regionCountryId),
    s.allianceId = IF(b.allianceId IS NULL AND s.allianceId = 0, NULL, s.allianceId);

-- c) A row without a backup had no NULL and no 0 before the upgrade.
UPDATE `UserRegionStats` s
LEFT JOIN `UserRegionStats_pre_patch` b ON b.id = s.id
SET s.regionCityId = NULLIF(s.regionCityId, 0),
    s.regionCountryId = NULLIF(s.regionCountryId, 0),
    s.allianceId = NULLIF(s.allianceId, 0)
WHERE b.id IS NULL AND (s.regionCityId = 0 OR s.regionCountryId = 0 OR s.allianceId = 0);

-- d) Only where the row that took the pixels still exists (a) gave them back).
INSERT INTO `UserRegionStats` (`id`, `userId`, `regionCityId`, `regionCountryId`, `allianceId`, `timePeriod`, `pixelsPainted`, `lastPaintedAt`)
SELECT b.id, b.userId, b.regionCityId, b.regionCountryId, b.allianceId, b.timePeriod, b.pixelsPainted, b.lastPaintedAt
FROM `UserRegionStats_pre_patch` b
WHERE b.mergedIntoId IS NOT NULL
  AND EXISTS (SELECT 1 FROM `UserRegionStats` s WHERE s.id = b.mergedIntoId)
  AND NOT EXISTS (SELECT 1 FROM `UserRegionStats` s WHERE s.id = b.id)
ORDER BY b.id;

COMMIT;

EXECUTE IMMEDIATE CONCAT('RENAME TABLE `UserRegionStats_pre_patch` TO `', @archive, '`.`UserRegionStats_pre_patch`');

DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20260905000005_batch6_region_stats_sentinel';
