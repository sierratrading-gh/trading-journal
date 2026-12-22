-- Add assetClass to instrument (defaults to 'futures' for all existing CME rows)
ALTER TABLE "instrument" ADD COLUMN IF NOT EXISTS "assetClass" TEXT NOT NULL DEFAULT 'futures';

-- Create broker_connection table for encrypted multi-broker live trade sync
CREATE TABLE IF NOT EXISTS "broker_connection" (
    "id" TEXT NOT NULL,
    "brokerId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "environment" TEXT NOT NULL DEFAULT 'live',
    "statementTimezone" TEXT NOT NULL DEFAULT 'UTC',
    "pollIntervalSec" INTEGER NOT NULL DEFAULT 30,
    "backfillDays" INTEGER NOT NULL DEFAULT 30,
    "encryptedCredentials" JSONB NOT NULL,
    "cursorJson" JSONB,
    "lastSyncAt" TIMESTAMPTZ(3),
    "lastStatus" TEXT NOT NULL DEFAULT 'idle',
    "lastError" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "broker_connection_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "broker_connection_brokerId_idx" ON "broker_connection"("brokerId");
CREATE INDEX IF NOT EXISTS "broker_connection_enabled_idx" ON "broker_connection"("enabled");
