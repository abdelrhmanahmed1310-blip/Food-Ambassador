-- Agent reminders, health alerts and hand-on notices only in the organization's
-- working hours (ADR-225); both empty means any time.
ALTER TABLE "organizations" ADD COLUMN "agent_notify_from_hour" SMALLINT;
ALTER TABLE "organizations" ADD COLUMN "agent_notify_until_hour" SMALLINT;
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_agent_notify_hours_check" CHECK (
  ("agent_notify_from_hour" IS NULL AND "agent_notify_until_hour" IS NULL)
  OR ("agent_notify_from_hour" BETWEEN 0 AND 23 AND "agent_notify_until_hour" BETWEEN 0 AND 23
      AND "agent_notify_from_hour" <> "agent_notify_until_hour")
);
