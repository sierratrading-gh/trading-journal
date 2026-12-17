-- The market-data session scope is no longer user-configurable; the app always
-- fetches the full Globex session. Drop the stored setting if present.
DELETE FROM "app_setting" WHERE "key" = 'defaultSessionScope';
