-- ADR-257: how long agent history is kept; NULL keeps everything.
ALTER TABLE "organizations" ADD COLUMN "agent_retention_months" SMALLINT;
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_agent_retention_months_check"
  CHECK ("agent_retention_months" IS NULL OR "agent_retention_months" BETWEEN 6 AND 120);
