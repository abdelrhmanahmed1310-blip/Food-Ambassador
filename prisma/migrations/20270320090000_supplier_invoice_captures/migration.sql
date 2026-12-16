-- Supplier invoices read from a photo (ADR-273): what Claude read and what became of each line.
CREATE TABLE "supplier_invoice_captures" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "attachment_id" UUID,
    "model" TEXT NOT NULL,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "header" JSONB NOT NULL,
    "lines" JSONB NOT NULL,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "supplier_invoice_captures_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "supplier_invoice_captures_organization_id_invoice_id_key" ON "supplier_invoice_captures"("organization_id", "invoice_id");
ALTER TABLE "supplier_invoice_captures" ADD CONSTRAINT "supplier_invoice_captures_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "supplier_invoice_captures" ADD CONSTRAINT "supplier_invoice_captures_organization_id_invoice_id_fkey" FOREIGN KEY ("organization_id", "invoice_id") REFERENCES "supplier_invoices"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (ADR-273) --------------------------------------------------------
ALTER TABLE "supplier_invoice_captures" ADD CONSTRAINT "supplier_invoice_captures_tokens_check"
  CHECK ("input_tokens" >= 0 AND "output_tokens" >= 0);
GRANT SELECT, INSERT, UPDATE, DELETE ON "supplier_invoice_captures" TO fa_tenant;
ALTER TABLE "supplier_invoice_captures" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "supplier_invoice_captures" USING ("organization_id" = current_organization_id())
  WITH CHECK ("organization_id" = current_organization_id());
