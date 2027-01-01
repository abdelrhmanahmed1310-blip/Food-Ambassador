-- Intelligence Hub (ADR-325). Additive only.

CREATE TABLE "hub_requests" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "topic" VARCHAR(14) NOT NULL,
    "question" TEXT,
    "routed_by" VARCHAR(8) NOT NULL,
    "roles" TEXT[],
    "lead_role" VARCHAR(30),
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hub_requests_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "hub_steps" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "role_key" VARCHAR(30) NOT NULL,
    "position" INTEGER NOT NULL,
    "status" VARCHAR(8) NOT NULL,
    "findings" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hub_steps_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "hub_requests_organization_id_created_by_user_id_created_at_idx" ON "hub_requests"("organization_id", "created_by_user_id", "created_at");

CREATE UNIQUE INDEX "hub_requests_organization_id_id_key" ON "hub_requests"("organization_id", "id");

CREATE UNIQUE INDEX "hub_requests_organization_id_number_key" ON "hub_requests"("organization_id", "number");

CREATE INDEX "hub_steps_organization_id_request_id_idx" ON "hub_steps"("organization_id", "request_id");

ALTER TABLE "hub_requests" ADD CONSTRAINT "hub_requests_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "hub_steps" ADD CONSTRAINT "hub_steps_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "hub_steps" ADD CONSTRAINT "hub_steps_organization_id_request_id_fkey" FOREIGN KEY ("organization_id", "request_id") REFERENCES "hub_requests"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (ADR-325) --------------------------------------------------------
ALTER TABLE "hub_requests" ADD CONSTRAINT "hub_requests_check" CHECK (
  "topic" IN ('FOOD_COST','WASTE','PROCUREMENT','FOOD_SAFETY','COMPLIANCE','SALES','PEOPLE','PROFITABILITY','GENERAL')
  AND "routed_by" IN ('CHOSEN','KEYWORDS','DEFAULT')
  AND cardinality("roles") BETWEEN 1 AND 18
);
ALTER TABLE "hub_steps" ADD CONSTRAINT "hub_steps_check" CHECK (
  "status" IN ('FOUND','NOTHING','PAUSED') AND "position" >= 0
);
-- A recommendation may come from the Hub.
ALTER TABLE "recommendations" DROP CONSTRAINT "recommendations_check";
ALTER TABLE "recommendations" ADD CONSTRAINT "recommendations_check" CHECK (
  "risk" IN ('LOW','MEDIUM','HIGH','CRITICAL')
  AND "source" IN ('MANUAL','HEALTH_INDEX','REGULATORY','AGENT','VALUE','HUB','OTHER')
  AND "approval_status" IN ('PENDING','APPROVED','REJECTED')
  AND "implementation_status" IN ('NOT_STARTED','IN_PROGRESS','DONE','CANCELLED')
  AND "effectiveness" IN ('PENDING','EFFECTIVE','NOT_EFFECTIVE')
  AND ("owner_user_id" IS NOT NULL OR "owner_agent" IS NOT NULL OR "owner_role" IS NOT NULL)
  AND (("estimated_benefit" IS NULL) = ("currency" IS NULL))
  AND (("approval_status" = 'PENDING' AND "decided_at" IS NULL)
    OR ("approval_status" <> 'PENDING' AND "decided_at" IS NOT NULL AND "decided_by_user_id" IS NOT NULL
        AND "decided_by_user_id" <> "created_by_user_id"))
  AND ("implementation_status" IN ('NOT_STARTED','CANCELLED') OR "approval_status" = 'APPROVED')
  AND ("effectiveness" = 'PENDING' OR ("implementation_status" = 'DONE' AND "verified_at" IS NOT NULL
       AND "verified_by_user_id" IS NOT NULL AND "effectiveness_note" IS NOT NULL))
);
-- Hub results are snapshots: inserted, never changed.
GRANT SELECT, INSERT ON "hub_requests", "hub_steps" TO fa_tenant;
ALTER TABLE "hub_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "hub_steps" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "hub_requests" USING ("organization_id" = current_organization_id()) WITH CHECK ("organization_id" = current_organization_id());
CREATE POLICY "tenant_isolation" ON "hub_steps" USING ("organization_id" = current_organization_id()) WITH CHECK ("organization_id" = current_organization_id());
