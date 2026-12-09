-- Custom colours (utils/colors.ts, routes/palette.ts). PaletteColor holds one
-- row per colour the owner added (id 64 to 255, never reused) and one row per
-- built-in colour (1 to 63) whose name, premium flag or price the owner
-- changed. UserColor holds the premium colours a player bought that are not
-- in User.extraColorsBitmap (every id outside 32 to 63). Two new tables and a
-- wider UserTemplate.disabled (colour ids now go to 255); nothing else changes.
CREATE TABLE `PaletteColor` (
    `id` SMALLINT UNSIGNED NOT NULL,
    `name` VARCHAR(32) NOT NULL,
    `r` TINYINT UNSIGNED NOT NULL,
    `g` TINYINT UNSIGNED NOT NULL,
    `b` TINYINT UNSIGNED NOT NULL,
    `paid` BOOLEAN NOT NULL,
    `price` INTEGER NOT NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT true,
    `custom` BOOLEAN NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `UserColor` (
    `userId` INTEGER NOT NULL,
    `colorId` SMALLINT UNSIGNED NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`userId`, `colorId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `UserTemplate` MODIFY `disabled` VARCHAR(1024) NOT NULL;
