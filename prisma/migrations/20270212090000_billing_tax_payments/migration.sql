-- ADR-166: tax on the platform's statements and payments recorded by the platform operator.
-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "billing_tax_label" TEXT,
ADD COLUMN     "billing_tax_percent" DECIMAL(7,4);

-- AlterTable: statements made before this have no tax; their subtotal is their total.
ALTER TABLE "billing_statements" ADD COLUMN     "due_on" DATE,
ADD COLUMN     "subtotal" DECIMAL(19,4),
ADD COLUMN     "tax_amount" DECIMAL(19,4) NOT NULL DEFAULT 0,
ADD COLUMN     "tax_label" TEXT,
ADD COLUMN     "tax_percent" DECIMAL(7,4);
ALTER TABLE "billing_statements" DISABLE TRIGGER "billing_statements_issued_fixed";
UPDATE "billing_statements" SET "subtotal" = "total";
ALTER TABLE "billing_statements" ENABLE TRIGGER "billing_statements_issued_fixed";
ALTER TABLE "billing_statements" ALTER COLUMN "subtotal" SET NOT NULL;

-- CreateTable
CREATE TABLE "billing_payments" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "statement_id" UUID NOT NULL,
    "amount" DECIMAL(19,4) NOT NULL,
    "paid_on" DATE NOT NULL,
    "method" TEXT NOT NULL,
    "reference" TEXT,
    "recorded_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voided_at" TIMESTAMPTZ(3),
    "voided_by" TEXT,
    "void_reason" TEXT,

    CONSTRAINT "billing_payments_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "billing_payments_organization_id_statement_id_idx" ON "billing_payments"("organization_id", "statement_id");
CREATE UNIQUE INDEX "billing_statements_organization_id_id_key" ON "billing_statements"("organization_id", "id");
ALTER TABLE "billing_payments" ADD CONSTRAINT "billing_payments_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "billing_payments" ADD CONSTRAINT "billing_payments_organization_id_statement_id_fkey" FOREIGN KEY ("organization_id", "statement_id") REFERENCES "billing_statements"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (ADR-166) --------------------------------------------------------
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_billing_tax_check"
  CHECK (("billing_tax_label" IS NULL) = ("billing_tax_percent" IS NULL)
    AND ("billing_tax_percent" IS NULL OR ("billing_tax_percent" >= 0 AND "billing_tax_percent" <= 100)));
ALTER TABLE "billing_statements" ADD CONSTRAINT "billing_statements_tax_check"
  CHECK (("tax_label" IS NULL) = ("tax_percent" IS NULL)
    AND "tax_amount" >= 0 AND ("tax_label" IS NOT NULL OR "tax_amount" = 0)
    AND "total" = "subtotal" + "tax_amount");
ALTER TABLE "billing_payments" ADD CONSTRAINT "billing_payments_amount_check" CHECK ("amount" > 0);
ALTER TABLE "billing_payments" ADD CONSTRAINT "billing_payments_method_check"
  CHECK ("method" IN ('BANK_TRANSFER', 'CARD', 'CASH', 'OTHER'));
ALTER TABLE "billing_payments" ADD CONSTRAINT "billing_payments_void_check"
  CHECK (("voided_at" IS NULL) = ("voided_by" IS NULL) AND ("voided_at" IS NULL) = ("void_reason" IS NULL));

-- A payment is only recorded against an issued statement; it is never removed or
-- changed, only voided once, with a reason.
CREATE FUNCTION "billing_payments_guard"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM "billing_statements" s
                   WHERE s."id" = NEW."statement_id" AND s."status" = 'ISSUED') THEN
      RAISE EXCEPTION 'Payments are recorded against issued statements only';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A payment cannot be removed; void it instead';
  END IF;
  IF OLD."voided_at" IS NOT NULL OR NEW."voided_at" IS NULL
     OR (NEW."id", NEW."organization_id", NEW."statement_id", NEW."amount", NEW."paid_on",
         NEW."method", NEW."reference", NEW."recorded_by", NEW."created_at")
        IS DISTINCT FROM
        (OLD."id", OLD."organization_id", OLD."statement_id", OLD."amount", OLD."paid_on",
         OLD."method", OLD."reference", OLD."recorded_by", OLD."created_at") THEN
    RAISE EXCEPTION 'A payment can only be voided, once';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "billing_payments_guard" BEFORE INSERT OR UPDATE OR DELETE ON "billing_payments"
  FOR EACH ROW EXECUTE FUNCTION "billing_payments_guard"();

-- Payments are written by the platform (system role) and read by their organization.
GRANT SELECT ON "billing_payments" TO fa_tenant;
ALTER TABLE "billing_payments" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "billing_payments" USING ("organization_id" = current_organization_id());
