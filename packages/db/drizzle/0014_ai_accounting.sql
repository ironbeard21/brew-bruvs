CREATE TABLE "ai_budget_months" (
	"month" date PRIMARY KEY NOT NULL,
	"committed_micros" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "ai_budget_months_committed_nonneg" CHECK ("ai_budget_months"."committed_micros" >= 0)
);
--> statement-breakpoint
ALTER TABLE "ai_providers" ADD COLUMN "consent_revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
-- The ledger is written only by the owning role, inside the reservation's transaction; brew_app
-- (users' requests) sees none of it.
ALTER TABLE ai_budget_months ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- One enabled provider per feature (ADR-0013), whoever writes. The lock serializes enabling, so
-- two concurrent writers can't both find a feature free; the second sees the first's row.
CREATE FUNCTION app.ai_one_provider_per_feature() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.enabled THEN
    PERFORM pg_advisory_xact_lock(hashtext('ai_providers.features'));
    IF EXISTS (
      SELECT 1 FROM ai_providers p
      WHERE p.enabled AND p.id <> NEW.id AND p.features && NEW.features
    ) THEN
      RAISE EXCEPTION 'another enabled AI provider already answers one of these features'
        USING ERRCODE = 'unique_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER ai_providers_one_per_feature BEFORE INSERT OR UPDATE ON ai_providers
  FOR EACH ROW EXECUTE FUNCTION app.ai_one_provider_per_feature();
