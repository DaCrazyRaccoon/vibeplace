-- Appeals are one per SUSPENSION: eligibility must know when the current
-- ban/timeout began, so appeals from an earlier (since-lifted) suspension
-- don't block a fresh one. Additive column; ban()/timeout() stamp it.
ALTER TABLE `User` ADD COLUMN `suspendedAt` DATETIME(3) NULL;

-- Grandfather users who are already suspended when this deploys: treat
-- their suspension as starting now, so pre-existing appeals (whose
-- timestamps predate the marker) don't permanently block them.
UPDATE `User` SET `suspendedAt` = NOW(3) WHERE `banned` = 1 OR `timeoutUntil` > NOW(3);
