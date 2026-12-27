-- Whether other players see the player's linked Discord account, on their
-- pixels and in leaderboards (services/discord-visibility.ts). Staff always
-- see it. Additive.
ALTER TABLE `UserSocialSettings` ADD COLUMN `showDiscord` BOOLEAN NOT NULL DEFAULT true;
