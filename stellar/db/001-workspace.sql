-- Dedicated schema, never modifies Cardano or Studio tables.
CREATE SCHEMA IF NOT EXISTS splitledger_stellar;
CREATE TABLE IF NOT EXISTS splitledger_stellar.schema_version (
    version integer PRIMARY KEY CHECK (version = 1)
);
INSERT INTO splitledger_stellar.schema_version(version) VALUES (1) ON CONFLICT DO NOTHING;

-- TEXT deliberately preserves object key order, unlike JSONB, for existing SHA-256 proofs.
CREATE TABLE IF NOT EXISTS splitledger_stellar.workspaces (
    id uuid PRIMARY KEY,
    expires_at timestamptz NOT NULL,
    state text NOT NULL CHECK (octet_length(state) <= 4194304),
    revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS workspaces_expiry ON splitledger_stellar.workspaces(expires_at);
CREATE TABLE IF NOT EXISTS splitledger_stellar.capabilities (
    token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    workspace_id uuid NOT NULL REFERENCES splitledger_stellar.workspaces(id) ON DELETE RESTRICT,
    role text NOT NULL CHECK(role IN ('requester','reviewer')),
    UNIQUE(workspace_id, role)
);
