-- Sticky event broadcasts: pinned for everyone until ended manually or at endsAt.
ALTER TABLE `SystemNotification`
    ADD COLUMN `sticky` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `endsAt` DATETIME(3) NULL,
    ADD COLUMN `endedAt` DATETIME(3) NULL,
    ADD COLUMN `endedBy` INTEGER NULL;

-- CreateIndex
CREATE INDEX `SystemNotification_sticky_endedAt_idx` ON `SystemNotification`(`sticky`, `endedAt`);

-- CreateTable: per-user dismissal of broadcasts ("delete" for one player).
CREATE TABLE `SystemNotificationHidden` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `systemNotificationId` INTEGER NOT NULL,
    `userId` INTEGER NOT NULL,
    `hiddenAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `SystemNotificationHidden_systemNotificationId_userId_key`(`systemNotificationId`, `userId`),
    INDEX `SystemNotificationHidden_userId_idx`(`userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `SystemNotificationHidden` ADD CONSTRAINT `SystemNotificationHidden_systemNotificationId_fkey` FOREIGN KEY (`systemNotificationId`) REFERENCES `SystemNotification`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
