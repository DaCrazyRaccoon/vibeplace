-- Restore from template: one row per run (the staff member and the paint
-- time of the pixels the run wrote). A pixel with that painter and time is
-- shown as painted by "Admin". One new table; nothing existing changes.
CREATE TABLE `RestoreStamp` (
    `actorId` INTEGER NOT NULL,
    `paintedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`actorId`, `paintedAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- The runs made before this migration: from their recycle bin batch, and
-- from the staff log for the runs that only filled empty spots.
INSERT IGNORE INTO `RestoreStamp` (`actorId`, `paintedAt`)
SELECT `deletedBy`, `deletedAt` FROM `DeletionBatch` WHERE `cause` = 'template-restore';

INSERT IGNORE INTO `RestoreStamp` (`actorId`, `paintedAt`)
SELECT `actorId`, STR_TO_DATE(JSON_VALUE(`details`, '$.paintedAt'), '%Y-%m-%dT%H:%i:%s.%fZ')
FROM `ModerationLog`
WHERE `action` = 'template-restore' AND JSON_VALID(`details`)
    AND JSON_VALUE(`details`, '$.paintedAt') REGEXP '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z$';
