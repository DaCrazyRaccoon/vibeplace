-- Restore requests (services/restore-request.ts): a player marks a griefed
-- area and picks a canvas archive snapshot from when it looked right; staff
-- restore it from that picture in one click. Additive.
CREATE TABLE `RestoreRequest` (
	`id` INT NOT NULL AUTO_INCREMENT,
	`userId` INT NOT NULL,
	`x0` INT NOT NULL,
	`y0` INT NOT NULL,
	`x1` INT NOT NULL,
	`y1` INT NOT NULL,
	`snapshotId` VARCHAR(16) NOT NULL,
	`notes` VARCHAR(500) NOT NULL DEFAULT '',
	`image` MEDIUMBLOB NOT NULL,
	`status` VARCHAR(16) NOT NULL DEFAULT 'open',
	`resolvedBy` INT NULL,
	`resolvedAt` DATETIME(3) NULL,
	`restored` INT NULL,
	`createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	PRIMARY KEY (`id`),
	INDEX `RestoreRequest_status_createdAt_idx` (`status`, `createdAt`),
	INDEX `RestoreRequest_userId_createdAt_idx` (`userId`, `createdAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
