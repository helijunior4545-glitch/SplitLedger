BEGIN;
ALTER TABLE sl_payment_events DROP CONSTRAINT sl_payment_events_kind_check;
ALTER TABLE sl_payment_events ADD CONSTRAINT sl_payment_events_kind_check CHECK (kind IN ('issuance_prepared','issuance_submitted','issuance_observed','settlement_observed','confirmation_reached','cancellation_observed','mismatch_observed','rollback_observed'));
COMMIT;
