-- Alliance region claims (services/region-claims.ts): once a day the alliance
-- that painted most in a city over the last 30 days holds it. Members who
-- paint in a city their alliance holds get the headquarters payback. Additive.
CREATE TABLE `AllianceRegionClaim` (
	`cityId` INT NOT NULL,
	`allianceId` INT NULL,
	`since` DATETIME(3) NULL,
	`pixels` INT NOT NULL DEFAULT 0,
	`total` INT NOT NULL DEFAULT 0,
	`challengerId` INT NULL,
	`challengerRuns` INT NOT NULL DEFAULT 0,
	`updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	PRIMARY KEY (`cityId`),
	INDEX `AllianceRegionClaim_allianceId_idx` (`allianceId`),
	INDEX `AllianceRegionClaim_updatedAt_idx` (`updatedAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
