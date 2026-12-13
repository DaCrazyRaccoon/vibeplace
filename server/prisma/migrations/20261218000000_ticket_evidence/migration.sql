-- What the server saw when a report was made (services/ticket-evidence.ts):
-- the reported player's name, a small picture of the canvas around the
-- reported place, and the chat around a reported message. Additive.
ALTER TABLE `Ticket` ADD COLUMN `evidence` MEDIUMTEXT NULL;
