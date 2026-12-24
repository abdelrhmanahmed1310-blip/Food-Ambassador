-- Regulatory requirements library (ADR-310): entered from checked sources, verified by a second person. Additive only.
CREATE TABLE "regulatory_requirements" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "jurisdiction" VARCHAR(16) NOT NULL,
    "authority" TEXT NOT NULL,
    "category" VARCHAR(16) NOT NULL,
    "title" TEXT NOT NULL,
    "requirement_text" TEXT NOT NULL,
    "source_title" TEXT NOT NULL,
    "source_reference" TEXT NOT NULL,
    "source_url" TEXT,
    "source_issued_on" DATE,
    "status" VARCHAR(10) NOT NULL DEFAULT 'DRAFT',
    "verified_at" TIMESTAMPTZ(3),
    "verified_by_user_id" UUID,
    "verification_note" TEXT,
    "review_due_on" DATE,
    "retired_reason" TEXT,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "regulatory_requirements_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "regulatory_requirements_organization_id_id_key" ON "regulatory_requirements"("organization_id", "id");
CREATE UNIQUE INDEX "regulatory_requirements_organization_id_code_key" ON "regulatory_requirements"("organization_id", "code");
CREATE INDEX "regulatory_requirements_organization_id_status_idx" ON "regulatory_requirements"("organization_id", "status");
ALTER TABLE "regulatory_requirements" ADD CONSTRAINT "regulatory_requirements_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "requirement_links" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "requirement_id" UUID NOT NULL,
    "entity_type" VARCHAR(20) NOT NULL,
    "entity_id" UUID NOT NULL,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "requirement_links_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "requirement_links_organization_id_requirement_id_entity_type_entity_id_key" ON "requirement_links"("organization_id", "requirement_id", "entity_type", "entity_id");
ALTER TABLE "requirement_links" ADD CONSTRAINT "requirement_links_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "requirement_links" ADD CONSTRAINT "requirement_links_organization_id_requirement_id_fkey" FOREIGN KEY ("organization_id", "requirement_id") REFERENCES "regulatory_requirements"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (ADR-310) --------------------------------------------------------
ALTER TABLE "regulatory_requirements" ADD CONSTRAINT "regulatory_requirements_check" CHECK (
  "status" IN ('DRAFT', 'VERIFIED', 'RETIRED')
  AND "category" IN ('LICENSING', 'HYGIENE', 'TEMPERATURE', 'ALLERGENS', 'LABELLING', 'TRACEABILITY', 'PERSONNEL', 'PREMISES', 'WATER', 'PEST_CONTROL', 'WASTE', 'OTHER')
  AND length(trim("source_reference")) > 0 AND length(trim("source_title")) > 0
  -- Verified means a second person confirmed it, with a date to check it again.
  AND ("status" <> 'VERIFIED' OR ("verified_at" IS NOT NULL AND "verified_by_user_id" IS NOT NULL AND "review_due_on" IS NOT NULL))
  AND ("verified_by_user_id" IS NULL OR "verified_by_user_id" <> "created_by_user_id")
);
ALTER TABLE "requirement_links" ADD CONSTRAINT "requirement_links_check" CHECK (
  "entity_type" IN ('FS_DOCUMENT', 'HACCP_PLAN', 'CHECKLIST_TEMPLATE', 'AUDIT_TEMPLATE')
);
GRANT SELECT, INSERT, UPDATE, DELETE ON "regulatory_requirements", "requirement_links" TO fa_tenant;
ALTER TABLE "regulatory_requirements" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "regulatory_requirements" USING ("organization_id" = current_organization_id())
  WITH CHECK ("organization_id" = current_organization_id());
ALTER TABLE "requirement_links" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "requirement_links" USING ("organization_id" = current_organization_id())
  WITH CHECK ("organization_id" = current_organization_id());
