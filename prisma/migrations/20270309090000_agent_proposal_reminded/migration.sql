-- When a proposal was last brought to people by a reminder, and at which stage (ADR-235).
ALTER TABLE "agent_proposals" ADD COLUMN "last_reminded_at" TIMESTAMPTZ(3);
ALTER TABLE "agent_proposals" ADD COLUMN "last_reminder_stage" SMALLINT;
ALTER TABLE "agent_proposals" ADD CONSTRAINT "agent_proposals_reminder_check" CHECK (
  ("last_reminded_at" IS NULL) = ("last_reminder_stage" IS NULL)
  AND ("last_reminder_stage" IS NULL OR "last_reminder_stage" IN (1, 2))
);
