-- Health Index self-assessment (ADR-316): answers to good-practice questions. Additive only.
CREATE TABLE "health_self_answers" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "question" VARCHAR(40) NOT NULL,
    "level" SMALLINT,
    "note" TEXT,
    "questions_version" INTEGER NOT NULL,
    "answered_by_user_id" UUID NOT NULL,
    "answered_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "health_self_answers_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "health_self_answers_organization_id_question_answered_at_idx" ON "health_self_answers"("organization_id", "question", "answered_at");
ALTER TABLE "health_self_answers" ADD CONSTRAINT "health_self_answers_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (ADR-316) --------------------------------------------------------
ALTER TABLE "health_self_answers" ADD CONSTRAINT "health_self_answers_check"
  CHECK (("level" IS NULL OR "level" BETWEEN 0 AND 4) AND "questions_version" >= 1);
-- Answers are a history: a new answer is added, earlier ones are kept as they were.
GRANT SELECT, INSERT ON "health_self_answers" TO fa_tenant;
ALTER TABLE "health_self_answers" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "health_self_answers" USING ("organization_id" = current_organization_id())
  WITH CHECK ("organization_id" = current_organization_id());
