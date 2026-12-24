-- Drafts written by Claude for people to review and approve (ADR-304).
CREATE TABLE "ai_drafts" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "kind" VARCHAR(16) NOT NULL,
    "entity_id" UUID NOT NULL,
    "request" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "verify_points" JSONB NOT NULL DEFAULT '[]',
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ai_drafts_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ai_drafts_organization_id_kind_entity_id_key" ON "ai_drafts"("organization_id", "kind", "entity_id");
ALTER TABLE "ai_drafts" ADD CONSTRAINT "ai_drafts_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (ADR-304) --------------------------------------------------------
ALTER TABLE "ai_drafts" ADD CONSTRAINT "ai_drafts_check" CHECK (
  "kind" IN ('SOP', 'HACCP_PLAN') AND "input_tokens" >= 0 AND "output_tokens" >= 0
);
GRANT SELECT, INSERT, UPDATE, DELETE ON "ai_drafts" TO fa_tenant;
ALTER TABLE "ai_drafts" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "ai_drafts" USING ("organization_id" = current_organization_id())
  WITH CHECK ("organization_id" = current_organization_id());
