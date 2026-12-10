BEGIN;
CREATE TABLE sl_webhook_recoveries (
 tenant_id uuid NOT NULL,
 invoice_id uuid NOT NULL,
 sequence bigint NOT NULL,
 recovery integer NOT NULL CHECK(recovery BETWEEN 1 AND 2),
 subject text NOT NULL,
 previous_attempts integer NOT NULL CHECK(previous_attempts=8),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,invoice_id,sequence,recovery),
 FOREIGN KEY(tenant_id,invoice_id,sequence) REFERENCES sl_webhook_outbox(tenant_id,invoice_id,sequence),
 FOREIGN KEY(tenant_id,subject) REFERENCES sl_memberships(tenant_id,subject)
);
ALTER TABLE sl_webhook_recoveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE sl_webhook_recoveries FORCE ROW LEVEL SECURITY;
CREATE POLICY sl_webhook_recovery_scope ON sl_webhook_recoveries
 USING (tenant_id=nullif(current_setting('splitledger.tenant_id',true),'')::uuid)
 WITH CHECK (tenant_id=nullif(current_setting('splitledger.tenant_id',true),'')::uuid);
CREATE TRIGGER sl_webhook_recoveries_append_only BEFORE UPDATE OR DELETE ON sl_webhook_recoveries
 FOR EACH ROW EXECUTE FUNCTION sl_reject_event_mutation();
REVOKE ALL ON sl_webhook_recoveries FROM PUBLIC;
COMMIT;
