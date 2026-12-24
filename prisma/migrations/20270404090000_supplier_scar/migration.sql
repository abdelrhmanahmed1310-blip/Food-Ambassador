-- Supplier corrective action requests and supplier audits (ADR-308). Additive only.
CREATE TABLE "supplier_corrective_requests" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "supplier_id" UUID NOT NULL,
    "source" VARCHAR(16) NOT NULL,
    "non_conformance_id" UUID,
    "audit_id" UUID,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "response_due_on" DATE NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'OPEN',
    "requested_by_user_id" UUID NOT NULL,
    "requested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "root_cause" TEXT,
    "corrective_action" TEXT,
    "preventive_action" TEXT,
    "responded_at" TIMESTAMPTZ(3),
    "responded_by_user_id" UUID,
    "close_note" TEXT,
    "closed_at" TIMESTAMPTZ(3),
    "closed_by_user_id" UUID,
    "cancel_reason" TEXT,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "supplier_corrective_requests_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "supplier_corrective_requests_organization_id_id_key" ON "supplier_corrective_requests"("organization_id", "id");
CREATE UNIQUE INDEX "supplier_corrective_requests_organization_id_number_key" ON "supplier_corrective_requests"("organization_id", "number");
CREATE INDEX "supplier_corrective_requests_organization_id_supplier_id_status_idx" ON "supplier_corrective_requests"("organization_id", "supplier_id", "status");
ALTER TABLE "supplier_corrective_requests" ADD CONSTRAINT "supplier_corrective_requests_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "supplier_corrective_requests" ADD CONSTRAINT "supplier_corrective_requests_organization_id_supplier_id_fkey" FOREIGN KEY ("organization_id", "supplier_id") REFERENCES "suppliers"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "supplier_corrective_requests" ADD CONSTRAINT "supplier_corrective_requests_organization_id_non_conformance_fkey" FOREIGN KEY ("organization_id", "non_conformance_id") REFERENCES "non_conformances"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "supplier_corrective_requests" ADD CONSTRAINT "supplier_corrective_requests_organization_id_audit_id_fkey" FOREIGN KEY ("organization_id", "audit_id") REFERENCES "audits"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "audits" ADD COLUMN "supplier_id" UUID;
ALTER TABLE "audits" ADD CONSTRAINT "audits_organization_id_supplier_id_fkey" FOREIGN KEY ("organization_id", "supplier_id") REFERENCES "suppliers"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (ADR-308) --------------------------------------------------------
ALTER TABLE "supplier_corrective_requests" ADD CONSTRAINT "supplier_corrective_requests_check" CHECK (
  "source" IN ('RECEIVING', 'NON_CONFORMANCE', 'COMPLAINT', 'AUDIT', 'OTHER')
  AND "status" IN ('OPEN', 'RESPONDED', 'CLOSED', 'CANCELLED')
  AND ("status" NOT IN ('RESPONDED', 'CLOSED') OR "responded_at" IS NOT NULL)
  AND (("status" = 'CLOSED') = ("closed_at" IS NOT NULL))
  AND ("closed_by_user_id" IS NULL OR "closed_by_user_id" <> "responded_by_user_id")
);
GRANT SELECT, INSERT, UPDATE, DELETE ON "supplier_corrective_requests" TO fa_tenant;
ALTER TABLE "supplier_corrective_requests" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "supplier_corrective_requests" USING ("organization_id" = current_organization_id())
  WITH CHECK ("organization_id" = current_organization_id());
