-- Rollback of 20261216000000_link_form: the tables LinkRequest and UserLink
-- move to the archive database <database>_patch_archive (nothing is dropped).
-- The pre-check stops this file before any change when the archive already
-- holds one of them.
-- Accounts that were linked by a form are no longer linked afterwards.
SET NAMES utf8mb4;
SET @archive = CONCAT(DATABASE(), '_patch_archive');
SET @stop = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = @archive AND TABLE_NAME IN ('LinkRequest', 'UserLink')),
	CONCAT(@archive, ' holds a form linking table already; move it away first'), NULL);
EXECUTE IMMEDIATE IF(@stop IS NULL, 'DO 0', CONCAT('SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Rollback of 20261216000000 stopped before any change: ', @stop, ''''));

EXECUTE IMMEDIATE CONCAT('CREATE DATABASE IF NOT EXISTS `', @archive, '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
EXECUTE IMMEDIATE CONCAT('RENAME TABLE `LinkRequest` TO `', @archive, '`.`LinkRequest`');
EXECUTE IMMEDIATE CONCAT('RENAME TABLE `UserLink` TO `', @archive, '`.`UserLink`');
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20261216000000_link_form';
