ALTER TABLE "SupplierTransaction" ADD COLUMN "purity" TEXT NOT NULL DEFAULT '24K';
ALTER TABLE "SupplierTransaction" ADD COLUMN "pureGoldWeight" DECIMAL NOT NULL DEFAULT 0;

-- Existing ledger base weights were already recorded as pure gold. Preserve that meaning.
UPDATE "SupplierTransaction"
SET "pureGoldWeight" = "baseWeight"
WHERE "pureGoldWeight" = 0 AND "baseWeight" != 0;
