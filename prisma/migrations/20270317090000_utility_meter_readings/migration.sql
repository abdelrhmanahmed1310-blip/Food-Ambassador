-- Utility meter readings per branch, for the energy & utilities agent (ADR-268).
CREATE TYPE "UtilityMeter" AS ENUM ('ELECTRICITY', 'WATER', 'GAS');

CREATE TABLE "utility_meter_readings" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "meter" "UtilityMeter" NOT NULL,
    "read_on" DATE NOT NULL,
    "reading" NUMERIC(20,3) NOT NULL,
    "note" TEXT,
    "recorded_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "utility_meter_readings_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "utility_meter_readings_organization_id_branch_id_meter_read_key" ON "utility_meter_readings"("organization_id", "branch_id", "meter", "read_on");
ALTER TABLE "utility_meter_readings" ADD CONSTRAINT "utility_meter_readings_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "utility_meter_readings" ADD CONSTRAINT "utility_meter_readings_organization_id_branch_id_fkey" FOREIGN KEY ("organization_id", "branch_id") REFERENCES "branches"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (ADR-268) --------------------------------------------------------
ALTER TABLE "utility_meter_readings" ADD CONSTRAINT "utility_meter_readings_reading_check"
  CHECK ("reading" >= 0 AND ("note" IS NULL OR char_length("note") <= 300));
GRANT SELECT, INSERT, UPDATE, DELETE ON "utility_meter_readings" TO fa_tenant;
ALTER TABLE "utility_meter_readings" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "utility_meter_readings" USING ("organization_id" = current_organization_id())
  WITH CHECK ("organization_id" = current_organization_id());
