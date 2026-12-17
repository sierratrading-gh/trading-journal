-- The leak register (roadmap §3.4): promote recurring tilt-alert patterns into first-class,
-- lifecycle-tracked objects with an auto-computed dollar cost. `type` links a leak to a
-- tilt category (nullable ⇒ a manual leak). Cost/occurrences are computed on read from
-- cockpit_alert; only the lifecycle fields live here.
-- CreateEnum
CREATE TYPE "LeakStatus" AS ENUM ('open', 'correcting', 'fixed', 'reopened');

-- CreateTable
CREATE TABLE "leak" (
    "id" TEXT NOT NULL,
    "type" "CockpitAlertType",
    "title" TEXT NOT NULL,
    "status" "LeakStatus" NOT NULL DEFAULT 'open',
    "correction" TEXT,
    "correctionAt" TIMESTAMPTZ(3),
    "verifiedFixedAt" TIMESTAMPTZ(3),
    "cleanWeeksRequired" INTEGER NOT NULL DEFAULT 2,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "leak_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "leak_type_idx" ON "leak"("type");
