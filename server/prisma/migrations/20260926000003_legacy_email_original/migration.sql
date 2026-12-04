-- Phase 3 Batch 3 (audit D-4): upstream stored an email as the player typed
-- it; the boot sweep encrypts the normalised address (trimmed, lower case).
-- When the two differ, the sweep keeps the exact original text here, also
-- encrypted (schema.prisma model LegacyEmailOriginal), so that
-- scripts/return-to-upstream.ts can put it back byte for byte.
CREATE TABLE `LegacyEmailOriginal` (
    `userId` INTEGER NOT NULL,
    `email` TEXT NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
