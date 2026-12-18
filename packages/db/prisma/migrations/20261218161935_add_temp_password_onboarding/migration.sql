-- Onboarding: temp password + forced first-login reset.
--
-- Both statements are additive with defaults, so existing rows land in the
-- "nothing pending" state and no current user is forced through a reset.
--
-- IF NOT EXISTS is deliberate. The squashed 20261024084205_init_postgres lacks it,
-- which is a recorded nit; new migrations should be re-runnable.

ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "mustChangePassword" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "tempPasswordExpiresAt" TIMESTAMP(3);
