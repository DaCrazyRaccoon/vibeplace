-- CreateTable
CREATE TABLE `OverviewTile` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `season` SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    `level` TINYINT UNSIGNED NOT NULL,
    `x` SMALLINT UNSIGNED NOT NULL,
    `y` SMALLINT UNSIGNED NOT NULL,
    `imageData` LONGBLOB NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `OverviewTile_season_level_x_y_key`(`season`, `level`, `x`, `y`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
