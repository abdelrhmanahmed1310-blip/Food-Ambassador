-- Consent records (ADR-318): the history behind each guest's marketing consent. Additive only.
CREATE TABLE "consent_records" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "purpose" VARCHAR(20) NOT NULL,
    "granted" BOOLEAN NOT NULL,
    "method" VARCHAR(20) NOT NULL,
    "recorded_by_user_id" UUID,
    "recorded_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "consent_records_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "consent_records_organization_id_customer_id_recorded_at_idx" ON "consent_records"("organization_id", "customer_id", "recorded_at");
CREATE INDEX "consent_records_organization_id_recorded_at_idx" ON "consent_records"("organization_id", "recorded_at");
ALTER TABLE "consent_records" ADD CONSTRAINT "consent_records_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "consent_records" ADD CONSTRAINT "consent_records_organization_id_customer_id_fkey" FOREIGN KEY ("organization_id", "customer_id") REFERENCES "pos_customers"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (ADR-318) --------------------------------------------------------
ALTER TABLE "consent_records" ADD CONSTRAINT "consent_records_check" CHECK (
  "purpose" IN ('MARKETING')
  AND "method" IN ('TILL', 'STAFF_ENTRY', 'IMPORT', 'UNSUBSCRIBE_LINK', 'ERASURE', 'BEFORE_RECORDS')
);
-- Evidence is never changed or removed.
CREATE FUNCTION consent_records_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'consent records cannot be changed or deleted' USING ERRCODE = 'P0001';
END;
$$;
CREATE TRIGGER "consent_records_append_only" BEFORE UPDATE OR DELETE ON "consent_records"
  FOR EACH ROW EXECUTE FUNCTION consent_records_append_only();
GRANT SELECT, INSERT ON "consent_records" TO fa_tenant;
ALTER TABLE "consent_records" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "consent_records" USING ("organization_id" = current_organization_id())
  WITH CHECK ("organization_id" = current_organization_id());

-- Guests who consented before these records: one record each, dated when they consented.
INSERT INTO "consent_records" ("id", "organization_id", "customer_id", "purpose", "granted", "method", "recorded_at")
SELECT gen_random_uuid(), "organization_id", "id", 'MARKETING', true, 'BEFORE_RECORDS', COALESCE("consent_at", "created_at")
FROM "pos_customers"
WHERE "marketing_consent" = true AND "erased_at" IS NULL;
