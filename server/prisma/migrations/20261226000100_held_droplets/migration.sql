-- Event droplets of accounts that are not linked yet, kept until they link
-- (services/held-droplets.ts, REQUIRE_LINKED_FOR_SOCIAL). Additive.
CREATE TABLE `HeldDroplets` (
	`id` INTEGER NOT NULL AUTO_INCREMENT,
	`userId` INTEGER NOT NULL,
	`eventId` INTEGER NOT NULL,
	`droplets` INTEGER NOT NULL,
	`createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`paidAt` DATETIME(3) NULL,
	INDEX `HeldDroplets_paidAt_userId_idx` (`paidAt`, `userId`),
	INDEX `HeldDroplets_eventId_idx` (`eventId`),
	PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
