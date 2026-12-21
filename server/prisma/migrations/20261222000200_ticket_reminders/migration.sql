-- When staff were last reminded of a ticket that waits for them
-- (services/ticket-reminder.ts). Additive.
CREATE TABLE `TicketReminder` (
	`key` VARCHAR(64) NOT NULL,
	`remindedAt` DATETIME(3) NOT NULL,
	PRIMARY KEY (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
