-- Batch 6 (audit D13): INSERT ... ON DUPLICATE KEY UPDATE burns one auto-increment id per repaint,
-- so the signed INT counter runs out long before the table is that large. BIGINT.
-- This rebuilds both tables (ALGORITHM=COPY: reads continue, writes wait) - run it in the
-- maintenance window; the rehearsal on a copy gives the duration (RUNBOOK-DATABASE.md, Batch 6).
ALTER TABLE `Pixel` MODIFY `id` BIGINT NOT NULL AUTO_INCREMENT;
ALTER TABLE `DeletedPixel` MODIFY `id` BIGINT NOT NULL AUTO_INCREMENT;
