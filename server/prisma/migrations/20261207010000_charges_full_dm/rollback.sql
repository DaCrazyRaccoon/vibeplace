-- Rollback of 20261207010000_charges_full_dm: drops the columns
-- User.chargesFullDm and User.chargesFullNotifiedAt. The rows that ever had
-- the switch on first go to the archive database <database>_patch_archive
-- (table User_chargesFullDm: id, chargesFullDm, chargesFullNotifiedAt). The
-- pre-check stops this file before any change when that archive table exists
-- already.
SET NAMES utf8mb4;
SET @archive = CONCAT(DATABASE(), '_patch_archive');
SET @stop = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = @archive AND TABLE_NAME = 'User_chargesFullDm'),
	CONCAT(@archive, '.User_chargesFullDm exists already; move it away first'), NULL);
EXECUTE IMMEDIATE IF(@stop IS NULL, 'DO 0', CONCAT('SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Rollback of 20261207010000 stopped before any change: ', @stop, ''''));

EXECUTE IMMEDIATE CONCAT('CREATE DATABASE IF NOT EXISTS `', @archive, '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
EXECUTE IMMEDIATE CONCAT('CREATE TABLE `', @archive, '`.`User_chargesFullDm` AS SELECT `id`, `chargesFullDm`, `chargesFullNotifiedAt` FROM `User` WHERE `chargesFullDm` = true OR `chargesFullNotifiedAt` IS NOT NULL');

DROP INDEX IF EXISTS `User_chargesFullDm_idx` ON `User`;
ALTER TABLE `User` DROP COLUMN IF EXISTS `chargesFullNotifiedAt`;
ALTER TABLE `User` DROP COLUMN IF EXISTS `chargesFullDm`;
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20261207010000_charges_full_dm';
