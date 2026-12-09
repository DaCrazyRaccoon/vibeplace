-- Alliance additions (services/alliance-additions.ts): the treasury and its
-- ledger, the public headquarters flag, avatar and banner pictures, the
-- claims of goals and missions, and the headquarters cashback counter.
-- Five new tables; nothing existing changes.
CREATE TABLE `AllianceExtra` (
    `allianceId` INTEGER NOT NULL,
    `treasury` INTEGER NOT NULL DEFAULT 0,
    `hqPublic` BOOLEAN NOT NULL DEFAULT false,

    PRIMARY KEY (`allianceId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `AllianceLedger` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `allianceId` INTEGER NOT NULL,
    `userId` INTEGER NOT NULL,
    `kind` VARCHAR(16) NOT NULL,
    `amount` INTEGER NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `AllianceLedger_allianceId_id_idx`(`allianceId`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `AllianceImage` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `allianceId` INTEGER NOT NULL,
    `kind` VARCHAR(8) NOT NULL,
    `mime` VARCHAR(32) NOT NULL,
    `image` MEDIUMBLOB NOT NULL,
    `hash` CHAR(64) NOT NULL,
    `setByUserId` INTEGER NOT NULL,
    `setAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `AllianceImage_allianceId_kind_key`(`allianceId`, `kind`),
    INDEX `AllianceImage_hash_idx`(`hash`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `AllianceClaim` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `userId` INTEGER NOT NULL,
    `claimKey` VARCHAR(32) NOT NULL,
    `period` VARCHAR(16) NOT NULL,
    `allianceId` INTEGER NOT NULL,
    `droplets` INTEGER NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `AllianceClaim_userId_claimKey_period_key`(`userId`, `claimKey`, `period`),
    INDEX `AllianceClaim_createdAt_idx`(`createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `AllianceCashback` (
    `userId` INTEGER NOT NULL,
    `pixels` INTEGER NOT NULL DEFAULT 0,

    PRIMARY KEY (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
