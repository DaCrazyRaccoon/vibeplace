-- Accounts that staff let paint from a listed VPN or proxy address
-- (services/vpn-allowance.ts). Additive.
CREATE TABLE `VpnAllowance` (
	`userId` INTEGER NOT NULL,
	`allowedById` INTEGER NOT NULL,
	`createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	PRIMARY KEY (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
