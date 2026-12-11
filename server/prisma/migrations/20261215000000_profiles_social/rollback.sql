-- Rollback of 20261215000000_profiles_social: the tables Friendship,
-- UserSocialSettings, ProfileShowcase, UserAchievement, UserStreak and
-- StreakClaim move to the archive database <database>_patch_archive (nothing
-- is dropped). The pre-check stops this file before any change when the
-- archive already holds one of them.
-- Droplets paid for daily streaks stay with the players.
SET NAMES utf8mb4;
SET @archive = CONCAT(DATABASE(), '_patch_archive');
SET @stop = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = @archive AND TABLE_NAME IN ('Friendship', 'UserSocialSettings', 'ProfileShowcase', 'UserAchievement', 'UserStreak', 'StreakClaim')),
	CONCAT(@archive, ' holds a profiles and social table already; move it away first'), NULL);
EXECUTE IMMEDIATE IF(@stop IS NULL, 'DO 0', CONCAT('SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Rollback of 20261215000000 stopped before any change: ', @stop, ''''));

EXECUTE IMMEDIATE CONCAT('CREATE DATABASE IF NOT EXISTS `', @archive, '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
EXECUTE IMMEDIATE CONCAT('RENAME TABLE `Friendship` TO `', @archive, '`.`Friendship`');
EXECUTE IMMEDIATE CONCAT('RENAME TABLE `UserSocialSettings` TO `', @archive, '`.`UserSocialSettings`');
EXECUTE IMMEDIATE CONCAT('RENAME TABLE `ProfileShowcase` TO `', @archive, '`.`ProfileShowcase`');
EXECUTE IMMEDIATE CONCAT('RENAME TABLE `UserAchievement` TO `', @archive, '`.`UserAchievement`');
EXECUTE IMMEDIATE CONCAT('RENAME TABLE `UserStreak` TO `', @archive, '`.`UserStreak`');
EXECUTE IMMEDIATE CONCAT('RENAME TABLE `StreakClaim` TO `', @archive, '`.`StreakClaim`');
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20261215000000_profiles_social';
