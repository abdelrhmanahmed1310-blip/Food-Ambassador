-- Profitability tools (ADR-321): profit scenarios and investment cases. Additive only.

CREATE TABLE "profit_scenarios" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "variable_groups" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "price_change_pct" DECIMAL(7,2) NOT NULL DEFAULT 0,
    "volume_change_pct" DECIMAL(7,2) NOT NULL DEFAULT 0,
    "food_cost_change_pct" DECIMAL(7,2) NOT NULL DEFAULT 0,
    "fixed_cost_change" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "note" TEXT,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "archived_at" TIMESTAMPTZ(3),

    CONSTRAINT "profit_scenarios_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "investment_cases" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "investment" DECIMAL(19,4) NOT NULL,
    "monthly_benefit" DECIMAL(19,4) NOT NULL,
    "months" INTEGER NOT NULL,
    "discount_rate_pct" DECIMAL(6,2),
    "scenario_id" UUID,
    "note" TEXT,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "archived_at" TIMESTAMPTZ(3),

    CONSTRAINT "investment_cases_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "profit_scenarios_organization_id_branch_id_idx" ON "profit_scenarios"("organization_id", "branch_id");

CREATE INDEX "investment_cases_organization_id_created_at_idx" ON "investment_cases"("organization_id", "created_at");

ALTER TABLE "profit_scenarios" ADD CONSTRAINT "profit_scenarios_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "profit_scenarios" ADD CONSTRAINT "profit_scenarios_organization_id_branch_id_fkey" FOREIGN KEY ("organization_id", "branch_id") REFERENCES "branches"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "investment_cases" ADD CONSTRAINT "investment_cases_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (ADR-321) --------------------------------------------------------
ALTER TABLE "profit_scenarios" ADD CONSTRAINT "profit_scenarios_check" CHECK (
  "price_change_pct" BETWEEN -90 AND 500 AND "volume_change_pct" BETWEEN -100 AND 1000
  AND "food_cost_change_pct" BETWEEN -90 AND 500
  AND "variable_groups" <@ ARRAY['OCCUPANCY','UTILITIES','STAFF','MARKETING','REPAIRS','ADMINISTRATION','DELIVERY','OTHER']::TEXT[]
);
ALTER TABLE "investment_cases" ADD CONSTRAINT "investment_cases_check" CHECK (
  "investment" > 0 AND "months" BETWEEN 1 AND 240
  AND ("discount_rate_pct" IS NULL OR "discount_rate_pct" BETWEEN 0 AND 100)
);
ALTER TABLE "investment_cases" ADD CONSTRAINT "investment_cases_scenario_fkey" FOREIGN KEY ("scenario_id") REFERENCES "profit_scenarios"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
GRANT SELECT, INSERT, UPDATE ON "profit_scenarios", "investment_cases" TO fa_tenant;
ALTER TABLE "profit_scenarios" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "investment_cases" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "profit_scenarios" USING ("organization_id" = current_organization_id()) WITH CHECK ("organization_id" = current_organization_id());
CREATE POLICY "tenant_isolation" ON "investment_cases" USING ("organization_id" = current_organization_id()) WITH CHECK ("organization_id" = current_organization_id());
