-- Rollback of 20261218000000_ticket_evidence: the column Ticket.evidence is
-- dropped after the rows that have evidence went to the archive database
-- <database>_patch_archive (table Ticket_evidence: id, evidence). The
-- pre-check stops this file before any change when the archive already holds
-- it. The tickets themselves stay.
SET NAMES utf8mb4;
SET @archive = CONCAT(DATABASE(), '_patch_archive');
SET @stop = IF(EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = @archive AND TABLE_NAME IN ('Ticket_evidence')),
	CONCAT(@archive, ' holds a Ticket_evidence table already; move it away first'), NULL);
EXECUTE IMMEDIATE IF(@stop IS NULL, 'DO 0', CONCAT('SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Rollback of 20261218000000 stopped before any change: ', @stop, ''''));

EXECUTE IMMEDIATE CONCAT('CREATE DATABASE IF NOT EXISTS `', @archive, '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
EXECUTE IMMEDIATE CONCAT('CREATE TABLE `', @archive, '`.`Ticket_evidence` AS SELECT `id`, `evidence` FROM `Ticket` WHERE `evidence` IS NOT NULL');

ALTER TABLE `Ticket` DROP COLUMN IF EXISTS `evidence`;
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20261218000000_ticket_evidence';
