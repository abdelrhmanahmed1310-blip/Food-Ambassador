-- ADR-173: the first day of the agents' week, per organization.
ALTER TABLE "organizations" ADD COLUMN     "agent_week_start" SMALLINT NOT NULL DEFAULT 1;

-- Hand-written (ADR-173) --------------------------------------------------------
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_agent_week_start_check"
  CHECK ("agent_week_start" IN (1, 6, 7));
