-- A monthly target for what an agent recovers or saves (ADR-261).
CREATE TABLE "agent_value_targets" (
    "organization_id" UUID NOT NULL,
    "agent_kind" "AgentKind" NOT NULL,
    "monthly_amount" NUMERIC(14,2) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "agent_value_targets_pkey" PRIMARY KEY ("organization_id", "agent_kind")
);
ALTER TABLE "agent_value_targets" ADD CONSTRAINT "agent_value_targets_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (ADR-261) --------------------------------------------------------
ALTER TABLE "agent_value_targets" ADD CONSTRAINT "agent_value_targets_amount_check"
  CHECK ("monthly_amount" > 0 AND "agent_kind" IN ('INVOICE_MATCHING', 'DELIVERY_PAYOUTS', 'WASTE_EXPIRY'));
GRANT SELECT, INSERT, UPDATE, DELETE ON "agent_value_targets" TO fa_tenant;
ALTER TABLE "agent_value_targets" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "agent_value_targets" USING ("organization_id" = current_organization_id())
  WITH CHECK ("organization_id" = current_organization_id());
