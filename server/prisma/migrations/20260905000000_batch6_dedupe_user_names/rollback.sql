-- Rollback of 20260905000000_batch6_dedupe_user_names (Phase 3 Batch 3, audit D-2).
--
-- 1. The rename notifications that the boot checks sent (they name a login
--    that no longer exists after this rollback) move to the archive
--    database <database>_patch_archive (table Notification_renamed, a full
--    copy), then leave Notification.
-- 2. Every old name that UserNameChange recorded comes back, for each account
--    whose name is still the new one (a name changed later stays).
-- 3. UserNameChange moves to the archive database. Nothing is dropped.
--
-- Run it after the rollback of 20260905000001_batch6_indexes: the unique
-- index on User.name refuses shared names. The pre-check stops this file
-- before any change when that index still exists, when UserNameChange is
-- missing, or when the archive already holds UserNameChange or
-- Notification_renamed.
--
-- scripts/return-to-upstream.ts runs every rollback, newest first. To run
-- this file alone: npx prisma db execute --schema prisma/schema.prisma --file <this file>
-- (or the mariadb client). Stop the backend first.
SET NAMES utf8mb4;
SET @archive = CONCAT(DATABASE(), '_patch_archive');
SET @stop = CASE
	WHEN EXISTS (SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'User' AND INDEX_NAME = 'User_name_key')
		THEN 'the unique index User_name_key still exists; run the rollback of 20260905000001_batch6_indexes first'
	WHEN NOT EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'UserNameChange')
		THEN 'the table UserNameChange is missing (an older version of this migration ran here)'
	WHEN EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = @archive AND TABLE_NAME IN ('UserNameChange', 'Notification_renamed'))
		THEN CONCAT(@archive, '.UserNameChange or ', @archive, '.Notification_renamed exists already; move it away first')
	ELSE NULL END;
EXECUTE IMMEDIATE IF(@stop IS NULL, 'DO 0', CONCAT('SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Rollback of 20260905000000 stopped before any change: ', @stop, ''''));

EXECUTE IMMEDIATE CONCAT('CREATE DATABASE IF NOT EXISTS `', @archive, '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');

-- 1.
EXECUTE IMMEDIATE CONCAT('CREATE TABLE `', @archive, '`.`Notification_renamed` AS SELECT `n`.* FROM `Notification` `n` JOIN `UserNameChange` `c` ON `c`.`notificationId` = `n`.`id`');
DELETE `n` FROM `Notification` `n` JOIN `UserNameChange` `c` ON `c`.`notificationId` = `n`.`id`;

-- 2.
UPDATE `User` `u`
JOIN `UserNameChange` `c` ON `c`.`userId` = `u`.`id` AND BINARY `u`.`name` = BINARY `c`.`newName`
SET `u`.`name` = `c`.`oldName`;

-- 3.
EXECUTE IMMEDIATE CONCAT('RENAME TABLE `UserNameChange` TO `', @archive, '`.`UserNameChange`');

DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20260905000000_batch6_dedupe_user_names';
