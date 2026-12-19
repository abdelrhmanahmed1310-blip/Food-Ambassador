-- ADR-290: the sold-out agent, availability proposals, and a sold-out mark.
ALTER TYPE "AgentKind" ADD VALUE 'SOLD_OUT';

-- AlterTable
ALTER TABLE "menu_item_unavailable" ADD COLUMN "sold_out" BOOLEAN NOT NULL DEFAULT false;

-- Hand-written (ADR-290) --------------------------------------------------------
ALTER TABLE "agent_proposals" DROP CONSTRAINT "agent_proposals_kind_check";
ALTER TABLE "agent_proposals" ADD CONSTRAINT "agent_proposals_kind_check"
  CHECK ("kind" IN ('PURCHASE_ORDER', 'REORDER', 'CREDIT_REQUEST', 'RAISE_NC', 'PRICE_CHANGE', 'RECIPE_CHANGE', 'TRANSFER', 'ROSTER_REVIEW', 'SUPPLIER_SWITCH', 'WIN_BACK_CAMPAIGN', 'FOLLOW_UP', 'HOLD_TILL', 'PAYOUT_CLAIM', 'RELABEL', 'DATA_FIX', 'PRODUCE', 'AVAILABILITY'));
