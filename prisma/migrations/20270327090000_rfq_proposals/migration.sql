-- ADR-295: requests for quotation proposed by the supplier prices agent.
ALTER TABLE "agent_proposals" DROP CONSTRAINT "agent_proposals_kind_check";
ALTER TABLE "agent_proposals" ADD CONSTRAINT "agent_proposals_kind_check"
  CHECK ("kind" IN ('PURCHASE_ORDER', 'REORDER', 'CREDIT_REQUEST', 'RAISE_NC', 'PRICE_CHANGE', 'RECIPE_CHANGE', 'TRANSFER', 'ROSTER_REVIEW', 'SUPPLIER_SWITCH', 'WIN_BACK_CAMPAIGN', 'FOLLOW_UP', 'HOLD_TILL', 'PAYOUT_CLAIM', 'RELABEL', 'DATA_FIX', 'PRODUCE', 'AVAILABILITY', 'LEAD_TIME', 'RFQ'));
