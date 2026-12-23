-- Risk priority P1–P4 with response targets and escalation (ADR-301).
ALTER TABLE "non_conformances" ADD COLUMN "escalation_level" SMALLINT NOT NULL DEFAULT 0,
ADD COLUMN "escalated_at" TIMESTAMPTZ(3);

CREATE TABLE "nc_response_targets" (
    "organization_id" UUID NOT NULL,
    "priority" VARCHAR(2) NOT NULL,
    "respond_hours" INTEGER NOT NULL,
    "resolve_days" INTEGER NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "nc_response_targets_pkey" PRIMARY KEY ("organization_id", "priority")
);
ALTER TABLE "nc_response_targets" ADD CONSTRAINT "nc_response_targets_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (ADR-301) --------------------------------------------------------
ALTER TABLE "non_conformances" ADD CONSTRAINT "non_conformances_escalation_level_check"
  CHECK ("escalation_level" BETWEEN 0 AND 2);
ALTER TABLE "nc_response_targets" ADD CONSTRAINT "nc_response_targets_check"
  CHECK ("priority" IN ('P1', 'P2', 'P3', 'P4')
    AND "respond_hours" BETWEEN 1 AND 720
    AND "resolve_days" BETWEEN 1 AND 365
    AND "respond_hours" <= "resolve_days" * 24);
GRANT SELECT, INSERT, UPDATE, DELETE ON "nc_response_targets" TO fa_tenant;
ALTER TABLE "nc_response_targets" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "nc_response_targets" USING ("organization_id" = current_organization_id())
  WITH CHECK ("organization_id" = current_organization_id());
