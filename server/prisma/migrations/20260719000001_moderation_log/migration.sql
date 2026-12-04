-- CreateTable
CREATE TABLE `ModerationLog` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `actorId` INTEGER NOT NULL,
    `action` VARCHAR(191) NOT NULL,
    `targetUserId` INTEGER NULL,
    `details` TEXT NOT NULL,
    `image` LONGBLOB NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ModerationLog_createdAt_idx`(`createdAt`),
    INDEX `ModerationLog_actorId_createdAt_idx`(`actorId`, `createdAt`),
    INDEX `ModerationLog_targetUserId_createdAt_idx`(`targetUserId`, `createdAt`),
    INDEX `ModerationLog_action_createdAt_idx`(`action`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
