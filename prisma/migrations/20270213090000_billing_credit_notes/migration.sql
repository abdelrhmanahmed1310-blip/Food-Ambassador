-- ADR-168: credit notes on issued statements, given by the platform operator.
CREATE TABLE "billing_credit_notes" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "statement_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "amount" DECIMAL(19,4) NOT NULL,
    "tax_amount" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "reason" TEXT NOT NULL,
    "issued_by" TEXT NOT NULL,
    "issued_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "billing_credit_notes_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "billing_credit_notes_number_key" ON "billing_credit_notes"("number");
CREATE INDEX "billing_credit_notes_organization_id_statement_id_idx" ON "billing_credit_notes"("organization_id", "statement_id");
ALTER TABLE "billing_credit_notes" ADD CONSTRAINT "billing_credit_notes_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "billing_credit_notes" ADD CONSTRAINT "billing_credit_notes_organization_id_statement_id_fkey" FOREIGN KEY ("organization_id", "statement_id") REFERENCES "billing_statements"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (ADR-168) --------------------------------------------------------
ALTER TABLE "billing_credit_notes" ADD CONSTRAINT "billing_credit_notes_amount_check"
  CHECK ("amount" > 0 AND "tax_amount" >= 0 AND "tax_amount" <= "amount");
ALTER TABLE "billing_credit_notes" ADD CONSTRAINT "billing_credit_notes_number_check"
  CHECK ("number" ~ '^CN-\d{4}-\d{4,}$');
ALTER TABLE "billing_credit_notes" ADD CONSTRAINT "billing_credit_notes_reason_check"
  CHECK (length(btrim("reason")) > 0);

-- Only on an issued statement; once made, fixed.
CREATE FUNCTION "billing_credit_notes_guard"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM "billing_statements" s
                   WHERE s."id" = NEW."statement_id" AND s."status" = 'ISSUED') THEN
      RAISE EXCEPTION 'Credit notes are given on issued statements only';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'A credit note cannot be changed or removed';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "billing_credit_notes_guard" BEFORE INSERT OR UPDATE OR DELETE ON "billing_credit_notes"
  FOR EACH ROW EXECUTE FUNCTION "billing_credit_notes_guard"();

-- Written by the platform (system role); read by their organization.
GRANT SELECT ON "billing_credit_notes" TO fa_tenant;
ALTER TABLE "billing_credit_notes" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "billing_credit_notes" USING ("organization_id" = current_organization_id());
