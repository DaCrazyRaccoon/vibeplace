-- Rollback of 20260719000012_recovery_code_email: drops User.recoveryCodeEnc.
-- Its values (ciphertext) first go to the archive database
-- <database>_patch_archive, table User_recoveryCodeEnc (id, recoveryCodeEnc).
-- The pre-check stops this file before any change when that archive table
-- exists already. Stop the backend first.
SET NAMES utf8mb4;
SET @archive = CONCAT(DATABASE(), '_patch_archive');
SET @stop = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = @archive AND TABLE_NAME = 'User_recoveryCodeEnc'),
	CONCAT(@archive, '.User_recoveryCodeEnc exists already; move it away first'), NULL);
EXECUTE IMMEDIATE IF(@stop IS NULL, 'DO 0', CONCAT('SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Rollback of 20260719000012 stopped before any change: ', @stop, ''''));

EXECUTE IMMEDIATE CONCAT('CREATE DATABASE IF NOT EXISTS `', @archive, '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
EXECUTE IMMEDIATE CONCAT('CREATE TABLE `', @archive, '`.`User_recoveryCodeEnc` AS SELECT `id`, `recoveryCodeEnc` FROM `User` WHERE `recoveryCodeEnc` IS NOT NULL');

ALTER TABLE `User` DROP COLUMN IF EXISTS `recoveryCodeEnc`;
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20260719000012_recovery_code_email';
