-- ADR-194: short notes on agent proposals, so a team can coordinate before deciding.
CREATE TABLE "agent_proposal_comments" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "proposal_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "text" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "agent_proposal_comments_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "agent_proposal_comments_organization_id_proposal_id_created_idx" ON "agent_proposal_comments"("organization_id", "proposal_id", "created_at");
CREATE INDEX "agent_proposal_comments_organization_id_created_at_idx" ON "agent_proposal_comments"("organization_id", "created_at");
ALTER TABLE "agent_proposal_comments" ADD CONSTRAINT "agent_proposal_comments_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "agent_proposal_comments" ADD CONSTRAINT "agent_proposal_comments_organization_id_proposal_id_fkey" FOREIGN KEY ("organization_id", "proposal_id") REFERENCES "agent_proposals"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "agent_proposal_comments" ADD CONSTRAINT "agent_proposal_comments_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (ADR-194) --------------------------------------------------------
ALTER TABLE "agent_proposal_comments" ADD CONSTRAINT "agent_proposal_comments_text_check"
  CHECK (char_length("text") BETWEEN 1 AND 500);
-- Comments are kept as written: no updates or deletes for the app.
GRANT SELECT, INSERT ON "agent_proposal_comments" TO fa_tenant;
ALTER TABLE "agent_proposal_comments" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "agent_proposal_comments" USING ("organization_id" = current_organization_id())
  WITH CHECK ("organization_id" = current_organization_id());
