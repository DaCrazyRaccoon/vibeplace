-- Anti-bot layer (services/antibot.ts): paint log, staff review flags and
-- signup signals. Three new tables; no existing table changes.
CREATE TABLE `PaintEvent` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `userId` INTEGER NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `tileX` INTEGER NOT NULL,
    `tileY` INTEGER NOT NULL,
    `pixels` INTEGER NOT NULL,
    `minX` INTEGER NOT NULL,
    `minY` INTEGER NOT NULL,
    `maxX` INTEGER NOT NULL,
    `maxY` INTEGER NOT NULL,
    `ipKey` CHAR(16) NULL,
    `deviceId` VARCHAR(32) NULL,
    `commitId` VARCHAR(40) NULL,

    INDEX `PaintEvent_userId_createdAt_idx`(`userId`, `createdAt`),
    INDEX `PaintEvent_tileX_tileY_createdAt_idx`(`tileX`, `tileY`, `createdAt`),
    INDEX `PaintEvent_createdAt_idx`(`createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `BotFlag` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `userId` INTEGER NOT NULL,
    `kind` VARCHAR(16) NOT NULL,
    `status` VARCHAR(16) NOT NULL DEFAULT 'open',
    `hits` INTEGER NOT NULL DEFAULT 1,
    `details` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `resolvedById` INTEGER NULL,
    `resolvedAt` DATETIME(3) NULL,
    `note` VARCHAR(500) NULL,

    INDEX `BotFlag_status_createdAt_idx`(`status`, `createdAt`),
    INDEX `BotFlag_userId_kind_status_idx`(`userId`, `kind`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `AccountSignal` (
    `userId` INTEGER NOT NULL,
    `emailCanonHash` CHAR(64) NULL,
    `registrationIpKey` CHAR(16) NULL,
    `registrationDeviceId` VARCHAR(32) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `AccountSignal_emailCanonHash_idx`(`emailCanonHash`),
    INDEX `AccountSignal_registrationIpKey_createdAt_idx`(`registrationIpKey`, `createdAt`),
    INDEX `AccountSignal_registrationDeviceId_idx`(`registrationDeviceId`),
    PRIMARY KEY (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
