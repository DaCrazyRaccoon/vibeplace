-- Events extra (services/event-history.ts, services/event-poll.ts): the final
-- picture of an ended event, and the community polls on the next mosaic
-- template with their options and votes. Four new tables; nothing existing
-- changes.
CREATE TABLE `GameEventImage` (
    `eventId` INTEGER NOT NULL,
    `image` MEDIUMBLOB NOT NULL,
    `width` INTEGER NOT NULL,
    `height` INTEGER NOT NULL,
    `hash` CHAR(64) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`eventId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `EventPoll` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `title` VARCHAR(120) NOT NULL,
    `closesAt` DATETIME(3) NOT NULL,
    `closedAt` DATETIME(3) NULL,
    `createdBy` INTEGER NOT NULL,
    `winnerOptionId` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `EventPoll_closedAt_closesAt_idx`(`closedAt`, `closesAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `EventPollOption` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `pollId` INTEGER NOT NULL,
    `position` INTEGER NOT NULL,
    `title` VARCHAR(80) NOT NULL,
    `image` MEDIUMBLOB NOT NULL,
    `width` INTEGER NOT NULL,
    `height` INTEGER NOT NULL,
    `hash` CHAR(64) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `EventPollOption_pollId_position_idx`(`pollId`, `position`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `EventPollVote` (
    `pollId` INTEGER NOT NULL,
    `userId` INTEGER NOT NULL,
    `optionId` INTEGER NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `EventPollVote_pollId_optionId_idx`(`pollId`, `optionId`),
    INDEX `EventPollVote_userId_idx`(`userId`),
    PRIMARY KEY (`pollId`, `userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
