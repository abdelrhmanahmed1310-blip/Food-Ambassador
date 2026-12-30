-- Regulatory Intelligence Center (ADR-317): effective date and limitations on
-- requirements, and the compliance action plan. Additive only.
ALTER TABLE "regulatory_requirements" ADD COLUMN "effective_on" DATE, ADD COLUMN "limitations" TEXT;

CREATE TABLE "compliance_actions" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "requirement_id" UUID,
    "jurisdiction" VARCHAR(20) NOT NULL,
    "gap" VARCHAR(30) NOT NULL,
    "title" TEXT NOT NULL,
    "owner_user_id" UUID,
    "due_on" DATE NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'OPEN',
    "outcome_note" TEXT,
    "closed_at" TIMESTAMPTZ(3),
    "closed_by_user_id" UUID,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "compliance_actions_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "compliance_actions_organization_id_status_due_on_idx" ON "compliance_actions"("organization_id", "status", "due_on");
ALTER TABLE "compliance_actions" ADD CONSTRAINT "compliance_actions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "compliance_actions" ADD CONSTRAINT "compliance_actions_organization_id_requirement_id_fkey" FOREIGN KEY ("organization_id", "requirement_id") REFERENCES "regulatory_requirements"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (ADR-317) --------------------------------------------------------
ALTER TABLE "compliance_actions" ADD CONSTRAINT "compliance_actions_check" CHECK (
  "gap" IN ('JURISDICTION_EMPTY', 'NOT_VERIFIED', 'REVIEW_DUE', 'NO_CONTROL', 'LABEL_CHECKS_FAILING', 'OTHER')
  AND "status" IN ('OPEN', 'DONE', 'CANCELLED')
  -- Closing says how: a done or cancelled action has a note, a time and a person.
  AND (("status" = 'OPEN' AND "closed_at" IS NULL)
    OR ("status" <> 'OPEN' AND "closed_at" IS NOT NULL AND "closed_by_user_id" IS NOT NULL AND "outcome_note" IS NOT NULL))
);
GRANT SELECT, INSERT, UPDATE ON "compliance_actions" TO fa_tenant;
ALTER TABLE "compliance_actions" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "compliance_actions" USING ("organization_id" = current_organization_id())
  WITH CHECK ("organization_id" = current_organization_id());
