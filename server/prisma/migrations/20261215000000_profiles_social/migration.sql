-- Profiles and social: friends (Friendship, UserSocialSettings), the profile
-- showcase (ProfileShowcase), achievements (UserAchievement) and the daily
-- streak (UserStreak, StreakClaim). Six new tables; nothing existing changes.
CREATE TABLE `Friendship` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `requesterId` INTEGER NOT NULL,
    `addresseeId` INTEGER NOT NULL,
    `userLow` INTEGER NOT NULL,
    `userHigh` INTEGER NOT NULL,
    `status` VARCHAR(8) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `acceptedAt` DATETIME(3) NULL,

    INDEX `Friendship_requesterId_status_idx`(`requesterId`, `status`),
    INDEX `Friendship_addresseeId_status_idx`(`addresseeId`, `status`),
    UNIQUE INDEX `Friendship_userLow_userHigh_key`(`userLow`, `userHigh`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `UserSocialSettings` (
    `userId` INTEGER NOT NULL,
    `showOnline` BOOLEAN NOT NULL DEFAULT true,
    `allowFriendRequests` BOOLEAN NOT NULL DEFAULT true,

    PRIMARY KEY (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `ProfileShowcase` (
    `userId` INTEGER NOT NULL,
    `slot` TINYINT UNSIGNED NOT NULL,
    `title` VARCHAR(40) NOT NULL,
    `x` INTEGER NOT NULL,
    `y` INTEGER NOT NULL,
    `w` INTEGER NOT NULL,
    `h` INTEGER NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`userId`, `slot`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `UserAchievement` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `userId` INTEGER NOT NULL,
    `code` VARCHAR(24) NOT NULL,
    `tier` TINYINT UNSIGNED NOT NULL,
    `unlockedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `UserAchievement_userId_code_tier_key`(`userId`, `code`, `tier`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `UserStreak` (
    `userId` INTEGER NOT NULL,
    `current` INTEGER NOT NULL DEFAULT 0,
    `best` INTEGER NOT NULL DEFAULT 0,
    `lastDay` CHAR(10) NOT NULL,

    PRIMARY KEY (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `StreakClaim` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `userId` INTEGER NOT NULL,
    `day` CHAR(10) NOT NULL,
    `streakDay` INTEGER NOT NULL,
    `droplets` INTEGER NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `StreakClaim_userId_day_key`(`userId`, `day`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
