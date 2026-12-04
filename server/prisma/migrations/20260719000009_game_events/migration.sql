-- Site events: tile-scoped painting events with droplet reward pools,
-- optional global 2s recharge, and automatic proportional payout at end.
CREATE TABLE `GameEvent` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `title` VARCHAR(191) NOT NULL,
    `message` TEXT NULL,
    `tiles` TEXT NOT NULL,
    `locationLat` DOUBLE NOT NULL,
    `locationLng` DOUBLE NOT NULL,
    `templateCode` VARCHAR(191) NULL,
    `rewardDroplets` INTEGER NOT NULL DEFAULT 0,
    `lowerCooldown` BOOLEAN NOT NULL DEFAULT false,
    `startsAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `endsAt` DATETIME(3) NOT NULL,
    `endedAt` DATETIME(3) NULL,
    `payouts` TEXT NULL,
    `createdBy` INTEGER NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `GameEvent_endsAt_idx`(`endsAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
