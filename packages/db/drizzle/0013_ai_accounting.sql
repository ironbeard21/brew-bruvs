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
