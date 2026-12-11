-- Form linking: a request with the answers of a player (LinkRequest) and the
-- durable mark of an account that an admin approved (UserLink). Two new
-- tables; nothing existing changes.
CREATE TABLE `LinkRequest` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `userId` INTEGER NOT NULL,
    `answers` TEXT NOT NULL,
    `status` VARCHAR(8) NOT NULL DEFAULT 'pending',
    `staffNote` VARCHAR(200) NULL,
    `decidedBy` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `decidedAt` DATETIME(3) NULL,

    INDEX `LinkRequest_userId_id_idx`(`userId`, `id`),
    INDEX `LinkRequest_status_id_idx`(`status`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `UserLink` (
    `userId` INTEGER NOT NULL,
    `method` VARCHAR(8) NOT NULL DEFAULT 'form',
    `approvedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
