-- ADR-201: a shift left open can be held: no orders taken after the hold until
-- someone counts and closes it, or a manager releases it.
ALTER TABLE "pos_shifts" ADD COLUMN "held_at" TIMESTAMPTZ(3);
ALTER TABLE "pos_shifts" ADD COLUMN "held_by_user_id" UUID;
ALTER TABLE "pos_shifts" ADD COLUMN "held_reason" TEXT;
ALTER TABLE "pos_shifts" ADD CONSTRAINT "pos_shifts_held_by_user_id_fkey" FOREIGN KEY ("held_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "pos_shifts" ADD CONSTRAINT "pos_shifts_hold_ck"
  CHECK (("held_at" IS NULL) = ("held_by_user_id" IS NULL)
     AND ("held_at" IS NULL) = ("held_reason" IS NULL)
     AND ("held_reason" IS NULL OR length("held_reason") BETWEEN 1 AND 300)
     AND ("held_at" IS NULL OR "status" = 'OPEN'));

-- Shifts stay fixed apart from closing and, now, the hold.
DROP TRIGGER "pos_shifts_fixed" ON "pos_shifts";
CREATE TRIGGER "pos_shifts_fixed" BEFORE UPDATE ON "pos_shifts"
  FOR EACH ROW EXECUTE FUNCTION "pos_fixed_except"('status', 'expected_cash', 'counted_cash', 'cash_difference', 'close_note', 'closed_by_user_id', 'closed_at', 'held_at', 'held_by_user_id', 'held_reason');

-- The daily close agent proposes holding a till (ADR-201).
ALTER TABLE "agent_proposals" DROP CONSTRAINT "agent_proposals_kind_check";
ALTER TABLE "agent_proposals" ADD CONSTRAINT "agent_proposals_kind_check"
  CHECK ("kind" IN ('PURCHASE_ORDER', 'REORDER', 'CREDIT_REQUEST', 'RAISE_NC', 'PRICE_CHANGE', 'RECIPE_CHANGE', 'TRANSFER', 'ROSTER_REVIEW', 'SUPPLIER_SWITCH', 'WIN_BACK_CAMPAIGN', 'FOLLOW_UP', 'HOLD_TILL'));
