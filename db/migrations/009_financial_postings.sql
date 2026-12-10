BEGIN;
ALTER TABLE sl_invoices
 ADD COLUMN customer_reference text CHECK(char_length(customer_reference) BETWEEN 1 AND 120),
 ADD COLUMN order_reference text CHECK(char_length(order_reference) BETWEEN 1 AND 120);

CREATE TABLE sl_financial_postings (
 tenant_id uuid NOT NULL,
 invoice_id uuid NOT NULL,
 sequence bigint NOT NULL,
 external_reference text NOT NULL CHECK(char_length(external_reference) BETWEEN 1 AND 120),
 subject text NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,invoice_id),
 UNIQUE(tenant_id,external_reference),
 FOREIGN KEY(tenant_id,invoice_id,sequence) REFERENCES sl_webhook_outbox(tenant_id,invoice_id,sequence),
 FOREIGN KEY(tenant_id,subject) REFERENCES sl_memberships(tenant_id,subject)
);
ALTER TABLE sl_financial_postings ENABLE ROW LEVEL SECURITY;
ALTER TABLE sl_financial_postings FORCE ROW LEVEL SECURITY;
CREATE POLICY sl_financial_posting_scope ON sl_financial_postings
 USING (tenant_id=nullif(current_setting('splitledger.tenant_id',true),'')::uuid)
 WITH CHECK (tenant_id=nullif(current_setting('splitledger.tenant_id',true),'')::uuid);
CREATE TRIGGER sl_financial_postings_append_only BEFORE UPDATE OR DELETE ON sl_financial_postings
 FOR EACH ROW EXECUTE FUNCTION sl_reject_event_mutation();
REVOKE ALL ON sl_financial_postings FROM PUBLIC;
COMMIT;
