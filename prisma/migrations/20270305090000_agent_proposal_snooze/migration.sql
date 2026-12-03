-- A person can snooze an open proposal for a while (ADR-221): it leaves the inbox,
-- gets no reminders and isn't closed as stale until then.
ALTER TABLE "agent_proposals" ADD COLUMN "snoozed_until" TIMESTAMPTZ(3);
ALTER TABLE "agent_proposals" ADD COLUMN "snoozed_by_user_id" UUID;
