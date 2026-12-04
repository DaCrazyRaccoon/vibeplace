-- Batch 6 (audit D1, D2, D3, D4; Batch 3 note on Region.name): index adds only.
-- Additive and online. Pre-check before production (RUNBOOK-DATABASE.md, Batch 6):
--   SELECT name, COUNT(*) FROM User GROUP BY name HAVING COUNT(*) > 1;   -- must return no rows
CREATE UNIQUE INDEX `User_name_key` ON `User`(`name`);
CREATE INDEX `Session_userId_idx` ON `Session`(`userId`);
CREATE INDEX `Session_expiresAt_idx` ON `Session`(`expiresAt`);
CREATE INDEX `PasswordResetToken_expiresAt_idx` ON `PasswordResetToken`(`expiresAt`);
CREATE INDEX `EmailVerificationToken_expiresAt_idx` ON `EmailVerificationToken`(`expiresAt`);
CREATE INDEX `Ticket_resolution_createdAt_idx` ON `Ticket`(`resolution`, `createdAt`);
CREATE INDEX `UserRegionStats_timePeriod_idx` ON `UserRegionStats`(`timePeriod`);
CREATE INDEX `UserRegionStats_regionCityId_timePeriod_idx` ON `UserRegionStats`(`regionCityId`, `timePeriod`);
CREATE INDEX `Region_name_btree_idx` ON `Region`(`name`);
