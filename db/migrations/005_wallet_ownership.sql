BEGIN;
CREATE TABLE sl_wallet_challenges (
 tenant_id uuid NOT NULL,
 id uuid NOT NULL,
 session_id uuid NOT NULL,
 address_hex text NOT NULL CHECK(address_hex ~ '^(0|2)[0][a-f0-9]{112}$|^60[a-f0-9]{56}$'),
 payload_hex text NOT NULL CHECK(length(payload_hex) BETWEEN 2 AND 4096 AND payload_hex ~ '^[a-f0-9]+$'),
 created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL,
 consumed_at timestamptz,
 PRIMARY KEY(tenant_id,id),
 FOREIGN KEY(tenant_id,session_id) REFERENCES sl_browser_sessions(tenant_id,id),
 CHECK(expires_at>created_at)
);
CREATE INDEX sl_wallet_challenge_rate ON sl_wallet_challenges(tenant_id,created_at);
CREATE TABLE sl_verified_wallets (
 tenant_id uuid NOT NULL,
 id uuid NOT NULL,
 challenge_id uuid NOT NULL,
 address_hex text NOT NULL,
 payment_key_hash text NOT NULL CHECK(payment_key_hash ~ '^[a-f0-9]{56}$'),
 subject text NOT NULL,
 proof_digest text NOT NULL CHECK(proof_digest ~ '^[a-f0-9]{64}$'),
 verified_at timestamptz NOT NULL DEFAULT now(),
 revoked_at timestamptz,
 PRIMARY KEY(tenant_id,id),
 UNIQUE(tenant_id,challenge_id),
 FOREIGN KEY(tenant_id,challenge_id) REFERENCES sl_wallet_challenges(tenant_id,id),
 FOREIGN KEY(tenant_id,subject) REFERENCES sl_memberships(tenant_id,subject)
);
CREATE UNIQUE INDEX sl_wallet_active_address ON sl_verified_wallets(tenant_id,address_hex) WHERE revoked_at IS NULL;
ALTER TABLE sl_wallet_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE sl_wallet_challenges FORCE ROW LEVEL SECURITY;
CREATE POLICY sl_wallet_challenge_scope ON sl_wallet_challenges USING (tenant_id=nullif(current_setting('splitledger.tenant_id',true),'')::uuid) WITH CHECK (tenant_id=nullif(current_setting('splitledger.tenant_id',true),'')::uuid);
ALTER TABLE sl_verified_wallets ENABLE ROW LEVEL SECURITY;
ALTER TABLE sl_verified_wallets FORCE ROW LEVEL SECURITY;
CREATE POLICY sl_verified_wallet_scope ON sl_verified_wallets USING (tenant_id=nullif(current_setting('splitledger.tenant_id',true),'')::uuid) WITH CHECK (tenant_id=nullif(current_setting('splitledger.tenant_id',true),'')::uuid);
REVOKE ALL ON sl_wallet_challenges,sl_verified_wallets FROM PUBLIC;
COMMIT;
