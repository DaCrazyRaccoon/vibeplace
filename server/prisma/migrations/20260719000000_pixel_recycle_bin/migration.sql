-- CreateTable
CREATE TABLE `DeletedPixel` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `batchId` VARCHAR(191) NOT NULL,
    `season` SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    `tileX` SMALLINT UNSIGNED NOT NULL,
    `tileY` SMALLINT UNSIGNED NOT NULL,
    `x` SMALLINT UNSIGNED NOT NULL,
    `y` SMALLINT UNSIGNED NOT NULL,
    `colorId` SMALLINT UNSIGNED NOT NULL,
    `paintedBy` INTEGER NOT NULL,
    `paintedAt` DATETIME(3) NOT NULL,
    `regionCityId` INTEGER NULL,
    `regionCountryId` INTEGER NULL,
    `deletedBy` INTEGER NOT NULL,
    `cause` VARCHAR(191) NOT NULL,
    `deletedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `expiresAt` DATETIME(3) NOT NULL,

    INDEX `DeletedPixel_batchId_idx`(`batchId`),
    INDEX `DeletedPixel_paintedBy_deletedAt_idx`(`paintedBy`, `deletedAt`),
    INDEX `DeletedPixel_expiresAt_idx`(`expiresAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
