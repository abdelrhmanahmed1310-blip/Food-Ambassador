-- A decider can hand an open proposal to a teammate who could also decide it (ADR-224).
ALTER TABLE "agent_proposals" ADD COLUMN "assigned_to_user_id" UUID;
ALTER TABLE "agent_proposals" ADD COLUMN "assigned_by_user_id" UUID;
ALTER TABLE "agent_proposals" ADD COLUMN "assigned_at" TIMESTAMPTZ(3);
CREATE INDEX "agent_proposals_assignee_idx" ON "agent_proposals" ("organization_id", "assigned_to_user_id")
  WHERE "assigned_to_user_id" IS NOT NULL;
