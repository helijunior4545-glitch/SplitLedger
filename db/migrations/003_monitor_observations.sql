BEGIN;
CREATE TABLE sl_monitor_observations (
  tenant_id uuid NOT NULL,
  invoice_id uuid NOT NULL,
  invoice_version bigint NOT NULL CHECK (invoice_version >= 0),
  status text NOT NULL CHECK (status IN ('waiting','confirming','verified','review_required','provider_unavailable','not_found','issued')),
  confirmations integer CHECK (confirmations >= 0),
  checked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,invoice_id),
  FOREIGN KEY (tenant_id,invoice_id) REFERENCES sl_invoices(tenant_id,id)
);
ALTER TABLE sl_monitor_observations ENABLE ROW LEVEL SECURITY;
ALTER TABLE sl_monitor_observations FORCE ROW LEVEL SECURITY;
CREATE POLICY sl_monitor_scope ON sl_monitor_observations
 USING (tenant_id = nullif(current_setting('splitledger.tenant_id',true),'')::uuid)
 WITH CHECK (tenant_id = nullif(current_setting('splitledger.tenant_id',true),'')::uuid);
REVOKE ALL ON sl_monitor_observations FROM PUBLIC;
COMMIT;
