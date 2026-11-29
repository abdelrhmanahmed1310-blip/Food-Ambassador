-- ADR-177: the waste & expiry agent, and transfer proposals.
ALTER TYPE "AgentKind" ADD VALUE 'WASTE_EXPIRY';

-- Hand-written (ADR-177) --------------------------------------------------------
ALTER TABLE "agent_proposals" DROP CONSTRAINT "agent_proposals_kind_check";
ALTER TABLE "agent_proposals" ADD CONSTRAINT "agent_proposals_kind_check"
  CHECK ("kind" IN ('PURCHASE_ORDER', 'REORDER', 'CREDIT_REQUEST', 'RAISE_NC', 'PRICE_CHANGE', 'RECIPE_CHANGE', 'TRANSFER', 'FOLLOW_UP'));
