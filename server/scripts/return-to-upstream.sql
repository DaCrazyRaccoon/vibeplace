-- Part of scripts/return-to-upstream.ts (Phase 3 Batch 3, audit D-4, owner
-- answer Q9). Do not run it alone: the script sets @since on the first line
-- and runs this file AFTER every patch rollback, when UserRegionStats has the
-- upstream keys again (NULL = no city, country or alliance).
--
-- Upstream writes every paint to UserRegionStats AND UserRegionStatsDaily,
-- with the same key and the same numbers. The patch stopped writing
-- UserRegionStatsDaily (audit D15), so its rows are missing or short for the
-- days played on the patch. This file brings them level from
-- UserRegionStats, for the stats rows that changed after @since (the start
-- of the first patch migration). A row that did not change since the deploy
-- is not read: after an upgrade without play, this file changes nothing.
--
-- Days: the patch keys a day at UTC midnight, upstream at the server's local
-- midnight. On a server in UTC they are the same.
SET NAMES utf8mb4;
START TRANSACTION;

UPDATE `UserRegionStatsDaily` d
JOIN `UserRegionStats` s
  ON d.userId = s.userId
 AND d.regionCityId <=> s.regionCityId
 AND d.regionCountryId <=> s.regionCountryId
 AND d.allianceId <=> s.allianceId
 AND d.date = s.timePeriod
SET d.pixelsPainted = GREATEST(d.pixelsPainted, s.pixelsPainted),
    d.lastPaintedAt = GREATEST(d.lastPaintedAt, s.lastPaintedAt)
WHERE s.lastPaintedAt >= @since;

INSERT INTO `UserRegionStatsDaily` (`userId`, `regionCityId`, `regionCountryId`, `allianceId`, `date`, `pixelsPainted`, `lastPaintedAt`)
SELECT s.userId, s.regionCityId, s.regionCountryId, s.allianceId, s.timePeriod, s.pixelsPainted, s.lastPaintedAt
FROM `UserRegionStats` s
WHERE s.lastPaintedAt >= @since
  AND NOT EXISTS (
    SELECT 1 FROM `UserRegionStatsDaily` d
    WHERE d.userId = s.userId
      AND d.regionCityId <=> s.regionCityId
      AND d.regionCountryId <=> s.regionCountryId
      AND d.allianceId <=> s.allianceId
      AND d.date = s.timePeriod
  )
ORDER BY s.id;

COMMIT;
