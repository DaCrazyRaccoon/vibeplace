-- Ticket conversation (services/ticket-message.ts): staff write to the player
-- who reported, the player answers, and staff keep notes only staff see.
-- Additive.
CREATE TABLE `TicketMessage` (
	`id` INT NOT NULL AUTO_INCREMENT,
	`ticketId` VARCHAR(191) NOT NULL,
	`authorId` INT NOT NULL,
	`kind` VARCHAR(16) NOT NULL,
	`body` TEXT NOT NULL,
	`createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	PRIMARY KEY (`id`),
	INDEX `TicketMessage_ticketId_id_idx` (`ticketId`, `id`),
	INDEX `TicketMessage_authorId_idx` (`authorId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Tickets of the Discord server, copied here by the bot (services/discord-ticket.ts),
-- and the replies staff write on the website.
CREATE TABLE `DiscordTicket` (
	`id` INT NOT NULL,
	`category` VARCHAR(40) NOT NULL,
	`site` VARCHAR(100) NULL,
	`openerId` VARCHAR(32) NOT NULL,
	`openerName` VARCHAR(100) NOT NULL,
	`siteUserId` INT NULL,
	`answers` TEXT NOT NULL,
	`status` VARCHAR(16) NOT NULL,
	`claimedBy` VARCHAR(100) NULL,
	`closedBy` VARCHAR(100) NULL,
	`closeReason` VARCHAR(300) NULL,
	`createdAt` DATETIME(3) NOT NULL,
	`closedAt` DATETIME(3) NULL,
	PRIMARY KEY (`id`),
	INDEX `DiscordTicket_status_createdAt_idx` (`status`, `createdAt`),
	INDEX `DiscordTicket_siteUserId_idx` (`siteUserId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `DiscordTicketMessage` (
	`id` INT NOT NULL AUTO_INCREMENT,
	`ticketId` INT NOT NULL,
	`discordId` VARCHAR(32) NULL,
	`kind` VARCHAR(16) NOT NULL,
	`authorName` VARCHAR(100) NOT NULL,
	`siteUserId` INT NULL,
	`body` TEXT NOT NULL,
	`files` MEDIUMTEXT NULL,
	`embeds` MEDIUMTEXT NULL,
	`replyTo` VARCHAR(32) NULL,
	`forwarded` BOOLEAN NOT NULL DEFAULT false,
	`editedAt` DATETIME(3) NULL,
	`deletedAt` DATETIME(3) NULL,
	`state` VARCHAR(16) NOT NULL DEFAULT 'sent',
	`createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	PRIMARY KEY (`id`),
	UNIQUE INDEX `DiscordTicketMessage_discordId_key` (`discordId`),
	INDEX `DiscordTicketMessage_ticketId_createdAt_idx` (`ticketId`, `createdAt`),
	INDEX `DiscordTicketMessage_state_idx` (`state`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
