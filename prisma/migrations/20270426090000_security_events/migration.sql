-- Security events for the Admin Control Center (ADR-328). Additive only.

CREATE TABLE "security_events" (
    "id" UUID NOT NULL,
    "kind" VARCHAR(24) NOT NULL,
    "user_id" UUID,
    "email" TEXT,
    "ip" TEXT,
    "user_agent" TEXT,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "security_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "security_events_occurred_at_idx" ON "security_events"("occurred_at" DESC);

CREATE INDEX "security_events_user_id_occurred_at_idx" ON "security_events"("user_id", "occurred_at");

CREATE INDEX "security_events_kind_occurred_at_idx" ON "security_events"("kind", "occurred_at");

-- Hand-written (ADR-328) --------------------------------------------------------
ALTER TABLE "security_events" ADD CONSTRAINT "security_events_kind_check" CHECK (
  "kind" IN ('ACCOUNT_CREATED','SIGN_IN','SIGN_IN_FAILED','TWO_FACTOR_FAILED','TWO_FACTOR_SETUP',
             'TWO_FACTOR_DISABLED','PASSWORD_CHANGED','SESSIONS_REVOKED')
);
-- Platform data: no grant to fa_tenant, and row-level security with no policy
-- so a tenant connection could read nothing even if granted by mistake.
ALTER TABLE "security_events" ENABLE ROW LEVEL SECURITY;
