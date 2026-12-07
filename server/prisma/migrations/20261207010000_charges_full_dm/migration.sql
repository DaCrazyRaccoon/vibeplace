-- "Charges are full" Discord DM (routes/bot.ts, POST /bot/charges-full/claim):
-- the player's opt-in switch, off for everyone, and the time of the last DM.
-- Two new columns and one index; nothing existing changes.
ALTER TABLE `User` ADD COLUMN `chargesFullDm` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `chargesFullNotifiedAt` DATETIME(3) NULL;
CREATE INDEX `User_chargesFullDm_idx` ON `User`(`chargesFullDm`);
