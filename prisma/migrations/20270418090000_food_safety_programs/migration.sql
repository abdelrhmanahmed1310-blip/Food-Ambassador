-- Product specifications (ADR-318), pest control monitoring (ADR-319) and food fraud
-- and food defense assessments (ADR-320). Additive only.

CREATE TABLE "product_specifications" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "status" VARCHAR(12) NOT NULL DEFAULT 'DRAFT',
    "description" TEXT,
    "storage" TEXT,
    "packaging" TEXT,
    "allergen_statement" TEXT,
    "shelf_life_days" INTEGER,
    "shelf_life_basis" VARCHAR(12),
    "shelf_life_evidence" TEXT,
    "created_by_user_id" UUID NOT NULL,
    "approved_by_user_id" UUID,
    "approved_at" TIMESTAMPTZ(3),
    "approval_note" TEXT,
    "superseded_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "product_specifications_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "spec_parameters" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "specification_id" UUID NOT NULL,
    "category" VARCHAR(12) NOT NULL,
    "name" TEXT NOT NULL,
    "unit" VARCHAR(30),
    "min_value" DECIMAL(18,6),
    "max_value" DECIMAL(18,6),
    "target" TEXT,
    "method" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "spec_parameters_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "pest_devices" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "code" VARCHAR(30) NOT NULL,
    "kind" VARCHAR(20) NOT NULL,
    "location" TEXT NOT NULL,
    "check_every_days" INTEGER NOT NULL DEFAULT 30,
    "archived_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "pest_devices_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "pest_checks" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "device_id" UUID,
    "checked_on" DATE NOT NULL,
    "activity" VARCHAR(8) NOT NULL,
    "pest" VARCHAR(24),
    "note" TEXT,
    "by_contractor" BOOLEAN NOT NULL DEFAULT false,
    "recorded_by_user_id" UUID NOT NULL,
    "non_conformance_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pest_checks_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "vulnerability_assessments" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "kind" VARCHAR(8) NOT NULL,
    "title" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "previous_id" UUID,
    "status" VARCHAR(12) NOT NULL DEFAULT 'DRAFT',
    "review_due_on" DATE,
    "created_by_user_id" UUID NOT NULL,
    "approved_by_user_id" UUID,
    "approved_at" TIMESTAMPTZ(3),
    "approval_note" TEXT,
    "superseded_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "vulnerability_assessments_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "vulnerability_lines" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "assessment_id" UUID NOT NULL,
    "threat" VARCHAR(30) NOT NULL,
    "description" TEXT NOT NULL,
    "likelihood" SMALLINT NOT NULL,
    "impact" SMALLINT NOT NULL,
    "controls" TEXT,
    "residual_likelihood" SMALLINT,
    "residual_impact" SMALLINT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "vulnerability_lines_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "product_specifications_organization_id_status_idx" ON "product_specifications"("organization_id", "status");

CREATE UNIQUE INDEX "product_specifications_organization_id_id_key" ON "product_specifications"("organization_id", "id");

CREATE UNIQUE INDEX "product_specifications_organization_id_product_id_version_key" ON "product_specifications"("organization_id", "product_id", "version");

CREATE INDEX "spec_parameters_organization_id_specification_id_idx" ON "spec_parameters"("organization_id", "specification_id");

CREATE UNIQUE INDEX "pest_devices_organization_id_id_key" ON "pest_devices"("organization_id", "id");

CREATE UNIQUE INDEX "pest_devices_organization_id_branch_id_code_key" ON "pest_devices"("organization_id", "branch_id", "code");

CREATE INDEX "pest_checks_organization_id_branch_id_checked_on_idx" ON "pest_checks"("organization_id", "branch_id", "checked_on");

CREATE INDEX "pest_checks_organization_id_device_id_checked_on_idx" ON "pest_checks"("organization_id", "device_id", "checked_on");

CREATE INDEX "vulnerability_assessments_organization_id_kind_status_idx" ON "vulnerability_assessments"("organization_id", "kind", "status");

CREATE UNIQUE INDEX "vulnerability_assessments_organization_id_id_key" ON "vulnerability_assessments"("organization_id", "id");

CREATE INDEX "vulnerability_lines_organization_id_assessment_id_idx" ON "vulnerability_lines"("organization_id", "assessment_id");

ALTER TABLE "product_specifications" ADD CONSTRAINT "product_specifications_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "product_specifications" ADD CONSTRAINT "product_specifications_organization_id_product_id_fkey" FOREIGN KEY ("organization_id", "product_id") REFERENCES "products"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "spec_parameters" ADD CONSTRAINT "spec_parameters_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "spec_parameters" ADD CONSTRAINT "spec_parameters_organization_id_specification_id_fkey" FOREIGN KEY ("organization_id", "specification_id") REFERENCES "product_specifications"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "pest_devices" ADD CONSTRAINT "pest_devices_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "pest_devices" ADD CONSTRAINT "pest_devices_organization_id_branch_id_fkey" FOREIGN KEY ("organization_id", "branch_id") REFERENCES "branches"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "pest_checks" ADD CONSTRAINT "pest_checks_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "pest_checks" ADD CONSTRAINT "pest_checks_organization_id_device_id_fkey" FOREIGN KEY ("organization_id", "device_id") REFERENCES "pest_devices"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "vulnerability_assessments" ADD CONSTRAINT "vulnerability_assessments_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "vulnerability_lines" ADD CONSTRAINT "vulnerability_lines_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "vulnerability_lines" ADD CONSTRAINT "vulnerability_lines_organization_id_assessment_id_fkey" FOREIGN KEY ("organization_id", "assessment_id") REFERENCES "vulnerability_assessments"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Hand-written (ADR-318 to ADR-320) -----------------------------------------------
ALTER TABLE "product_specifications" ADD CONSTRAINT "product_specifications_check" CHECK (
  "status" IN ('DRAFT', 'APPROVED', 'SUPERSEDED') AND "version" >= 1
  AND ("shelf_life_days" IS NULL OR "shelf_life_days" > 0)
  AND ("shelf_life_basis" IS NULL OR "shelf_life_basis" IN ('VALIDATED', 'SUPPLIER', 'ESTIMATED'))
  -- Approved by someone, and not by the person who wrote it.
  AND ("status" = 'DRAFT' OR ("approved_by_user_id" IS NOT NULL AND "approved_at" IS NOT NULL
       AND "approved_by_user_id" <> "created_by_user_id"))
);
-- At most one approved specification per product.
CREATE UNIQUE INDEX "product_specifications_one_approved" ON "product_specifications"("organization_id", "product_id") WHERE "status" = 'APPROVED';
ALTER TABLE "spec_parameters" ADD CONSTRAINT "spec_parameters_check" CHECK (
  "category" IN ('MICRO', 'CHEMICAL', 'PHYSICAL', 'SENSORY', 'NUTRITION', 'OTHER')
  AND ("min_value" IS NULL OR "max_value" IS NULL OR "min_value" <= "max_value")
  AND ("min_value" IS NOT NULL OR "max_value" IS NOT NULL OR "target" IS NOT NULL)
);
ALTER TABLE "pest_devices" ADD CONSTRAINT "pest_devices_check" CHECK (
  "kind" IN ('BAIT_STATION', 'RODENT_TRAP', 'INSECT_LIGHT', 'GLUE_BOARD', 'PHEROMONE_TRAP', 'OTHER')
  AND "check_every_days" BETWEEN 1 AND 366
);
ALTER TABLE "pest_checks" ADD CONSTRAINT "pest_checks_branch_fkey" FOREIGN KEY ("organization_id", "branch_id") REFERENCES "branches"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "pest_checks" ADD CONSTRAINT "pest_checks_check" CHECK (
  "activity" IN ('NONE', 'LOW', 'MEDIUM', 'HIGH')
  AND ("pest" IS NULL OR "pest" IN ('RODENT', 'COCKROACH', 'FLY', 'STORED_PRODUCT_INSECT', 'BIRD', 'OTHER'))
  -- Activity names the pest; a sighting without a device is always activity.
  AND (("activity" = 'NONE') = ("pest" IS NULL))
  AND ("device_id" IS NOT NULL OR "activity" <> 'NONE')
);
ALTER TABLE "vulnerability_assessments" ADD CONSTRAINT "vulnerability_assessments_check" CHECK (
  "kind" IN ('FRAUD', 'DEFENSE') AND "status" IN ('DRAFT', 'APPROVED', 'SUPERSEDED') AND "version" >= 1
  AND ("status" = 'DRAFT' OR ("approved_by_user_id" IS NOT NULL AND "approved_at" IS NOT NULL
       AND "approved_by_user_id" <> "created_by_user_id" AND "review_due_on" IS NOT NULL))
);
ALTER TABLE "vulnerability_lines" ADD CONSTRAINT "vulnerability_lines_check" CHECK (
  "likelihood" BETWEEN 1 AND 5 AND "impact" BETWEEN 1 AND 5
  AND ("residual_likelihood" IS NULL OR "residual_likelihood" BETWEEN 1 AND 5)
  AND ("residual_impact" IS NULL OR "residual_impact" BETWEEN 1 AND 5)
  AND (("residual_likelihood" IS NULL) = ("residual_impact" IS NULL))
);

GRANT SELECT, INSERT, UPDATE, DELETE ON "product_specifications", "spec_parameters", "vulnerability_assessments", "vulnerability_lines" TO fa_tenant;
GRANT SELECT, INSERT, UPDATE ON "pest_devices" TO fa_tenant;
-- Pest checks are a record: only the link to a non-conformance raised from one may be set later.
GRANT SELECT, INSERT ON "pest_checks" TO fa_tenant;
GRANT UPDATE ("non_conformance_id") ON "pest_checks" TO fa_tenant;

ALTER TABLE "product_specifications" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "spec_parameters" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pest_devices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pest_checks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "vulnerability_assessments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "vulnerability_lines" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "product_specifications" USING ("organization_id" = current_organization_id()) WITH CHECK ("organization_id" = current_organization_id());
CREATE POLICY "tenant_isolation" ON "spec_parameters" USING ("organization_id" = current_organization_id()) WITH CHECK ("organization_id" = current_organization_id());
CREATE POLICY "tenant_isolation" ON "pest_devices" USING ("organization_id" = current_organization_id()) WITH CHECK ("organization_id" = current_organization_id());
CREATE POLICY "tenant_isolation" ON "pest_checks" USING ("organization_id" = current_organization_id()) WITH CHECK ("organization_id" = current_organization_id());
CREATE POLICY "tenant_isolation" ON "vulnerability_assessments" USING ("organization_id" = current_organization_id()) WITH CHECK ("organization_id" = current_organization_id());
CREATE POLICY "tenant_isolation" ON "vulnerability_lines" USING ("organization_id" = current_organization_id()) WITH CHECK ("organization_id" = current_organization_id());
