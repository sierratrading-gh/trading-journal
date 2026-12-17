-- CreateTable
CREATE TABLE "cockpit_cooldown" (
    "id" TEXT NOT NULL DEFAULT 'active',
    "startedAtUtc" TIMESTAMPTZ(3) NOT NULL,
    "endsAtUtc" TIMESTAMPTZ(3) NOT NULL,
    "seconds" INTEGER NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "cockpit_cooldown_pkey" PRIMARY KEY ("id")
);
