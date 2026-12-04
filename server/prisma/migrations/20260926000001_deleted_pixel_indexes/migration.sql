-- Phase 3 Batch 3 (audit P-18, P-19): two indexes on the recycle bin.
-- (paintedBy, expiresAt): the ticket browser reads the oldest bin row per
-- painter without a row lookup per bin row.
-- (batchId, paintedBy): the bin listing counts the pixels per batch and
-- painter from the index alone.
-- Additive. DeletedPixel is new with the patch (empty on an upgrade), so the
-- index builds are instant there.
CREATE INDEX `DeletedPixel_paintedBy_expiresAt_idx` ON `DeletedPixel`(`paintedBy`, `expiresAt`);
CREATE INDEX `DeletedPixel_batchId_paintedBy_idx` ON `DeletedPixel`(`batchId`, `paintedBy`);
