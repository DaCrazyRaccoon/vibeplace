-- Rollback of 20260905000003_batch6_leaderboard_view (Phase 3 Batch 3, audit D-5).
--
-- One RENAME statement (atomic): the patch's LeaderboardView (a cache) goes
-- to the archive database <database>_patch_archive, and the upstream table
-- LeaderboardView_pre_patch becomes LeaderboardView again, with every row it
-- had before the upgrade. Nothing is dropped.
--
-- The pre-check stops this file before any change when
-- LeaderboardView_pre_patch is missing or the archive already holds a
-- LeaderboardView table.
SET NAMES utf8mb4;
SET @archive = CONCAT(DATABASE(), '_patch_archive');
SET @stop = CASE
	WHEN NOT EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'LeaderboardView_pre_patch')
		THEN 'the table LeaderboardView_pre_patch is missing (an older version of this migration ran here)'
	WHEN EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = @archive AND TABLE_NAME = 'LeaderboardView')
		THEN CONCAT(@archive, '.LeaderboardView exists already; move it away first')
	ELSE NULL END;
EXECUTE IMMEDIATE IF(@stop IS NULL, 'DO 0', CONCAT('SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Rollback of 20260905000003 stopped before any change: ', @stop, ''''));

EXECUTE IMMEDIATE CONCAT('CREATE DATABASE IF NOT EXISTS `', @archive, '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');

EXECUTE IMMEDIATE CONCAT('RENAME TABLE `LeaderboardView` TO `', @archive, '`.`LeaderboardView`, `LeaderboardView_pre_patch` TO `LeaderboardView`');

DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20260905000003_batch6_leaderboard_view';
