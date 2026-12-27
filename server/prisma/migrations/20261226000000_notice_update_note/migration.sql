-- What changed in a broadcast that was edited after it was sent, such as
-- "Tile 2 of 5 is open" (services/game-event.ts, renewStartNotice). Additive.
ALTER TABLE `SystemNotification` ADD COLUMN `updateNote` VARCHAR(160) NULL;
