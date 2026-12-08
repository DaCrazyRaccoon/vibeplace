-- The map's button rail follows the account: the buttons the player chose to
-- keep in view, as a comma separated list of ids (see RAIL_BUTTONS in
-- src/routes/me.ts); NULL = the default set. One new column; nothing existing
-- changes.
ALTER TABLE `User` ADD COLUMN `railButtons` VARCHAR(100) NULL;
