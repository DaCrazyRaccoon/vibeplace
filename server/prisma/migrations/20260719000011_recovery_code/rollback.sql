-- Rollback of 20260719000011_recovery_code: drops User.recoveryCodeHash.
-- Its values (bcrypt hashes) first go to the archive database
-- <database>_patch_archive, table User_recoveryCodeHash (id, recoveryCodeHash).
-- The pre-check stops this file before any change when that archive table
-- exists already.
SET NAMES utf8mb4;
SET @archive = CONCAT(DATABASE(), '_patch_archive');
SET @stop = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = @archive AND TABLE_NAME = 'User_recoveryCodeHash'),
	CONCAT(@archive, '.User_recoveryCodeHash exists already; move it away first'), NULL);
EXECUTE IMMEDIATE IF(@stop IS NULL, 'DO 0', CONCAT('SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Rollback of 20260719000011 stopped before any change: ', @stop, ''''));

EXECUTE IMMEDIATE CONCAT('CREATE DATABASE IF NOT EXISTS `', @archive, '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
EXECUTE IMMEDIATE CONCAT('CREATE TABLE `', @archive, '`.`User_recoveryCodeHash` AS SELECT `id`, `recoveryCodeHash` FROM `User` WHERE `recoveryCodeHash` IS NOT NULL');

ALTER TABLE `User` DROP COLUMN IF EXISTS `recoveryCodeHash`;
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20260719000011_recovery_code';
