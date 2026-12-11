BEGIN;
CREATE TABLE sl_password_accounts (
  email text PRIMARY KEY CHECK (length(email) BETWEEN 3 AND 254),
  tenant_id uuid NOT NULL,
  credential_id uuid NOT NULL,
  salt bytea NOT NULL CHECK (octet_length(salt) = 16),
  password_digest bytea NOT NULL CHECK (octet_length(password_digest) = 32),
  FOREIGN KEY (tenant_id, credential_id) REFERENCES sl_api_credentials(tenant_id,id) ON DELETE CASCADE
);
ALTER TABLE sl_password_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE sl_password_accounts FORCE ROW LEVEL SECURITY;
CREATE POLICY sl_password_account_scope ON sl_password_accounts
  USING (email = current_setting('splitledger.login_email',true))
  WITH CHECK (email = current_setting('splitledger.login_email',true)
    AND tenant_id = nullif(current_setting('splitledger.tenant_id',true),'')::uuid);
REVOKE ALL ON sl_password_accounts FROM PUBLIC;
COMMIT;
