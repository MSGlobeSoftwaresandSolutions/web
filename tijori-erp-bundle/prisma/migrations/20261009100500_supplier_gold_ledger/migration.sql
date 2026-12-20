ALTER TABLE "Supplier" ADD COLUMN "company" TEXT NOT NULL DEFAULT '';

CREATE TABLE "SupplierTransaction" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "supplierId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "baseWeight" DECIMAL NOT NULL,
    "labourRate" DECIMAL NOT NULL DEFAULT 0,
    "labourWeight" DECIMAL NOT NULL DEFAULT 0,
    "otherTaxRate" DECIMAL NOT NULL DEFAULT 0,
    "otherTaxWeight" DECIMAL NOT NULL DEFAULT 0,
    "totalWeight" DECIMAL NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SupplierTransaction_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "SupplierTransaction_supplierId_createdAt_idx" ON "SupplierTransaction"("supplierId", "createdAt");
