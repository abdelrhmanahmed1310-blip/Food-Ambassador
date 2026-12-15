-- What a sold line cost at the time of sale (ADR-270): its recipe, option and
-- combo ingredients at the selling warehouse's average cost then. Null for
-- lines sold before, and when a product it uses had no cost.
ALTER TABLE "pos_order_lines" ADD COLUMN "cost_amount" NUMERIC(19,4);
