-- Players online over time for the staff activity page (services/activity.ts):
-- one small row every five minutes. A new table only; nothing existing changes.
CREATE TABLE `OnlineSample` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `players` INTEGER NOT NULL,
    `streams` INTEGER NOT NULL,

    INDEX `OnlineSample_at_idx`(`at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
