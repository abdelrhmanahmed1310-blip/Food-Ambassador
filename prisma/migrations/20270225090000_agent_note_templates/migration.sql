-- ADR-198: quick-pick texts for notes on agent proposals, per organization.
ALTER TABLE "organizations" ADD COLUMN "agent_note_templates" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_agent_note_templates_check"
  CHECK (cardinality("agent_note_templates") <= 10);
