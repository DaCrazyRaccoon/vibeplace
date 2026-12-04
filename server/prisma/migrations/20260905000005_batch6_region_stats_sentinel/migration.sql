-- Batch 6 (audit D14), made lossless and reversible in Phase 3 Batch 3.
--
-- NULL inside the UserRegionStats unique key never enforced uniqueness, so a
-- first-of-day race could create two rows that were then double-incremented.
-- The three nullable key columns become NOT NULL with sentinel 0 (no city,
-- country or alliance has id 0; the leaderboard readers drop 0 like NULL).
--
-- Step 1 keeps the old data: UserRegionStats_pre_patch (schema.prisma model
-- UserRegionStatsPrePatch, ignored by the client) receives the original
-- values of every row that this migration changes or deletes: each row with
-- a NULL or a 0 in a key column, and each member of a duplicate group.
-- mergedIntoId names the row that takes the pixels of a deleted row.
-- rollback.sql restores the deleted rows, the sums and the NULLs exactly.
--
-- Step 2 merges rows that are duplicates under NULL-as-0 onto the lowest id
-- (pixels summed, latest paint kept): every per-user total stays the same.
-- Step 3 turns NULL into 0. Steps 2 and 3 are one transaction. Every step
-- finds nothing to do when it runs a second time.

-- Step 1.
CREATE TABLE IF NOT EXISTS `UserRegionStats_pre_patch` (
    `id` INTEGER NOT NULL,
    `userId` INTEGER NOT NULL,
    `regionCityId` INTEGER NULL,
    `regionCountryId` INTEGER NULL,
    `allianceId` INTEGER NULL,
    `timePeriod` DATETIME(3) NOT NULL,
    `pixelsPainted` INTEGER NOT NULL,
    `lastPaintedAt` DATETIME(3) NOT NULL,
    `mergedIntoId` INTEGER NULL,

    INDEX `UserRegionStats_pre_patch_mergedIntoId_idx`(`mergedIntoId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT IGNORE INTO `UserRegionStats_pre_patch`
    (`id`, `userId`, `regionCityId`, `regionCountryId`, `allianceId`, `timePeriod`, `pixelsPainted`, `lastPaintedAt`, `mergedIntoId`)
SELECT s.id, s.userId, s.regionCityId, s.regionCountryId, s.allianceId, s.timePeriod, s.pixelsPainted, s.lastPaintedAt,
       IF(g.keepId IS NOT NULL AND g.keepId <> s.id, g.keepId, NULL)
FROM `UserRegionStats` s
LEFT JOIN (
  SELECT MIN(id) AS keepId, userId, IFNULL(regionCityId, 0) AS c, IFNULL(regionCountryId, 0) AS k, IFNULL(allianceId, 0) AS a, timePeriod AS t
  FROM `UserRegionStats`
  GROUP BY userId, c, k, a, t
  HAVING COUNT(*) > 1
) g ON g.userId = s.userId AND g.c = IFNULL(s.regionCityId, 0) AND g.k = IFNULL(s.regionCountryId, 0)
   AND g.a = IFNULL(s.allianceId, 0) AND g.t = s.timePeriod
WHERE g.keepId IS NOT NULL
   OR s.regionCityId IS NULL OR s.regionCountryId IS NULL OR s.allianceId IS NULL
   OR s.regionCityId = 0 OR s.regionCountryId = 0 OR s.allianceId = 0;

-- Steps 2 and 3, in one transaction.
BEGIN NOT ATOMIC
  DECLARE EXIT HANDLER FOR SQLEXCEPTION BEGIN ROLLBACK; RESIGNAL; END;
  START TRANSACTION;
  UPDATE `UserRegionStats` s
  JOIN (
    SELECT MIN(id) AS keepId, SUM(pixelsPainted) AS total, MAX(lastPaintedAt) AS last
    FROM `UserRegionStats`
    GROUP BY userId, IFNULL(regionCityId, 0), IFNULL(regionCountryId, 0), IFNULL(allianceId, 0), timePeriod
    HAVING COUNT(*) > 1
  ) m ON s.id = m.keepId
  SET s.pixelsPainted = m.total, s.lastPaintedAt = m.last;
  DELETE s FROM `UserRegionStats` s
  JOIN (
    SELECT MIN(id) AS keepId, userId, IFNULL(regionCityId, 0) AS c, IFNULL(regionCountryId, 0) AS k, IFNULL(allianceId, 0) AS a, timePeriod AS t
    FROM `UserRegionStats`
    GROUP BY userId, c, k, a, t
    HAVING COUNT(*) > 1
  ) d ON s.userId = d.userId AND IFNULL(s.regionCityId, 0) = d.c AND IFNULL(s.regionCountryId, 0) = d.k
     AND IFNULL(s.allianceId, 0) = d.a AND s.timePeriod = d.t AND s.id <> d.keepId;
  UPDATE `UserRegionStats` SET `regionCityId` = 0 WHERE `regionCityId` IS NULL;
  UPDATE `UserRegionStats` SET `regionCountryId` = 0 WHERE `regionCountryId` IS NULL;
  UPDATE `UserRegionStats` SET `allianceId` = 0 WHERE `allianceId` IS NULL;
  COMMIT;
END;

-- Step 4: NOT NULL DEFAULT 0.
ALTER TABLE `UserRegionStats`
  MODIFY `regionCityId` INTEGER NOT NULL DEFAULT 0,
  MODIFY `regionCountryId` INTEGER NOT NULL DEFAULT 0,
  MODIFY `allianceId` INTEGER NOT NULL DEFAULT 0;
