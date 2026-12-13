-- ADR-246: the master data quality agent, and data fix proposals.
ALTER TYPE "AgentKind" ADD VALUE 'MASTER_DATA';

-- Hand-written (ADR-246) --------------------------------------------------------
ALTER TABLE "agent_proposals" DROP CONSTRAINT "agent_proposals_kind_check";
ALTER TABLE "agent_proposals" ADD CONSTRAINT "agent_proposals_kind_check"
  CHECK ("kind" IN ('PURCHASE_ORDER', 'REORDER', 'CREDIT_REQUEST', 'RAISE_NC', 'PRICE_CHANGE', 'RECIPE_CHANGE', 'TRANSFER', 'ROSTER_REVIEW', 'SUPPLIER_SWITCH', 'WIN_BACK_CAMPAIGN', 'FOLLOW_UP', 'HOLD_TILL', 'PAYOUT_CLAIM', 'RELABEL', 'DATA_FIX'));
