-- Agent roles (ADR-324). Additive only.

ALTER TABLE "recommendations" ADD COLUMN     "owner_role" VARCHAR(30);

CREATE TABLE "agent_role_settings" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "role_key" VARCHAR(30) NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "name" TEXT,
    "mandate" TEXT,
    "manager_user_id" UUID,
    "updated_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "agent_role_settings_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "agent_role_notes" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "role_key" VARCHAR(30) NOT NULL,
    "body" TEXT NOT NULL,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "archived_at" TIMESTAMPTZ(3),
    "archived_by_user_id" UUID,

    CONSTRAINT "agent_role_notes_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "agent_role_settings_organization_id_role_key_key" ON "agent_role_settings"("organization_id", "role_key");

CREATE INDEX "agent_role_notes_organization_id_role_key_archived_at_idx" ON "agent_role_notes"("organization_id", "role_key", "archived_at");

ALTER TABLE "agent_role_settings" ADD CONSTRAINT "agent_role_settings_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "agent_role_notes" ADD CONSTRAINT "agent_role_notes_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (ADR-324) --------------------------------------------------------
ALTER TABLE "agent_role_settings" ADD CONSTRAINT "agent_role_settings_check" CHECK (
  "role_key" ~ '^[A-Z_]{2,30}$' AND ("name" IS NULL OR length("name") <= 80)
);
ALTER TABLE "agent_role_notes" ADD CONSTRAINT "agent_role_notes_check" CHECK (
  "role_key" ~ '^[A-Z_]{2,30}$' AND length("body") BETWEEN 1 AND 2000
  AND (("archived_at" IS NULL) = ("archived_by_user_id" IS NULL))
);
-- A recommendation may now name an agent role as responsible.
ALTER TABLE "recommendations" DROP CONSTRAINT "recommendations_check";
ALTER TABLE "recommendations" ADD CONSTRAINT "recommendations_check" CHECK (
  "risk" IN ('LOW','MEDIUM','HIGH','CRITICAL')
  AND "source" IN ('MANUAL','HEALTH_INDEX','REGULATORY','AGENT','VALUE','OTHER')
  AND "approval_status" IN ('PENDING','APPROVED','REJECTED')
  AND "implementation_status" IN ('NOT_STARTED','IN_PROGRESS','DONE','CANCELLED')
  AND "effectiveness" IN ('PENDING','EFFECTIVE','NOT_EFFECTIVE')
  AND ("owner_user_id" IS NOT NULL OR "owner_agent" IS NOT NULL OR "owner_role" IS NOT NULL)
  AND (("estimated_benefit" IS NULL) = ("currency" IS NULL))
  AND (("approval_status" = 'PENDING' AND "decided_at" IS NULL)
    OR ("approval_status" <> 'PENDING' AND "decided_at" IS NOT NULL AND "decided_by_user_id" IS NOT NULL
        AND "decided_by_user_id" <> "created_by_user_id"))
  AND ("implementation_status" IN ('NOT_STARTED','CANCELLED') OR "approval_status" = 'APPROVED')
  AND ("effectiveness" = 'PENDING' OR ("implementation_status" = 'DONE' AND "verified_at" IS NOT NULL
       AND "verified_by_user_id" IS NOT NULL AND "effectiveness_note" IS NOT NULL))
);
GRANT SELECT, INSERT, UPDATE ON "agent_role_settings", "agent_role_notes" TO fa_tenant;
ALTER TABLE "agent_role_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "agent_role_notes" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "agent_role_settings" USING ("organization_id" = current_organization_id()) WITH CHECK ("organization_id" = current_organization_id());
CREATE POLICY "tenant_isolation" ON "agent_role_notes" USING ("organization_id" = current_organization_id()) WITH CHECK ("organization_id" = current_organization_id());
