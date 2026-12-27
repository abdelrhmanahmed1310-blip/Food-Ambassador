-- What each plan includes (ADR-317). Additive only: existing plans restrict nothing.
ALTER TABLE "billing_plans" ADD COLUMN "restrict_modules" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "modules" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "restrict_agents" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "agents" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "max_members" INTEGER,
  ADD COLUMN "max_branches" INTEGER;
ALTER TABLE "billing_plans" ADD CONSTRAINT "billing_plans_limits_check" CHECK (
  ("max_members" IS NULL OR "max_members" >= 1) AND ("max_branches" IS NULL OR "max_branches" >= 1)
);
ALTER TABLE "organizations" ADD COLUMN "plan_locked_features" TEXT[] DEFAULT ARRAY[]::TEXT[];
