-- Event attachments: an optional map location and template share code shown
-- on sticky event notifications.
ALTER TABLE `SystemNotification`
    ADD COLUMN `locationLat` DOUBLE NULL,
    ADD COLUMN `locationLng` DOUBLE NULL,
    ADD COLUMN `locationZoom` DOUBLE NULL,
    ADD COLUMN `templateCode` VARCHAR(191) NULL;
