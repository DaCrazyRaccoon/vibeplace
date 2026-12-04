-- Email becomes encrypted-at-rest ciphertext; a deterministic hash column
-- takes over uniqueness/lookup duties.
DROP INDEX `User_email_key` ON `User`;

-- AlterTable
ALTER TABLE `User` MODIFY `email` TEXT NULL,
    ADD COLUMN `emailHash` VARCHAR(191) NULL;

-- CreateIndex
CREATE UNIQUE INDEX `User_emailHash_key` ON `User`(`emailHash`);
