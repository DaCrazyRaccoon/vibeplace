-- When the alliance was last renamed (POST /alliance/rename): a leader can
-- rename once every 7 days. Additive.
ALTER TABLE `AllianceExtra` ADD COLUMN `renamedAt` DATETIME(3) NULL;
