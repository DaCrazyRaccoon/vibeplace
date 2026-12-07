-- Uptime for the public status page (services/uptime.ts): one small row per
-- five-minute slot the server and its database were up. A new table only;
-- nothing existing changes.
CREATE TABLE `UptimeSample` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `at` DATETIME(3) NOT NULL,
    `dbMs` INTEGER NOT NULL,

    UNIQUE INDEX `UptimeSample_at_key`(`at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
