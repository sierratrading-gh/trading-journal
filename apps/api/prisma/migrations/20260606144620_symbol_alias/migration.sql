-- CreateTable
CREATE TABLE "symbol_alias" (
    "rawSymbol" TEXT NOT NULL,
    "canonicalSymbol" TEXT NOT NULL,
    "decoded" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "symbol_alias_pkey" PRIMARY KEY ("rawSymbol")
);

-- CreateIndex
CREATE INDEX "symbol_alias_canonicalSymbol_idx" ON "symbol_alias"("canonicalSymbol");
