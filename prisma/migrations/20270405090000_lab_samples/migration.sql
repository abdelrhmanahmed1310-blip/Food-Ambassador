-- Laboratory samples and results (ADR-309). Additive only.
ALTER TYPE "NcSource" ADD VALUE 'LAB';

CREATE TABLE "lab_samples" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "branch_id" UUID NOT NULL,
    "sample_type" VARCHAR(16) NOT NULL,
    "product_id" UUID,
    "lot_code" TEXT,
    "description" TEXT NOT NULL,
    "laboratory" TEXT NOT NULL,
    "lab_reference" TEXT,
    "planned_on" DATE NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'PLANNED',
    "sent_on" DATE,
    "resulted_at" TIMESTAMPTZ(3),
    "resulted_by_user_id" UUID,
    "non_conformance_id" UUID,
    "cancel_reason" TEXT,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "lab_samples_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "lab_samples_organization_id_id_key" ON "lab_samples"("organization_id", "id");
CREATE UNIQUE INDEX "lab_samples_organization_id_number_key" ON "lab_samples"("organization_id", "number");
CREATE INDEX "lab_samples_organization_id_branch_id_planned_on_idx" ON "lab_samples"("organization_id", "branch_id", "planned_on");
ALTER TABLE "lab_samples" ADD CONSTRAINT "lab_samples_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "lab_samples" ADD CONSTRAINT "lab_samples_organization_id_branch_id_fkey" FOREIGN KEY ("organization_id", "branch_id") REFERENCES "branches"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "lab_samples" ADD CONSTRAINT "lab_samples_organization_id_product_id_fkey" FOREIGN KEY ("organization_id", "product_id") REFERENCES "products"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "lab_samples" ADD CONSTRAINT "lab_samples_organization_id_non_conformance_id_fkey" FOREIGN KEY ("organization_id", "non_conformance_id") REFERENCES "non_conformances"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "lab_results" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "sample_id" UUID NOT NULL,
    "parameter" TEXT NOT NULL,
    "result_text" TEXT NOT NULL,
    "value" DECIMAL(18,6),
    "unit" TEXT,
    "spec_min" DECIMAL(18,6),
    "spec_max" DECIMAL(18,6),
    "outcome" VARCHAR(10) NOT NULL,
    "outcome_source" VARCHAR(10) NOT NULL,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "lab_results_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "lab_results_organization_id_id_key" ON "lab_results"("organization_id", "id");
CREATE INDEX "lab_results_organization_id_sample_id_idx" ON "lab_results"("organization_id", "sample_id");
ALTER TABLE "lab_results" ADD CONSTRAINT "lab_results_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "lab_results" ADD CONSTRAINT "lab_results_organization_id_sample_id_fkey" FOREIGN KEY ("organization_id", "sample_id") REFERENCES "lab_samples"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (ADR-309) --------------------------------------------------------
ALTER TABLE "lab_samples" ADD CONSTRAINT "lab_samples_check" CHECK (
  "sample_type" IN ('PRODUCT', 'SURFACE_SWAB', 'HAND_SWAB', 'WATER', 'ICE', 'AIR', 'OTHER')
  AND "status" IN ('PLANNED', 'SENT', 'RESULTED', 'CANCELLED')
  AND ("status" NOT IN ('SENT', 'RESULTED') OR "sent_on" IS NOT NULL)
  AND (("status" = 'RESULTED') = ("resulted_at" IS NOT NULL))
);
ALTER TABLE "lab_results" ADD CONSTRAINT "lab_results_check" CHECK (
  "outcome" IN ('PASS', 'FAIL', 'NOT_STATED')
  AND "outcome_source" IN ('LAB', 'CALCULATED')
  AND ("outcome_source" = 'LAB' OR ("value" IS NOT NULL AND ("spec_min" IS NOT NULL OR "spec_max" IS NOT NULL)))
  AND ("spec_min" IS NULL OR "spec_max" IS NULL OR "spec_min" <= "spec_max")
);
GRANT SELECT, INSERT, UPDATE, DELETE ON "lab_samples", "lab_results" TO fa_tenant;
ALTER TABLE "lab_samples" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "lab_samples" USING ("organization_id" = current_organization_id())
  WITH CHECK ("organization_id" = current_organization_id());
ALTER TABLE "lab_results" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "lab_results" USING ("organization_id" = current_organization_id())
  WITH CHECK ("organization_id" = current_organization_id());
