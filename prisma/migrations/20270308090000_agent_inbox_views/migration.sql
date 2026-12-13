-- A person's saved sets of inbox filters (ADR-227).
CREATE TABLE "agent_inbox_views" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "filters" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "agent_inbox_views_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "agent_inbox_views_organization_id_user_id_name_key" ON "agent_inbox_views"("organization_id", "user_id", "name");
ALTER TABLE "agent_inbox_views" ADD CONSTRAINT "agent_inbox_views_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "agent_inbox_views" ADD CONSTRAINT "agent_inbox_views_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Hand-written (ADR-227) --------------------------------------------------------
ALTER TABLE "agent_inbox_views" ADD CONSTRAINT "agent_inbox_views_name_check"
  CHECK (char_length("name") BETWEEN 1 AND 40 AND jsonb_typeof("filters") = 'object');
GRANT SELECT, INSERT, UPDATE, DELETE ON "agent_inbox_views" TO fa_tenant;
ALTER TABLE "agent_inbox_views" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "agent_inbox_views" USING ("organization_id" = current_organization_id())
  WITH CHECK ("organization_id" = current_organization_id());
