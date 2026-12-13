-- Explanations of an organization run for a person's branches (ADR-216).
CREATE TABLE "agent_run_branch_explanations" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "branch_key" TEXT NOT NULL,
    "branch_ids" UUID[] NOT NULL,
    "requested_by_user_id" UUID NOT NULL,
    "explanation" JSONB,
    "error" TEXT,
    "model" TEXT,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "agent_run_branch_explanations_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "agent_run_branch_explanations_organization_id_run_id_branch_idx" ON "agent_run_branch_explanations"("organization_id", "run_id", "branch_key", "created_at");
ALTER TABLE "agent_run_branch_explanations" ADD CONSTRAINT "agent_run_branch_explanations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "agent_run_branch_explanations" ADD CONSTRAINT "agent_run_branch_explanations_organization_id_run_id_fkey" FOREIGN KEY ("organization_id", "run_id") REFERENCES "agent_runs"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (ADR-216) --------------------------------------------------------
ALTER TABLE "agent_run_branch_explanations" ADD CONSTRAINT "agent_run_branch_explanations_result_check"
  CHECK (("explanation" IS NULL) <> ("error" IS NULL));
ALTER TABLE "agent_run_branch_explanations" ADD CONSTRAINT "agent_run_branch_explanations_numbers_check"
  CHECK ("input_tokens" >= 0 AND "output_tokens" >= 0 AND cardinality("branch_ids") > 0);
GRANT SELECT, INSERT ON "agent_run_branch_explanations" TO fa_tenant;
ALTER TABLE "agent_run_branch_explanations" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "agent_run_branch_explanations" USING ("organization_id" = current_organization_id())
  WITH CHECK ("organization_id" = current_organization_id());
