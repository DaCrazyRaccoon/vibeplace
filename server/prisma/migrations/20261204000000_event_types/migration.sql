-- Event types (services/game-event-types.ts): a type, its settings and its
-- progress on GameEvent, the event id on event broadcasts, and three new
-- tables (clash teams, payout ledger, templates). Existing events become
-- 'classic'; no existing value changes.
ALTER TABLE `GameEvent` ADD COLUMN `type` VARCHAR(16) NOT NULL DEFAULT 'classic',
    ADD COLUMN `config` MEDIUMTEXT NULL,
    ADD COLUMN `state` MEDIUMTEXT NULL;

ALTER TABLE `SystemNotification` ADD COLUMN `eventId` INTEGER NULL;

CREATE TABLE `GameEventMember` (
    `eventId` INTEGER NOT NULL,
    `userId` INTEGER NOT NULL,
    `team` INTEGER NOT NULL,
    `joinedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `GameEventMember_eventId_team_idx`(`eventId`, `team`),
    PRIMARY KEY (`eventId`, `userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `GameEventAward` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `eventId` INTEGER NOT NULL,
    `userId` INTEGER NOT NULL,
    `kind` VARCHAR(16) NOT NULL,
    `refKey` VARCHAR(32) NOT NULL,
    `droplets` INTEGER NOT NULL,
    `pixels` INTEGER NOT NULL DEFAULT 0,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `GameEventAward_eventId_idx`(`eventId`),
    UNIQUE INDEX `GameEventAward_eventId_userId_kind_refKey_key`(`eventId`, `userId`, `kind`, `refKey`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `GameEventTarget` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `uploadId` VARCHAR(36) NOT NULL,
    `eventId` INTEGER NULL,
    `stop` INTEGER NOT NULL,
    `tileX` INTEGER NOT NULL,
    `tileY` INTEGER NOT NULL,
    `total` INTEGER NOT NULL,
    `data` MEDIUMBLOB NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `GameEventTarget_eventId_stop_idx`(`eventId`, `stop`),
    UNIQUE INDEX `GameEventTarget_uploadId_stop_tileX_tileY_key`(`uploadId`, `stop`, `tileX`, `tileY`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
