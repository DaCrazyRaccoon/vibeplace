-- The template of an alliance (services/alliance-template.ts): a copy of an
-- account template, one row per alliance. A new table only; nothing existing changes.
CREATE TABLE `AllianceTemplate` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `allianceId` INTEGER NOT NULL,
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
    `setByUserId` INTEGER NOT NULL,
    `setAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `AllianceTemplate_allianceId_key`(`allianceId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
