-- ADR-196: a note on an agent proposal may name one teammate who could decide it.
ALTER TABLE "agent_proposal_comments" ADD COLUMN "mentioned_user_id" UUID;
ALTER TABLE "agent_proposal_comments" ADD CONSTRAINT "agent_proposal_comments_mentioned_user_id_fkey" FOREIGN KEY ("mentioned_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "agent_proposal_comments" ADD CONSTRAINT "agent_proposal_comments_mention_check"
  CHECK ("mentioned_user_id" IS NULL OR "mentioned_user_id" <> "user_id");
