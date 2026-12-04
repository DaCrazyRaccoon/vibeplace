-- Phase 3 Batch 3 (audit B-2): TEXT holds at most 65,535 bytes. The payout
-- summary of an event takes about 85 bytes per participant, so an event with
-- more than about 750 painters (the peak so far is 939 painters in a day)
-- fails with "Data too long" in STRICT mode and nobody is paid; the payout
-- entry of the moderation log overflows the same way. MEDIUMTEXT holds
-- 16 MB. Widening only; no value changes. Both tables are new with the patch
-- (empty on an upgrade), so the change is instant there.
ALTER TABLE `GameEvent` MODIFY `payouts` MEDIUMTEXT NULL;
ALTER TABLE `ModerationLog` MODIFY `details` MEDIUMTEXT NOT NULL;
