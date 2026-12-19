-- ADR-292: wordings learned from invoices read from a photo.
ALTER TABLE "supplier_products" ADD COLUMN "read_names" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
