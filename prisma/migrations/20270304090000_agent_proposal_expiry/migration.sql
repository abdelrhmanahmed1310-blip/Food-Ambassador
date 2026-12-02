-- Open proposals left undecided past the agent's days are closed as expired (ADR-218).
ALTER TYPE "AgentProposalStatus" ADD VALUE 'EXPIRED';
ALTER TABLE "agent_proposals" ADD COLUMN "expired_at" TIMESTAMPTZ(3);
-- Expired proposals are undecided: no decided_at, and they say when they were closed.
ALTER TABLE "agent_proposals" DROP CONSTRAINT "agent_proposals_decided_check";
ALTER TABLE "agent_proposals" ADD CONSTRAINT "agent_proposals_decided_check"
  CHECK (("status"::text IN ('OPEN', 'SCHEDULED', 'SUPERSEDED', 'EXPIRED')) = ("decided_at" IS NULL)
         OR "status"::text = 'SUPERSEDED');
ALTER TABLE "agent_proposals" ADD CONSTRAINT "agent_proposals_expired_check"
  CHECK (("status"::text = 'EXPIRED') = ("expired_at" IS NOT NULL));
