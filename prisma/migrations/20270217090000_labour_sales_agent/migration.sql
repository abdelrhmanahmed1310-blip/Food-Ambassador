-- ADR-178: the labour vs sales agent, and roster review proposals.
ALTER TYPE "AgentKind" ADD VALUE 'LABOUR_SALES';

-- Hand-written (ADR-178) --------------------------------------------------------
ALTER TABLE "agent_proposals" DROP CONSTRAINT "agent_proposals_kind_check";
ALTER TABLE "agent_proposals" ADD CONSTRAINT "agent_proposals_kind_check"
  CHECK ("kind" IN ('PURCHASE_ORDER', 'REORDER', 'CREDIT_REQUEST', 'RAISE_NC', 'PRICE_CHANGE', 'RECIPE_CHANGE', 'TRANSFER', 'ROSTER_REVIEW', 'FOLLOW_UP'));
