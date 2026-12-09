-- The recharge of a lower-cooldown event (services/game-event.ts), in ms.
-- NULL keeps the 2 seconds every such event had before.
ALTER TABLE `GameEvent` ADD COLUMN `cooldownMs` INTEGER NULL;
