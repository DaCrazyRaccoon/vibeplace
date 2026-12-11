-- Alliance social features (services/alliance-social.ts): the alliance chat,
-- the activity feed, join requests, each member's choice to hide the alliance
-- template, the "accept join requests" setting and the announced level of an
-- alliance, and limits on invite links. Four new tables and five new columns
-- with defaults; nothing existing changes.
CREATE TABLE `AllianceMessage` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `allianceId` INTEGER NOT NULL,
    `userId` INTEGER NOT NULL,
    `body` VARCHAR(300) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `deletedBy` INTEGER NULL,

    INDEX `AllianceMessage_allianceId_id_idx`(`allianceId`, `id`),
    INDEX `AllianceMessage_userId_idx`(`userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `AllianceActivity` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `allianceId` INTEGER NOT NULL,
    `kind` VARCHAR(24) NOT NULL,
    `userId` INTEGER NULL,
    `data` VARCHAR(255) NOT NULL DEFAULT '{}',
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `AllianceActivity_allianceId_id_idx`(`allianceId`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `AllianceJoinRequest` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `allianceId` INTEGER NOT NULL,
    `userId` INTEGER NOT NULL,
    `message` VARCHAR(200) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `AllianceJoinRequest_userId_allianceId_key`(`userId`, `allianceId`),
    INDEX `AllianceJoinRequest_allianceId_id_idx`(`allianceId`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `AllianceMemberPref` (
    `userId` INTEGER NOT NULL,
    `templateHidden` BOOLEAN NOT NULL DEFAULT false,

    PRIMARY KEY (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `AllianceExtra` ADD COLUMN `acceptRequests` BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN `levelSeen` INTEGER NOT NULL DEFAULT 1;

ALTER TABLE `AllianceInvite` ADD COLUMN `expiresAt` DATETIME(3) NULL,
    ADD COLUMN `maxUses` INTEGER NULL,
    ADD COLUMN `uses` INTEGER NOT NULL DEFAULT 0;
