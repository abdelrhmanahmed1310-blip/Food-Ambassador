-- ADR-255: a person's choice to also get a notification kind by email (off by default).
ALTER TABLE "notification_preferences" ADD COLUMN "email" BOOLEAN NOT NULL DEFAULT false;
