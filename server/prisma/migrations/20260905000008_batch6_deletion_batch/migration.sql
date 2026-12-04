-- Batch 6 (audit D11): recycle-bin batch summaries, written at wipe time. The listing used to
-- group the whole DeletedPixel table on every panel open. Backfilled from the existing bin rows.
CREATE TABLE `DeletionBatch` (
    `id` VARCHAR(191) NOT NULL,
    `cause` VARCHAR(191) NOT NULL,
    `deletedBy` INTEGER NOT NULL,
    `deletedAt` DATETIME(3) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `count` INTEGER NOT NULL,
    `minX` INTEGER NULL,
    `minY` INTEGER NULL,
    `maxX` INTEGER NULL,
    `maxY` INTEGER NULL,
    INDEX `DeletionBatch_deletedAt_idx`(`deletedAt`),
    INDEX `DeletionBatch_expiresAt_idx`(`expiresAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
INSERT INTO `DeletionBatch` (`id`, `cause`, `deletedBy`, `deletedAt`, `expiresAt`, `count`, `minX`, `minY`, `maxX`, `maxY`)
SELECT batchId, MIN(cause), MIN(deletedBy), MIN(deletedAt), MIN(expiresAt), COUNT(*),
       MIN(tileX * 1000 + x), MIN(tileY * 1000 + y), MAX(tileX * 1000 + x), MAX(tileY * 1000 + y)
FROM `DeletedPixel`
GROUP BY batchId;
