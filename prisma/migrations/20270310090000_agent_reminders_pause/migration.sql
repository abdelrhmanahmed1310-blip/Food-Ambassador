-- Agent reminders and closing of stale proposals paused until then, e.g. a holiday closure (ADR-236).
ALTER TABLE "organizations" ADD COLUMN "agent_reminders_paused_until" TIMESTAMPTZ(3);
