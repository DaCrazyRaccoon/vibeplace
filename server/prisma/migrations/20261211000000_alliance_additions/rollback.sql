-- Rollback of 20261211000000_alliance_additions: the tables AllianceExtra,
-- AllianceLedger, AllianceImage, AllianceClaim and AllianceCashback move to
-- the archive database <database>_patch_archive (nothing is dropped). The
-- pre-check stops this file before any change when the archive already
-- holds one of them.
-- Droplets given to a treasury stay there (in the archive); droplets paid
-- for goals, missions and the headquarters cashback stay with the players.
SET NAMES utf8mb4;
SET @archive = CONCAT(DATABASE(), '_patch_archive');
SET @stop = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = @archive AND TABLE_NAME IN ('AllianceExtra', 'AllianceLedger', 'AllianceImage', 'AllianceClaim', 'AllianceCashback')),
	CONCAT(@archive, ' holds an alliance additions table already; move it away first'), NULL);
EXECUTE IMMEDIATE IF(@stop IS NULL, 'DO 0', CONCAT('SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Rollback of 20261211000000 stopped before any change: ', @stop, ''''));

EXECUTE IMMEDIATE CONCAT('CREATE DATABASE IF NOT EXISTS `', @archive, '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
EXECUTE IMMEDIATE CONCAT('RENAME TABLE `AllianceExtra` TO `', @archive, '`.`AllianceExtra`');
EXECUTE IMMEDIATE CONCAT('RENAME TABLE `AllianceLedger` TO `', @archive, '`.`AllianceLedger`');
EXECUTE IMMEDIATE CONCAT('RENAME TABLE `AllianceImage` TO `', @archive, '`.`AllianceImage`');
EXECUTE IMMEDIATE CONCAT('RENAME TABLE `AllianceClaim` TO `', @archive, '`.`AllianceClaim`');
EXECUTE IMMEDIATE CONCAT('RENAME TABLE `AllianceCashback` TO `', @archive, '`.`AllianceCashback`');
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20261211000000_alliance_additions';
