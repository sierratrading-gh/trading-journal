-- Why the manual cooldown was started: the loudest unacknowledged tilt alert at the
-- moment Start was pressed. NULL ⇒ nothing was firing (a deliberate break).
-- Nullable with no default, so existing rows keep an honest "unknown/plain break".
-- AlterTable
ALTER TABLE "cockpit_cooldown" ADD COLUMN "reasonAlertType" "CockpitAlertType";
