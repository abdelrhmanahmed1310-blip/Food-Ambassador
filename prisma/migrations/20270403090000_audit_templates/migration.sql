-- Audit templates with weighted scoring and knock-out questions (ADR-307). Additive only.
CREATE TABLE "audit_templates" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "pass_mark" DECIMAL(5,2) NOT NULL,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "archived_at" TIMESTAMPTZ(3),
    CONSTRAINT "audit_templates_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "audit_templates_organization_id_id_key" ON "audit_templates"("organization_id", "id");
CREATE UNIQUE INDEX "audit_templates_organization_id_code_key" ON "audit_templates"("organization_id", "code");
ALTER TABLE "audit_templates" ADD CONSTRAINT "audit_templates_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "audit_template_questions" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "template_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "section" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "weight" INTEGER NOT NULL,
    "critical" BOOLEAN NOT NULL DEFAULT false,
    "archived_at" TIMESTAMPTZ(3),
    CONSTRAINT "audit_template_questions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "audit_template_questions_organization_id_id_key" ON "audit_template_questions"("organization_id", "id");
CREATE INDEX "audit_template_questions_organization_id_template_id_idx" ON "audit_template_questions"("organization_id", "template_id");
ALTER TABLE "audit_template_questions" ADD CONSTRAINT "audit_template_questions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "audit_template_questions" ADD CONSTRAINT "audit_template_questions_organization_id_template_id_fkey" FOREIGN KEY ("organization_id", "template_id") REFERENCES "audit_templates"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "audit_answers" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "audit_id" UUID NOT NULL,
    "question_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "section" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "weight" INTEGER NOT NULL,
    "critical" BOOLEAN NOT NULL,
    "answer" VARCHAR(3) NOT NULL,
    "note" TEXT,
    "answered_by_user_id" UUID NOT NULL,
    "answered_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "audit_answers_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "audit_answers_organization_id_audit_id_question_id_key" ON "audit_answers"("organization_id", "audit_id", "question_id");
ALTER TABLE "audit_answers" ADD CONSTRAINT "audit_answers_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "audit_answers" ADD CONSTRAINT "audit_answers_organization_id_audit_id_fkey" FOREIGN KEY ("organization_id", "audit_id") REFERENCES "audits"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "audits" ADD COLUMN "template_id" UUID,
ADD COLUMN "score" DECIMAL(5,2),
ADD COLUMN "knocked_out" BOOLEAN,
ADD COLUMN "passed" BOOLEAN;
ALTER TABLE "audits" ADD CONSTRAINT "audits_organization_id_template_id_fkey" FOREIGN KEY ("organization_id", "template_id") REFERENCES "audit_templates"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (ADR-307) --------------------------------------------------------
ALTER TABLE "audit_templates" ADD CONSTRAINT "audit_templates_check" CHECK ("pass_mark" > 0 AND "pass_mark" <= 100);
ALTER TABLE "audit_template_questions" ADD CONSTRAINT "audit_template_questions_check" CHECK ("weight" BETWEEN 1 AND 10);
ALTER TABLE "audit_answers" ADD CONSTRAINT "audit_answers_check" CHECK ("answer" IN ('YES', 'NO', 'NA') AND "weight" BETWEEN 1 AND 10);
ALTER TABLE "audits" ADD CONSTRAINT "audits_score_check" CHECK ("score" IS NULL OR ("score" >= 0 AND "score" <= 100));
GRANT SELECT, INSERT, UPDATE, DELETE ON "audit_templates", "audit_template_questions", "audit_answers" TO fa_tenant;
ALTER TABLE "audit_templates" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "audit_templates" USING ("organization_id" = current_organization_id())
  WITH CHECK ("organization_id" = current_organization_id());
ALTER TABLE "audit_template_questions" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "audit_template_questions" USING ("organization_id" = current_organization_id())
  WITH CHECK ("organization_id" = current_organization_id());
ALTER TABLE "audit_answers" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "audit_answers" USING ("organization_id" = current_organization_id())
  WITH CHECK ("organization_id" = current_organization_id());
