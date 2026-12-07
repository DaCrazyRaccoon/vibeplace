-- Auto buy follows the account, not the browser: the store upgrade the player
-- chose to buy as soon as the droplets are there (70 or 80), NULL = off.
-- One new column; nothing existing changes.
ALTER TABLE `User` ADD COLUMN `autoBuyProduct` INTEGER NULL;
