/*
  Warnings:

  - You are about to drop the column `commission` on the `execution` table. All the data in the column will be lost.
  - You are about to drop the column `fees` on the `execution` table. All the data in the column will be lost.

*/
-- AlterTable
ALTER TABLE "account" ADD COLUMN     "commissionProfileId" TEXT;

-- AlterTable
ALTER TABLE "execution" DROP COLUMN "commission",
DROP COLUMN "fees";

-- CreateTable
CREATE TABLE "commission_profile" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "commission_profile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commission_rate" (
    "id" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "symbolRoot" TEXT NOT NULL,
    "commission" DECIMAL(18,4) NOT NULL,
    "fee" DECIMAL(18,4) NOT NULL,

    CONSTRAINT "commission_rate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "commission_profile_name_key" ON "commission_profile"("name");

-- CreateIndex
CREATE UNIQUE INDEX "commission_rate_profileId_symbolRoot_key" ON "commission_rate"("profileId", "symbolRoot");

-- CreateIndex
CREATE INDEX "account_commissionProfileId_idx" ON "account"("commissionProfileId");

-- AddForeignKey
ALTER TABLE "account" ADD CONSTRAINT "account_commissionProfileId_fkey" FOREIGN KEY ("commissionProfileId") REFERENCES "commission_profile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commission_rate" ADD CONSTRAINT "commission_rate_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "commission_profile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
