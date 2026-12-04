-- On-site suspension appeals.
CREATE TABLE `Appeal` (
    `id` VARCHAR(191) NOT NULL,
    `userId` INTEGER NOT NULL,
    `suspension` VARCHAR(191) NOT NULL,
    `suspensionReason` VARCHAR(191) NULL,
    `message` TEXT NOT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'pending',
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `claimedById` INTEGER NULL,
    `claimedAt` DATETIME(3) NULL,
    `reviewedById` INTEGER NULL,
    `reviewedAt` DATETIME(3) NULL,
    `reviewNote` TEXT NULL,

    INDEX `Appeal_status_createdAt_idx`(`status`, `createdAt`),
    INDEX `Appeal_userId_createdAt_idx`(`userId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `Appeal` ADD CONSTRAINT `Appeal_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
