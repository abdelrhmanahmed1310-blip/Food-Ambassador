-- Plan entitlements (ADR-327). Additive only: existing plans exclude nothing.
ALTER TABLE "billing_plans" ADD COLUMN "excluded_modules" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "billing_plans" ADD COLUMN "excluded_agents" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
