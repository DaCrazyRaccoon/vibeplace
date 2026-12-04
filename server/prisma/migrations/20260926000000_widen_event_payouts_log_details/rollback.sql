-- Rollback of 20260926000000_widen_event_payouts_log_details: back to TEXT.
-- TEXT cannot hold a value longer than 65,535 bytes, so the pre-check counts
-- such values and stops this file BEFORE any change when a count is not 0.
-- Then keep the wide columns (a full backup is the way back).
SET NAMES utf8mb4;
SET @stop = CONCAT_WS('; ',
	(SELECT IF(COUNT(*) = 0, NULL, CONCAT(COUNT(*), ' GameEvent.payouts value(s) longer than 65535 bytes')) FROM `GameEvent` WHERE LENGTH(`payouts`) > 65535),
	(SELECT IF(COUNT(*) = 0, NULL, CONCAT(COUNT(*), ' ModerationLog.details value(s) longer than 65535 bytes')) FROM `ModerationLog` WHERE LENGTH(`details`) > 65535)
);
EXECUTE IMMEDIATE IF(@stop = '', 'DO 0', CONCAT('SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Rollback of 20260926000000 stopped before any change: ', @stop, '. Keep the wide columns.'''));

ALTER TABLE `GameEvent` MODIFY `payouts` TEXT NULL;
ALTER TABLE `ModerationLog` MODIFY `details` TEXT NOT NULL;
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20260926000000_widen_event_payouts_log_details';
