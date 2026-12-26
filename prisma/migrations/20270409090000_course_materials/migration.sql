-- Course material and quizzes (ADR-313). Additive only.
ALTER TYPE "TrainingRecordSource" ADD VALUE 'QUIZ';

CREATE TABLE "course_materials" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "version_no" INTEGER NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'DRAFT',
    "content" TEXT NOT NULL,
    "pass_percent" INTEGER NOT NULL,
    "source_version_ids" JSONB NOT NULL DEFAULT '[]',
    "author_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approved_by_user_id" UUID,
    "approved_at" TIMESTAMPTZ(3),
    "superseded_at" TIMESTAMPTZ(3),
    CONSTRAINT "course_materials_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "course_materials_organization_id_id_key" ON "course_materials"("organization_id", "id");
CREATE UNIQUE INDEX "course_materials_organization_id_course_id_version_no_key" ON "course_materials"("organization_id", "course_id", "version_no");
ALTER TABLE "course_materials" ADD CONSTRAINT "course_materials_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "course_materials" ADD CONSTRAINT "course_materials_organization_id_course_id_fkey" FOREIGN KEY ("organization_id", "course_id") REFERENCES "training_courses"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "quiz_questions" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "material_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "prompt" TEXT NOT NULL,
    "options" JSONB NOT NULL,
    "correct_option" INTEGER NOT NULL,
    "explanation" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "quiz_questions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "quiz_questions_organization_id_id_key" ON "quiz_questions"("organization_id", "id");
CREATE INDEX "quiz_questions_organization_id_material_id_idx" ON "quiz_questions"("organization_id", "material_id");
ALTER TABLE "quiz_questions" ADD CONSTRAINT "quiz_questions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "quiz_questions" ADD CONSTRAINT "quiz_questions_organization_id_material_id_fkey" FOREIGN KEY ("organization_id", "material_id") REFERENCES "course_materials"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "quiz_attempts" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "material_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "answers" JSONB NOT NULL,
    "correct_count" INTEGER NOT NULL,
    "total" INTEGER NOT NULL,
    "score_percent" DECIMAL(5,2) NOT NULL,
    "passed" BOOLEAN NOT NULL,
    "training_record_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "quiz_attempts_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "quiz_attempts_organization_id_employee_id_material_id_idx" ON "quiz_attempts"("organization_id", "employee_id", "material_id");
ALTER TABLE "quiz_attempts" ADD CONSTRAINT "quiz_attempts_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "quiz_attempts" ADD CONSTRAINT "quiz_attempts_organization_id_material_id_fkey" FOREIGN KEY ("organization_id", "material_id") REFERENCES "course_materials"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "quiz_attempts" ADD CONSTRAINT "quiz_attempts_organization_id_employee_id_fkey" FOREIGN KEY ("organization_id", "employee_id") REFERENCES "employees"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (ADR-313) --------------------------------------------------------
ALTER TABLE "course_materials" ADD CONSTRAINT "course_materials_check" CHECK (
  "status" IN ('DRAFT', 'APPROVED', 'SUPERSEDED')
  AND "pass_percent" BETWEEN 1 AND 100
  AND length(trim("content")) > 0
  -- Approved by someone other than whoever wrote or last changed it.
  AND ("status" = 'DRAFT' OR ("approved_by_user_id" IS NOT NULL AND "approved_at" IS NOT NULL))
  AND ("approved_by_user_id" IS NULL OR "approved_by_user_id" <> "author_user_id")
);
-- One draft and one approved version per course at a time.
CREATE UNIQUE INDEX "course_materials_one_draft_key" ON "course_materials"("organization_id", "course_id") WHERE "status" = 'DRAFT';
CREATE UNIQUE INDEX "course_materials_one_approved_key" ON "course_materials"("organization_id", "course_id") WHERE "status" = 'APPROVED';
ALTER TABLE "quiz_questions" ADD CONSTRAINT "quiz_questions_check" CHECK (
  jsonb_typeof("options") = 'array' AND jsonb_array_length("options") BETWEEN 2 AND 5
  AND "correct_option" >= 0 AND "correct_option" < jsonb_array_length("options")
);
ALTER TABLE "quiz_attempts" ADD CONSTRAINT "quiz_attempts_check" CHECK (
  "total" > 0 AND "correct_count" BETWEEN 0 AND "total" AND "score_percent" BETWEEN 0 AND 100
);
ALTER TABLE "ai_drafts" DROP CONSTRAINT "ai_drafts_check";
ALTER TABLE "ai_drafts" ADD CONSTRAINT "ai_drafts_check" CHECK (
  "kind" IN ('SOP', 'HACCP_PLAN', 'COURSE_MATERIAL') AND "input_tokens" >= 0 AND "output_tokens" >= 0
);
GRANT SELECT, INSERT, UPDATE, DELETE ON "course_materials", "quiz_questions", "quiz_attempts" TO fa_tenant;
ALTER TABLE "course_materials" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "course_materials" USING ("organization_id" = current_organization_id())
  WITH CHECK ("organization_id" = current_organization_id());
ALTER TABLE "quiz_questions" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "quiz_questions" USING ("organization_id" = current_organization_id())
  WITH CHECK ("organization_id" = current_organization_id());
ALTER TABLE "quiz_attempts" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "quiz_attempts" USING ("organization_id" = current_organization_id())
  WITH CHECK ("organization_id" = current_organization_id());
