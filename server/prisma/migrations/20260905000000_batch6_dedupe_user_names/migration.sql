-- Batch 6 (audit D1), rewritten in Phase 3 Batch 3 (audit D-1, D-2, D-18).
--
-- The next migration (20260905000001_batch6_indexes) adds the unique index on
-- `User`.`name`. Upstream lets several accounts share a name (the production
-- copy of 2026-09-18: 9 names over 23 accounts), so this migration first
-- gives every account a name of its own.
--
-- Names are compared the way the column and the unique index compare them
-- (utf8mb4_unicode_ci: `bob`, `Bob` and `bob ` are one name).
--
-- One account keeps the shared name: never a `deleted` account while another
-- account with the name is not deleted; then an account that is not banned;
-- then the most pixels painted; then the lowest id. Every other account keeps
-- its id, pixels and history and takes the name `<name>_<id>`, with the name
-- cut short so that the result fits the 191 characters of the column.
--
-- Every rename goes into `UserNameChange` (user id, old name, new name). The
-- boot checks send each renamed player one notification and record its id.
-- rollback.sql puts the old names back from this table.
--
-- Pre-check: when a new name equals an existing name or another new name,
-- the migration stops with error 1644 BEFORE it changes anything. Then rename
-- one of the accounts by hand, run
--   npx prisma migrate resolve --rolled-back 20260905000000_batch6_dedupe_user_names
-- and deploy again. The "pre-check query" at the end of this file is the same
-- check as a read-only query, to run on production before the deploy.

-- 1. The planned renames, in a temporary table: nothing changes yet.
CREATE TEMPORARY TABLE `_dedupe_plan` (
    `userId` INTEGER NOT NULL,
    `oldName` VARCHAR(191) NOT NULL,
    `newName` VARCHAR(191) NOT NULL,

    INDEX `_dedupe_plan_newName_idx`(`newName`),
    PRIMARY KEY (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO `_dedupe_plan` (`userId`, `oldName`, `newName`)
SELECT `ranked`.`id`, `ranked`.`name`,
       CONCAT(LEFT(`ranked`.`name`, 190 - CHAR_LENGTH(`ranked`.`id`)), '_', `ranked`.`id`)
FROM (
	SELECT
		`d`.`id`,
		`d`.`name`,
		ROW_NUMBER() OVER (
			PARTITION BY `d`.`name`
			ORDER BY (`d`.`role` = 'deleted') ASC, `d`.`banned` ASC, `d`.`pixelsPainted` DESC, `d`.`id` ASC
		) AS `rn`
	FROM `User` `d`
	JOIN (
		SELECT `name` FROM `User` GROUP BY `name` HAVING COUNT(*) > 1
	) `dup` ON `dup`.`name` = `d`.`name`
) `ranked`
WHERE `ranked`.`rn` > 1;

-- 2. Pre-check: stop before any change when a new name is not free.
SET @dedupe_collisions = (
	SELECT COUNT(*) FROM `_dedupe_plan` `p`
	WHERE EXISTS (SELECT 1 FROM `User` `u` WHERE `u`.`name` = `p`.`newName`)
	   OR EXISTS (SELECT 1 FROM `_dedupe_plan` `q` WHERE `q`.`newName` = `p`.`newName` AND `q`.`userId` <> `p`.`userId`)
);
EXECUTE IMMEDIATE IF(@dedupe_collisions = 0, 'DO 0', CONCAT(
	'SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Stopped before any change: ', @dedupe_collisions,
	' new user name(s) of the form <name>_<id> are taken already. Rename these accounts by hand (pre-check query in this migration), run prisma migrate resolve --rolled-back 20260905000000_batch6_dedupe_user_names, then deploy again.'''
));

-- 3. The record of every rename (schema.prisma model UserNameChange).
CREATE TABLE IF NOT EXISTS `UserNameChange` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `userId` INTEGER NOT NULL,
    `oldName` VARCHAR(191) NOT NULL,
    `newName` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `notifiedAt` DATETIME(3) NULL,
    `notificationId` INTEGER NULL,

    UNIQUE INDEX `UserNameChange_userId_key`(`userId`),
    INDEX `UserNameChange_notifiedAt_idx`(`notifiedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT IGNORE INTO `UserNameChange` (`userId`, `oldName`, `newName`)
SELECT `userId`, `oldName`, `newName` FROM `_dedupe_plan` ORDER BY `userId`;

-- 4. The renames: one statement, so all of them happen or none.
UPDATE `User` `u`
JOIN `UserNameChange` `c` ON `c`.`userId` = `u`.`id` AND BINARY `u`.`name` = BINARY `c`.`oldName`
SET `u`.`name` = `c`.`newName`;

DROP TEMPORARY TABLE `_dedupe_plan`;

-- Pre-check query (read only; it must return no rows):
--   SELECT p.id, p.newName FROM (
--     SELECT r.id, CONCAT(LEFT(r.name, 190 - CHAR_LENGTH(r.id)), '_', r.id) AS newName FROM (
--       SELECT d.id, d.name, ROW_NUMBER() OVER (PARTITION BY d.name
--         ORDER BY (d.role = 'deleted'), d.banned, d.pixelsPainted DESC, d.id) AS rn
--       FROM User d JOIN (SELECT name FROM User GROUP BY name HAVING COUNT(*) > 1) g ON g.name = d.name
--     ) r WHERE r.rn > 1
--   ) p WHERE EXISTS (SELECT 1 FROM User u WHERE u.name = p.newName);
