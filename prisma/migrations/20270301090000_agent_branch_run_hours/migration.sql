-- ADR-208: a run for one branch at its own hour; null for organization-wide runs.
ALTER TABLE "agent_runs" ADD COLUMN "branch_id" UUID;
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_organization_id_branch_id_fkey" FOREIGN KEY ("organization_id", "branch_id") REFERENCES "branches"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
