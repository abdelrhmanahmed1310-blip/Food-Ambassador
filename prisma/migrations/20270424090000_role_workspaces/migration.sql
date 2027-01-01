-- Agent role workspaces (ADR-326). Additive only.

-- Documents kept in a role's workspace.
ALTER TYPE "AttachmentEntity" ADD VALUE 'AGENT_ROLE';

-- A Hub request may be asked of one role from its workspace.
ALTER TABLE "hub_requests" DROP CONSTRAINT "hub_requests_check";
ALTER TABLE "hub_requests" ADD CONSTRAINT "hub_requests_check" CHECK (
  "topic" IN ('FOOD_COST','WASTE','PROCUREMENT','FOOD_SAFETY','COMPLIANCE','SALES','PEOPLE','PROFITABILITY','GENERAL')
  AND "routed_by" IN ('CHOSEN','KEYWORDS','DEFAULT','ROLE')
  AND cardinality("roles") BETWEEN 1 AND 18
);
