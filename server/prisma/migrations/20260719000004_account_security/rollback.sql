-- Rollback of 20260719000004_account_security: User.email becomes upstream's
-- VARCHAR(191) with the unique index User_email_key again; User.emailHash is
-- dropped after its values go to the archive database
-- <database>_patch_archive (table User_emailHash: id, emailHash).
--
-- Upstream stores plaintext; the patch stores ciphertext (enc:v1:…).
-- scripts/return-to-upstream.ts decrypts every email with
-- EMAIL_ENCRYPTION_KEY BEFORE it runs this file. The pre-check stops this
-- file before any change when an email is still ciphertext, when an email is
-- longer than 191 characters, when two emails are one value for the unique
-- index (the collation ignores case and accents), or when the archive
-- already holds User_emailHash.
SET NAMES utf8mb4;
SET @archive = CONCAT(DATABASE(), '_patch_archive');
SET @stop = CONCAT_WS('; ',
	(SELECT IF(COUNT(*) = 0, NULL, CONCAT(COUNT(*), ' email(s) are still encrypted; scripts/return-to-upstream.ts decrypts them first')) FROM `User` WHERE `email` LIKE 'enc:v1:%'),
	(SELECT IF(COUNT(*) = 0, NULL, CONCAT(COUNT(*), ' email(s) are longer than 191 characters')) FROM `User` WHERE CHAR_LENGTH(`email`) > 191),
	(SELECT IF(COUNT(*) = 0, NULL, CONCAT(COUNT(*), ' email value(s) are held by more than one account for the unique index')) FROM (SELECT `email` FROM `User` WHERE `email` IS NOT NULL GROUP BY `email` HAVING COUNT(*) > 1) `d`),
	(SELECT IF(COUNT(*) = 0, NULL, CONCAT(@archive, '.User_emailHash exists already')) FROM information_schema.TABLES WHERE TABLE_SCHEMA = @archive AND TABLE_NAME = 'User_emailHash')
);
EXECUTE IMMEDIATE IF(@stop = '', 'DO 0', CONCAT('SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Rollback of 20260719000004 stopped before any change: ', @stop, ''''));

EXECUTE IMMEDIATE CONCAT('CREATE DATABASE IF NOT EXISTS `', @archive, '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
EXECUTE IMMEDIATE CONCAT('CREATE TABLE `', @archive, '`.`User_emailHash` AS SELECT `id`, `emailHash` FROM `User` WHERE `emailHash` IS NOT NULL');

DROP INDEX IF EXISTS `User_emailHash_key` ON `User`;
ALTER TABLE `User` DROP COLUMN IF EXISTS `emailHash`, MODIFY `email` VARCHAR(191) NULL;
CREATE UNIQUE INDEX `User_email_key` ON `User`(`email`);
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20260719000004_account_security';
