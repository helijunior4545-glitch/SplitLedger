BEGIN;
CREATE TABLE sl_api_credentials (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  subject text NOT NULL,
  secret_digest bytea NOT NULL CHECK (octet_length(secret_digest)=32),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  PRIMARY KEY (tenant_id,id),
  FOREIGN KEY (tenant_id,subject) REFERENCES sl_memberships(tenant_id,subject),
  CHECK (expires_at > created_at)
);
ALTER TABLE sl_api_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE sl_api_credentials FORCE ROW LEVEL SECURITY;
CREATE POLICY sl_credential_scope ON sl_api_credentials
  USING (tenant_id = nullif(current_setting('splitledger.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('splitledger.tenant_id',true),'')::uuid);
REVOKE ALL ON sl_api_credentials FROM PUBLIC;
ALTER TABLE sl_invoices ADD CONSTRAINT sl_invoice_output_canonical
  CHECK (invoice_output IS NULL OR
    (invoice_output ~ '^[a-f0-9]{64}#(0|[1-9][0-9]{0,4})$'
     AND split_part(invoice_output,'#',2)::integer <= 65535));
COMMIT;
