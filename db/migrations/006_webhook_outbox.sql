BEGIN;
CREATE TABLE sl_webhook_outbox (
 tenant_id uuid NOT NULL,
 invoice_id uuid NOT NULL,
 sequence bigint NOT NULL,
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','sending','delivered','dead')),
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 8),
 next_attempt_at timestamptz NOT NULL DEFAULT now(),
 lease_id uuid,
 lease_until timestamptz,
 delivered_at timestamptz,
 PRIMARY KEY(tenant_id,invoice_id,sequence),
 FOREIGN KEY(tenant_id,invoice_id,sequence) REFERENCES sl_payment_events(tenant_id,invoice_id,sequence),
 CHECK((state='sending')=(lease_id IS NOT NULL AND lease_until IS NOT NULL))
);
CREATE INDEX sl_webhook_due ON sl_webhook_outbox(tenant_id,state,next_attempt_at);
ALTER TABLE sl_webhook_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE sl_webhook_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY sl_webhook_scope ON sl_webhook_outbox
 USING (tenant_id=nullif(current_setting('splitledger.tenant_id',true),'')::uuid)
 WITH CHECK (tenant_id=nullif(current_setting('splitledger.tenant_id',true),'')::uuid);
REVOKE ALL ON sl_webhook_outbox FROM PUBLIC;
CREATE FUNCTION sl_enqueue_webhook() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF NEW.kind='confirmation_reached' THEN
  INSERT INTO public.sl_webhook_outbox(tenant_id,invoice_id,sequence) VALUES(NEW.tenant_id,NEW.invoice_id,NEW.sequence);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER sl_payment_webhook AFTER INSERT ON sl_payment_events FOR EACH ROW EXECUTE FUNCTION sl_enqueue_webhook();
COMMIT;
