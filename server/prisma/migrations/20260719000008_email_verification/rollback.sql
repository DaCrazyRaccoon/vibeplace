-- Rollback of 20260719000008_email_verification: the table
-- EmailVerificationToken moves to the archive database
-- <database>_patch_archive; the ids of the accounts with emailVerified = 1
-- go to the archive table User_emailVerified; then the column
-- User.emailVerified is dropped. The pre-check stops this file before any
-- change when the archive already holds one of these tables.
SET NAMES utf8mb4;
SET @archive = CONCAT(DATABASE(), '_patch_archive');
SET @stop = CONCAT_WS('; ',
	(SELECT IF(COUNT(*) = 0, NULL, CONCAT(@archive, '.EmailVerificationToken exists already')) FROM information_schema.TABLES WHERE TABLE_SCHEMA = @archive AND TABLE_NAME = 'EmailVerificationToken'),
	(SELECT IF(COUNT(*) = 0, NULL, CONCAT(@archive, '.User_emailVerified exists already')) FROM information_schema.TABLES WHERE TABLE_SCHEMA = @archive AND TABLE_NAME = 'User_emailVerified')
);
EXECUTE IMMEDIATE IF(@stop = '', 'DO 0', CONCAT('SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Rollback of 20260719000008 stopped before any change: ', @stop, '; move them away first'''));

EXECUTE IMMEDIATE CONCAT('CREATE DATABASE IF NOT EXISTS `', @archive, '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
EXECUTE IMMEDIATE CONCAT('RENAME TABLE `EmailVerificationToken` TO `', @archive, '`.`EmailVerificationToken`');
EXECUTE IMMEDIATE CONCAT('CREATE TABLE `', @archive, '`.`User_emailVerified` AS SELECT `id`, `emailVerified` FROM `User` WHERE `emailVerified` = 1');

ALTER TABLE `User` DROP COLUMN IF EXISTS `emailVerified`;
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20260719000008_email_verification';
