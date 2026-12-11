-- Folders for favourite locations (routes/favorite-folders.ts) and the public
-- template gallery (services/template-gallery.ts). Three new tables and one
-- new nullable column; nothing existing changes.
ALTER TABLE `FavoriteLocation` ADD COLUMN `folderId` INTEGER NULL;

CREATE TABLE `FavoriteFolder` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `userId` INTEGER NOT NULL,
    `name` VARCHAR(24) NOT NULL,
    `position` INTEGER NOT NULL DEFAULT 0,

    INDEX `FavoriteFolder_userId_idx`(`userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `TemplateGalleryEntry` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `userId` INTEGER NOT NULL,
    `templateId` INTEGER NULL,
    `title` VARCHAR(40) NOT NULL,
    `description` VARCHAR(200) NOT NULL DEFAULT '',
    `tags` VARCHAR(120) NOT NULL DEFAULT '',
    `image` MEDIUMBLOB NOT NULL,
    `imageHash` CHAR(64) NOT NULL,
    `thumb` MEDIUMBLOB NOT NULL,
    `width` INTEGER NOT NULL,
    `height` INTEGER NOT NULL,
    `gx` INTEGER NOT NULL,
    `gy` INTEGER NOT NULL,
    `imports` INTEGER NOT NULL DEFAULT 0,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `removedBy` INTEGER NULL,
    `removedAt` DATETIME(3) NULL,

    INDEX `TemplateGalleryEntry_userId_idx`(`userId`),
    INDEX `TemplateGalleryEntry_removedBy_imports_idx`(`removedBy`, `imports`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `TemplateGalleryImport` (
    `entryId` INTEGER NOT NULL,
    `userId` INTEGER NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `TemplateGalleryImport_userId_idx`(`userId`),
    PRIMARY KEY (`entryId`, `userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
