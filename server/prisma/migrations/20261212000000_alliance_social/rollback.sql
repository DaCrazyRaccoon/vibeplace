-- Rollback of 20261212000000_alliance_social: the tables AllianceMessage,
-- AllianceActivity, AllianceJoinRequest and AllianceMemberPref move to the
-- archive database <database>_patch_archive (nothing is dropped). The columns
-- AllianceExtra.acceptRequests and levelSeen and AllianceInvite.expiresAt,
-- maxUses and uses are dropped after their values went to the archive tables
-- AllianceExtra_social and AllianceInvite_social. The pre-check stops this
-- file before any change when the archive already holds one of these tables.
-- Invite links keep working without their limits.
SET NAMES utf8mb4;
SET @archive = CONCAT(DATABASE(), '_patch_archive');
SET @stop = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = @archive AND TABLE_NAME IN ('AllianceMessage', 'AllianceActivity', 'AllianceJoinRequest', 'AllianceMemberPref', 'AllianceExtra_social', 'AllianceInvite_social')),
	CONCAT(@archive, ' holds an alliance social table already; move it away first'), NULL);
EXECUTE IMMEDIATE IF(@stop IS NULL, 'DO 0', CONCAT('SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Rollback of 20261212000000 stopped before any change: ', @stop, ''''));

EXECUTE IMMEDIATE CONCAT('CREATE DATABASE IF NOT EXISTS `', @archive, '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
EXECUTE IMMEDIATE CONCAT('RENAME TABLE `AllianceMessage` TO `', @archive, '`.`AllianceMessage`');
EXECUTE IMMEDIATE CONCAT('RENAME TABLE `AllianceActivity` TO `', @archive, '`.`AllianceActivity`');
EXECUTE IMMEDIATE CONCAT('RENAME TABLE `AllianceJoinRequest` TO `', @archive, '`.`AllianceJoinRequest`');
EXECUTE IMMEDIATE CONCAT('RENAME TABLE `AllianceMemberPref` TO `', @archive, '`.`AllianceMemberPref`');
EXECUTE IMMEDIATE CONCAT('CREATE TABLE `', @archive, '`.`AllianceExtra_social` AS SELECT `allianceId`, `acceptRequests`, `levelSeen` FROM `AllianceExtra`');
EXECUTE IMMEDIATE CONCAT('CREATE TABLE `', @archive, '`.`AllianceInvite_social` AS SELECT `id`, `expiresAt`, `maxUses`, `uses` FROM `AllianceInvite`');

ALTER TABLE `AllianceExtra` DROP COLUMN IF EXISTS `acceptRequests`, DROP COLUMN IF EXISTS `levelSeen`;
ALTER TABLE `AllianceInvite` DROP COLUMN IF EXISTS `expiresAt`, DROP COLUMN IF EXISTS `maxUses`, DROP COLUMN IF EXISTS `uses`;
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20261212000000_alliance_social';
