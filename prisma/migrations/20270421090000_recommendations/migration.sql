-- Recommendations and tasks (ADR-323). Additive only.

CREATE TABLE "recommendations" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "issue" TEXT NOT NULL,
    "evidence" TEXT NOT NULL,
    "evidence_links" JSONB NOT NULL DEFAULT '[]',
    "business_impact" TEXT NOT NULL,
    "risk" VARCHAR(8) NOT NULL,
    "root_cause" TEXT,
    "root_cause_hypothesis" BOOLEAN NOT NULL DEFAULT true,
    "action" TEXT NOT NULL,
    "owner_user_id" UUID,
    "owner_agent" VARCHAR(30),
    "due_on" DATE NOT NULL,
    "resources" TEXT,
    "estimated_benefit" DECIMAL(19,4),
    "currency" CHAR(3),
    "success_kpi" TEXT NOT NULL,
    "source" VARCHAR(14) NOT NULL DEFAULT 'MANUAL',
    "source_ref" TEXT,
    "branch_id" UUID,
    "approval_status" VARCHAR(10) NOT NULL DEFAULT 'PENDING',
    "decided_by_user_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "decision_note" TEXT,
    "implementation_status" VARCHAR(12) NOT NULL DEFAULT 'NOT_STARTED',
    "completed_at" TIMESTAMPTZ(3),
    "effectiveness" VARCHAR(14) NOT NULL DEFAULT 'PENDING',
    "effectiveness_note" TEXT,
    "kpi_result" TEXT,
    "verified_by_user_id" UUID,
    "verified_at" TIMESTAMPTZ(3),
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "recommendations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "recommendation_tasks" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "recommendation_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "owner_user_id" UUID NOT NULL,
    "due_on" DATE NOT NULL,
    "status" VARCHAR(6) NOT NULL DEFAULT 'OPEN',
    "done_at" TIMESTAMPTZ(3),
    "done_by_user_id" UUID,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recommendation_tasks_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "recommendations_organization_id_approval_status_implementat_idx" ON "recommendations"("organization_id", "approval_status", "implementation_status");

CREATE UNIQUE INDEX "recommendations_organization_id_id_key" ON "recommendations"("organization_id", "id");

CREATE UNIQUE INDEX "recommendations_organization_id_number_key" ON "recommendations"("organization_id", "number");

CREATE INDEX "recommendation_tasks_organization_id_owner_user_id_status_idx" ON "recommendation_tasks"("organization_id", "owner_user_id", "status");

CREATE INDEX "recommendation_tasks_organization_id_recommendation_id_idx" ON "recommendation_tasks"("organization_id", "recommendation_id");

ALTER TABLE "recommendations" ADD CONSTRAINT "recommendations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "recommendation_tasks" ADD CONSTRAINT "recommendation_tasks_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "recommendation_tasks" ADD CONSTRAINT "recommendation_tasks_organization_id_recommendation_id_fkey" FOREIGN KEY ("organization_id", "recommendation_id") REFERENCES "recommendations"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (ADR-323) --------------------------------------------------------
ALTER TABLE "recommendations" ADD CONSTRAINT "recommendations_check" CHECK (
  "risk" IN ('LOW','MEDIUM','HIGH','CRITICAL')
  AND "source" IN ('MANUAL','HEALTH_INDEX','REGULATORY','AGENT','VALUE','OTHER')
  AND "approval_status" IN ('PENDING','APPROVED','REJECTED')
  AND "implementation_status" IN ('NOT_STARTED','IN_PROGRESS','DONE','CANCELLED')
  AND "effectiveness" IN ('PENDING','EFFECTIVE','NOT_EFFECTIVE')
  AND ("owner_user_id" IS NOT NULL OR "owner_agent" IS NOT NULL)
  AND (("estimated_benefit" IS NULL) = ("currency" IS NULL))
  -- A person other than the author decides it, with a time.
  AND (("approval_status" = 'PENDING' AND "decided_at" IS NULL)
    OR ("approval_status" <> 'PENDING' AND "decided_at" IS NOT NULL AND "decided_by_user_id" IS NOT NULL
        AND "decided_by_user_id" <> "created_by_user_id"))
  -- Work starts only once approved; effectiveness is judged only once done.
  AND ("implementation_status" IN ('NOT_STARTED','CANCELLED') OR "approval_status" = 'APPROVED')
  AND ("effectiveness" = 'PENDING' OR ("implementation_status" = 'DONE' AND "verified_at" IS NOT NULL
       AND "verified_by_user_id" IS NOT NULL AND "effectiveness_note" IS NOT NULL))
);
ALTER TABLE "recommendation_tasks" ADD CONSTRAINT "recommendation_tasks_check" CHECK (
  "status" IN ('OPEN','DONE') AND (("status" = 'DONE') = ("done_at" IS NOT NULL AND "done_by_user_id" IS NOT NULL))
);
GRANT SELECT, INSERT, UPDATE ON "recommendations", "recommendation_tasks" TO fa_tenant;
ALTER TABLE "recommendations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "recommendation_tasks" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "recommendations" USING ("organization_id" = current_organization_id()) WITH CHECK ("organization_id" = current_organization_id());
CREATE POLICY "tenant_isolation" ON "recommendation_tasks" USING ("organization_id" = current_organization_id()) WITH CHECK ("organization_id" = current_organization_id());
