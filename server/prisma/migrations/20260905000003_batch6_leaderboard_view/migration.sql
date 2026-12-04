-- Batch 6 (audit D18), rewritten in Phase 3 Batch 3 (audit D-5).
--
-- LeaderboardView is a cache: the warm-up job rebuilds it every minute.
-- Upstream keys it on (type, mode, entityId, regionId); regionId is never
-- written (always NULL), so that key never enforced uniqueness. The patch
-- keys it on (type, mode, entityId) with entityId NOT NULL.
--
-- The upstream table can hold rows that the new key refuses: a duplicate
-- (type, mode, entityId) from the upstream find-then-create race, or a NULL
-- entityId. So this migration does not convert rows. It renames the upstream
-- table to LeaderboardView_pre_patch (every row kept as it is; schema.prisma
-- model LeaderboardViewPrePatch, ignored by the client) and creates the new
-- table empty. The warm-up fills it within a minute after the server starts;
-- until then the view-based boards are empty. Nothing is deleted.
--
-- rollback.sql moves the new table to the archive database and renames the
-- upstream table back, so the upstream rows return byte for byte.
RENAME TABLE `LeaderboardView` TO `LeaderboardView_pre_patch`;

CREATE TABLE `LeaderboardView` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `type` VARCHAR(191) NOT NULL,
    `mode` VARCHAR(191) NOT NULL,
    `entityId` INTEGER NOT NULL,
    `rank` INTEGER NOT NULL,
    `pixelsPainted` INTEGER NOT NULL,
    `lastUpdated` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `LeaderboardView_type_mode_rank_idx`(`type`, `mode`, `rank`),
    INDEX `LeaderboardView_type_mode_pixelsPainted_idx`(`type`, `mode`, `pixelsPainted`),
    UNIQUE INDEX `LeaderboardView_type_mode_entityId_key`(`type`, `mode`, `entityId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
