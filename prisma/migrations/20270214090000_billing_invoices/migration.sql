-- ADR-169: issued statements become numbered invoices with the platform's seller details.
CREATE TABLE "platform_billing_profile" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "legal_name" TEXT NOT NULL,
    "address" TEXT NOT NULL DEFAULT '',
    "vat_number" TEXT,
    "cr_number" TEXT,
    "updated_by" TEXT NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "platform_billing_profile_pkey" PRIMARY KEY ("id")
);
ALTER TABLE "billing_statements" ADD COLUMN     "buyer" JSONB,
ADD COLUMN     "invoice_number" TEXT,
ADD COLUMN     "seller" JSONB;
CREATE UNIQUE INDEX "billing_statements_invoice_number_key" ON "billing_statements"("invoice_number");

-- Hand-written (ADR-169) --------------------------------------------------------
ALTER TABLE "platform_billing_profile" ADD CONSTRAINT "platform_billing_profile_single_check" CHECK ("id" = 1);
ALTER TABLE "platform_billing_profile" ADD CONSTRAINT "platform_billing_profile_name_check"
  CHECK (length(btrim("legal_name")) > 0);
-- A number, seller and buyer together, and only on an issued statement.
ALTER TABLE "billing_statements" ADD CONSTRAINT "billing_statements_invoice_check"
  CHECK ((("invoice_number" IS NULL) = ("seller" IS NULL)) AND (("invoice_number" IS NULL) = ("buyer" IS NULL))
    AND ("invoice_number" IS NULL OR ("status" = 'ISSUED' AND "invoice_number" ~ '^INV-\d{4}-\d{5,}$')));
-- The platform's own details: written and read by the platform only (no tenant grant).
ALTER TABLE "platform_billing_profile" ENABLE ROW LEVEL SECURITY;
