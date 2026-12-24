-- Checklists by shift (ADR-303): when a checklist is due at a branch, and who does it.
CREATE TABLE "checklist_schedules" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "template_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "shift" VARCHAR(10) NOT NULL,
    "due_time" VARCHAR(5) NOT NULL,
    "days" SMALLINT NOT NULL,
    "role_key" VARCHAR(64),
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "archived_at" TIMESTAMPTZ(3),
    CONSTRAINT "checklist_schedules_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "checklist_schedules_organization_id_branch_id_idx" ON "checklist_schedules"("organization_id", "branch_id");
CREATE UNIQUE INDEX "checklist_schedules_organization_id_id_key" ON "checklist_schedules"("organization_id", "id");
ALTER TABLE "checklist_schedules" ADD CONSTRAINT "checklist_schedules_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "checklist_schedules" ADD CONSTRAINT "checklist_schedules_organization_id_template_id_fkey" FOREIGN KEY ("organization_id", "template_id") REFERENCES "checklist_templates"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "checklist_schedules" ADD CONSTRAINT "checklist_schedules_organization_id_branch_id_fkey" FOREIGN KEY ("organization_id", "branch_id") REFERENCES "branches"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (ADR-303) --------------------------------------------------------
ALTER TABLE "checklist_schedules" ADD CONSTRAINT "checklist_schedules_check" CHECK (
  "shift" IN ('OPENING', 'MIDDAY', 'CLOSING', 'OTHER')
  AND "due_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
  AND "days" BETWEEN 1 AND 127
);
-- One live schedule per checklist and branch: a day's run then answers exactly one schedule.
CREATE UNIQUE INDEX "checklist_schedules_live_key" ON "checklist_schedules"("organization_id", "template_id", "branch_id")
  WHERE "archived_at" IS NULL;
GRANT SELECT, INSERT, UPDATE, DELETE ON "checklist_schedules" TO fa_tenant;
ALTER TABLE "checklist_schedules" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "checklist_schedules" USING ("organization_id" = current_organization_id())
  WITH CHECK ("organization_id" = current_organization_id());
