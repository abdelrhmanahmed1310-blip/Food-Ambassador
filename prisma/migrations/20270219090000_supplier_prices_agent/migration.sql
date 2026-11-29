-- ADR-181: the supplier prices agent, and supplier switch proposals.
ALTER TYPE "AgentKind" ADD VALUE 'SUPPLIER_PRICES';

-- Hand-written (ADR-181) --------------------------------------------------------
ALTER TABLE "agent_proposals" DROP CONSTRAINT "agent_proposals_kind_check";
ALTER TABLE "agent_proposals" ADD CONSTRAINT "agent_proposals_kind_check"
  CHECK ("kind" IN ('PURCHASE_ORDER', 'REORDER', 'CREDIT_REQUEST', 'RAISE_NC', 'PRICE_CHANGE', 'RECIPE_CHANGE', 'TRANSFER', 'ROSTER_REVIEW', 'SUPPLIER_SWITCH', 'FOLLOW_UP'));
