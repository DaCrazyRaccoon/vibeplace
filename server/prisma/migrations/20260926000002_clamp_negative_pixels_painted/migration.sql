-- Phase 3 Batch 3 (audit D-13, owner answer Q12): a negative
-- User.pixelsPainted gives level NaN on the next paint (Math.pow of a
-- negative number). The production copy of 2026-09-18 has 4 such legacy rows
-- (the current writers clamp at 0). This migration sets them to 0.
--
-- The old values first go to User_pixelsPainted_pre_patch (schema.prisma
-- model UserPixelsPaintedPrePatch, ignored by the client); rollback.sql adds
-- them back. Running it a second time changes nothing.
CREATE TABLE IF NOT EXISTS `User_pixelsPainted_pre_patch` (
    `userId` INTEGER NOT NULL,
    `pixelsPainted` INTEGER NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT IGNORE INTO `User_pixelsPainted_pre_patch` (`userId`, `pixelsPainted`)
SELECT `id`, `pixelsPainted` FROM `User` WHERE `pixelsPainted` < 0 ORDER BY `id`;

UPDATE `User` `u`
JOIN `User_pixelsPainted_pre_patch` `b` ON `b`.`userId` = `u`.`id`
SET `u`.`pixelsPainted` = 0
WHERE `u`.`pixelsPainted` = `b`.`pixelsPainted`;
