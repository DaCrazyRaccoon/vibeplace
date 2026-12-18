-- Kudos (services/kudos.ts): one player thanks another. A count and an
-- achievement, no reward. Additive.
CREATE TABLE `Kudos` (
	`id` INT NOT NULL AUTO_INCREMENT,
	`fromId` INT NOT NULL,
	`toId` INT NOT NULL,
	`createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	PRIMARY KEY (`id`),
	INDEX `Kudos_fromId_createdAt_idx` (`fromId`, `createdAt`),
	INDEX `Kudos_toId_fromId_createdAt_idx` (`toId`, `fromId`, `createdAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
