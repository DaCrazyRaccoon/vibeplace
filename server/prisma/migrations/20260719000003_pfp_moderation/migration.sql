-- AlterTable
ALTER TABLE `ProfilePicture` ADD COLUMN `deletedAt` DATETIME(3) NULL,
    ADD COLUMN `deletedBy` INTEGER NULL;

-- CreateIndex
CREATE INDEX `ProfilePicture_userId_deletedAt_idx` ON `ProfilePicture`(`userId`, `deletedAt`);
