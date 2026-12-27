-- Business profile from the onboarding wizard (ADR-315). Additive only.
CREATE TABLE "business_profiles" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "industry" VARCHAR(20) NOT NULL,
    "countries" TEXT[],
    "employees_band" VARCHAR(10),
    "locations" INTEGER,
    "revenue_band" VARCHAR(10),
    "product_categories" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "operating_models" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "existing_systems" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "challenges" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "certifications" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "priorities" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "completed_at" TIMESTAMPTZ(3),
    "updated_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "business_profiles_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "business_profiles_organization_id_key" ON "business_profiles"("organization_id");
ALTER TABLE "business_profiles" ADD CONSTRAINT "business_profiles_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (ADR-315) --------------------------------------------------------
ALTER TABLE "business_profiles" ADD CONSTRAINT "business_profiles_check" CHECK (
  "industry" IN ('RESTAURANT_CAFE', 'CLOUD_KITCHEN', 'MANUFACTURER', 'IMPORTER_EXPORTER', 'DISTRIBUTOR', 'RETAILER', 'HOTEL_CATERING', 'STARTUP', 'CONSULTANT', 'SUPPLIER')
  AND cardinality("countries") >= 1
  AND ("employees_band" IS NULL OR "employees_band" IN ('1_10', '11_50', '51_200', '201_1000', '1000_PLUS'))
  AND ("revenue_band" IS NULL OR "revenue_band" IN ('UNDER_1M', '1M_5M', '5M_20M', '20M_100M', 'OVER_100M'))
  AND ("locations" IS NULL OR "locations" BETWEEN 1 AND 100000)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON "business_profiles" TO fa_tenant;
ALTER TABLE "business_profiles" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "business_profiles" USING ("organization_id" = current_organization_id())
  WITH CHECK ("organization_id" = current_organization_id());
