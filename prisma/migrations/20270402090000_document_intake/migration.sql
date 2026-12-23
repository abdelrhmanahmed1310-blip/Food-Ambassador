-- Supplier certificates and lab reports read by Claude, confirmed by a person (ADR-305).
ALTER TYPE "SupplierDocumentType" ADD VALUE 'LAB_REPORT' BEFORE 'OTHER';

CREATE TABLE "document_intakes" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "file_name" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "content" BYTEA,
    "read" JSONB NOT NULL,
    "model" TEXT NOT NULL,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "status" VARCHAR(12) NOT NULL DEFAULT 'READ',
    "document_id" UUID,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_at" TIMESTAMPTZ(3),
    "decided_by_user_id" UUID,
    CONSTRAINT "document_intakes_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "document_intakes_organization_id_id_key" ON "document_intakes"("organization_id", "id");
CREATE INDEX "document_intakes_organization_id_status_created_at_idx" ON "document_intakes"("organization_id", "status", "created_at");
ALTER TABLE "document_intakes" ADD CONSTRAINT "document_intakes_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "document_intakes" ADD CONSTRAINT "document_intakes_organization_id_supplier_id_fkey" FOREIGN KEY ("organization_id", "supplier_id") REFERENCES "suppliers"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (ADR-305) --------------------------------------------------------
ALTER TABLE "document_intakes" ADD CONSTRAINT "document_intakes_check" CHECK (
  "status" IN ('READ', 'CONFIRMED', 'DISCARDED', 'EXPIRED')
  AND ("status" = 'READ' OR "content" IS NULL)
  AND (("status" = 'CONFIRMED') = ("document_id" IS NOT NULL))
  AND "input_tokens" >= 0 AND "output_tokens" >= 0
);
GRANT SELECT, INSERT, UPDATE, DELETE ON "document_intakes" TO fa_tenant;
ALTER TABLE "document_intakes" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "document_intakes" USING ("organization_id" = current_organization_id())
  WITH CHECK ("organization_id" = current_organization_id());
