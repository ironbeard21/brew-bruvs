-- Reverses 0013_ai_accounting.sql. Hand-written; keep in step with the up migration.
-- Lossy: the month ledger is dropped (ai_requests still holds each request's costs), and every
-- consent outlives the provider revision it was given for.
DROP TABLE "ai_budget_months";
ALTER TABLE "ai_providers" DROP COLUMN "consent_revision";
