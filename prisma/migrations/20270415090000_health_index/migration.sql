-- Food Business Health Index (ADR-315): settings and daily snapshots. Additive only.
CREATE TABLE "health_index_settings" (
    "organization_id" UUID NOT NULL,
    "weights" JSONB NOT NULL,
    "not_applicable" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "food_cost_target" DECIMAL(5,2),
    "updated_by_user_id" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "health_index_settings_pkey" PRIMARY KEY ("organization_id")
);
CREATE TABLE "health_index_snapshots" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "day" DATE NOT NULL,
    "overall" DECIMAL(4,1),
    "evidence" INTEGER NOT NULL,
    "alerts" INTEGER NOT NULL,
    "dimensions" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "health_index_snapshots_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "health_index_snapshots_organization_id_day_key" ON "health_index_snapshots"("organization_id", "day");
ALTER TABLE "health_index_settings" ADD CONSTRAINT "health_index_settings_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "health_index_snapshots" ADD CONSTRAINT "health_index_snapshots_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (ADR-315) --------------------------------------------------------
ALTER TABLE "health_index_settings" ADD CONSTRAINT "health_index_settings_check"
  CHECK ("food_cost_target" IS NULL OR ("food_cost_target" > 0 AND "food_cost_target" < 100));
ALTER TABLE "health_index_snapshots" ADD CONSTRAINT "health_index_snapshots_check"
  CHECK (("overall" IS NULL OR "overall" BETWEEN 0 AND 100) AND "evidence" BETWEEN 0 AND 100 AND "alerts" >= 0);
GRANT SELECT, INSERT, UPDATE ON "health_index_settings" TO fa_tenant;
GRANT SELECT, INSERT, UPDATE ON "health_index_snapshots" TO fa_tenant;
ALTER TABLE "health_index_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "health_index_snapshots" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "health_index_settings" USING ("organization_id" = current_organization_id())
  WITH CHECK ("organization_id" = current_organization_id());
CREATE POLICY "tenant_isolation" ON "health_index_snapshots" USING ("organization_id" = current_organization_id())
  WITH CHECK ("organization_id" = current_organization_id());
