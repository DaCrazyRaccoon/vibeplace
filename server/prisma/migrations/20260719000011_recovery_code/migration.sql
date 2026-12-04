-- Account-recovery secret codes: generated at registration, shown to the
-- player exactly once, stored only as a bcrypt hash. Admins verify a code
-- the player supplies to prove ownership during account recovery.
-- Accounts predating this column simply have no code (NULL).
ALTER TABLE `User` ADD COLUMN `recoveryCodeHash` VARCHAR(191) NULL;
