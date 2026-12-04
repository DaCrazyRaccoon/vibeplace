-- Rollback of 20260905000004_batch6_widen_columns: narrows the columns back
-- (Phase 3 Batch 3, audit D-4 f).
--
-- A narrower column cannot hold a longer value (STRICT mode refuses it and
-- the ALTER stops half-way). So the pre-check counts the values that do not
-- fit and stops this file BEFORE any change when a count is not 0. Then keep
-- the wide columns, or shorten those values by hand first.
SET NAMES utf8mb4;
SET @stop = CONCAT_WS('; ',
	(SELECT IF(COUNT(*) = 0, NULL, CONCAT(COUNT(*), ' Alliance.description value(s) longer than 191 characters')) FROM `Alliance` WHERE CHAR_LENGTH(`description`) > 191),
	(SELECT IF(COUNT(*) = 0, NULL, CONCAT(COUNT(*), ' UserNote.content value(s) longer than 191 characters')) FROM `UserNote` WHERE CHAR_LENGTH(`content`) > 191),
	(SELECT IF(COUNT(*) = 0, NULL, CONCAT(COUNT(*), ' Ticket.notes value(s) longer than 191 characters')) FROM `Ticket` WHERE CHAR_LENGTH(`notes`) > 191),
	(SELECT IF(COUNT(*) = 0, NULL, CONCAT(COUNT(*), ' ProfilePicture.url value(s) longer than 65535 bytes')) FROM `ProfilePicture` WHERE LENGTH(`url`) > 65535),
	(SELECT IF(COUNT(*) = 0, NULL, CONCAT(COUNT(*), ' User.picture value(s) longer than 65535 bytes')) FROM `User` WHERE LENGTH(`picture`) > 65535)
);
EXECUTE IMMEDIATE IF(@stop = '', 'DO 0', CONCAT('SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Rollback of 20260905000004 stopped before any change: ', @stop, '. Keep the wide columns or shorten these values first.'''));

ALTER TABLE `Alliance` MODIFY `description` VARCHAR(191) NULL;
ALTER TABLE `UserNote` MODIFY `content` VARCHAR(191) NOT NULL;
ALTER TABLE `Ticket` MODIFY `notes` VARCHAR(191) NOT NULL;
ALTER TABLE `ProfilePicture` MODIFY `url` TEXT NOT NULL;
ALTER TABLE `User` MODIFY `picture` TEXT NULL;
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20260905000004_batch6_widen_columns';
