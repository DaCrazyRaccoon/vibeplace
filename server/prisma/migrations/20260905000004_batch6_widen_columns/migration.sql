-- Batch 6 (audit D19): widen columns whose accepted input exceeded their type.
-- Widening only; no value changes.
ALTER TABLE `Alliance` MODIFY `description` VARCHAR(500) NULL;
ALTER TABLE `UserNote` MODIFY `content` TEXT NOT NULL;
ALTER TABLE `Ticket` MODIFY `notes` TEXT NOT NULL;
ALTER TABLE `ProfilePicture` MODIFY `url` MEDIUMTEXT NOT NULL;
ALTER TABLE `User` MODIFY `picture` MEDIUMTEXT NULL;
