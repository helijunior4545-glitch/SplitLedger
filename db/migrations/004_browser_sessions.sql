BEGIN;
CREATE TABLE sl_browser_sessions (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  credential_id uuid NOT NULL,
  secret_digest bytea NOT NULL CHECK(octet_length(secret_digest)=32),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  PRIMARY KEY(tenant_id,id),
  FOREIGN KEY(tenant_id,credential_id) REFERENCES sl_api_credentials(tenant_id,id) ON DELETE CASCADE,
  CHECK(expires_at>created_at)
);
CREATE INDEX sl_browser_sessions_expiry ON sl_browser_sessions(tenant_id,expires_at);
ALTER TABLE sl_browser_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE sl_browser_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY sl_browser_session_scope ON sl_browser_sessions
  USING (tenant_id=nullif(current_setting('splitledger.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id=nullif(current_setting('splitledger.tenant_id',true),'')::uuid);
REVOKE ALL ON sl_browser_sessions FROM PUBLIC;
COMMIT;
