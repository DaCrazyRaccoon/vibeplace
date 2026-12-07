-- Templates saved to the account (services/user-templates.ts): the uploaded
-- picture and its place on the canvas. A new table only; nothing existing changes.
CREATE TABLE `UserTemplate` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `userId` INTEGER NOT NULL,
    `name` VARCHAR(200) NOT NULL,
    `imageMime` VARCHAR(32) NOT NULL,
    `image` MEDIUMBLOB NOT NULL,
    `imageHash` CHAR(64) NOT NULL,
    `naturalW` INTEGER NOT NULL,
    `naturalH` INTEGER NOT NULL,
    `gx` INTEGER NOT NULL,
    `gy` INTEGER NOT NULL,
    `w` INTEGER NOT NULL,
    `h` INTEGER NOT NULL,
    `opacity` DOUBLE NOT NULL,
    `visible` BOOLEAN NOT NULL,
    `locked` BOOLEAN NOT NULL,
    `aspectLock` BOOLEAN NOT NULL,
    `easyPaint` BOOLEAN NOT NULL DEFAULT false,
    `disabled` VARCHAR(255) NOT NULL,
    `sortOrder` INTEGER NOT NULL DEFAULT 0,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `UserTemplate_userId_idx`(`userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
