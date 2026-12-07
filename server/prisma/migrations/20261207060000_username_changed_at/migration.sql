-- Players may change their login name once per 30 days: the time of the last
-- change. One new column; nothing existing changes.
ALTER TABLE `User` ADD COLUMN `usernameChangedAt` DATETIME(3) NULL;
