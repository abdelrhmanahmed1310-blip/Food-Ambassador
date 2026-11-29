-- ADR-164: a menu category can be sold only during its hours.
-- AlterTable
ALTER TABLE "menu_categories" ADD COLUMN     "sell_in_hours_only" BOOLEAN NOT NULL DEFAULT false;

-- Hand-written (ADR-164) --------------------------------------------------------
-- Selling only in hours needs the hours.
ALTER TABLE "menu_categories" ADD CONSTRAINT "menu_categories_sell_in_hours_check"
  CHECK (NOT "sell_in_hours_only" OR ("board_from" IS NOT NULL AND "board_to" IS NOT NULL));
