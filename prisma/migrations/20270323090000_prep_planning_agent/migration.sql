-- ADR-287: the prep planning agent, and production plan proposals.
ALTER TYPE "AgentKind" ADD VALUE 'PREP_PLANNING';

-- Hand-written (ADR-287) --------------------------------------------------------
ALTER TABLE "agent_proposals" DROP CONSTRAINT "agent_proposals_kind_check";
ALTER TABLE "agent_proposals" ADD CONSTRAINT "agent_proposals_kind_check"
  CHECK ("kind" IN ('PURCHASE_ORDER', 'REORDER', 'CREDIT_REQUEST', 'RAISE_NC', 'PRICE_CHANGE', 'RECIPE_CHANGE', 'TRANSFER', 'ROSTER_REVIEW', 'SUPPLIER_SWITCH', 'WIN_BACK_CAMPAIGN', 'FOLLOW_UP', 'HOLD_TILL', 'PAYOUT_CLAIM', 'RELABEL', 'DATA_FIX', 'PRODUCE'));
