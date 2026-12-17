CREATE SCHEMA IF NOT EXISTS splitledger_stellar;
CREATE TABLE IF NOT EXISTS splitledger_stellar.iam_schema_version (
 version integer PRIMARY KEY CHECK(version=1)
);
INSERT INTO splitledger_stellar.iam_schema_version VALUES(1) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS splitledger_stellar.iam_accounts (
 id uuid PRIMARY KEY, wallet text NOT NULL UNIQUE CHECK(wallet ~ '^G[A-Z2-7]{55}$'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS splitledger_stellar.iam_challenges (
 id uuid PRIMARY KEY, wallet text NOT NULL, message text NOT NULL, expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS iam_challenge_expiry ON splitledger_stellar.iam_challenges(expires_at);
CREATE TABLE IF NOT EXISTS splitledger_stellar.iam_sessions (
 token_hash text PRIMARY KEY CHECK(token_hash ~ '^[a-f0-9]{64}$'),
 account_id uuid NOT NULL REFERENCES splitledger_stellar.iam_accounts(id), audience text NOT NULL, expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS iam_session_expiry ON splitledger_stellar.iam_sessions(expires_at);
CREATE TABLE IF NOT EXISTS splitledger_stellar.organizations (
 id uuid PRIMARY KEY, name text NOT NULL CHECK(length(name) BETWEEN 1 AND 100),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS splitledger_stellar.iam_memberships (
 organization_id uuid NOT NULL REFERENCES splitledger_stellar.organizations(id),
 account_id uuid NOT NULL REFERENCES splitledger_stellar.iam_accounts(id),
 role text NOT NULL CHECK(role IN ('owner','requester','reviewer','viewer')),
 active boolean NOT NULL DEFAULT true, PRIMARY KEY(organization_id,account_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS iam_one_owner ON splitledger_stellar.iam_memberships(organization_id) WHERE role='owner';
CREATE TABLE IF NOT EXISTS splitledger_stellar.iam_invites (
 token_hash text PRIMARY KEY CHECK(token_hash ~ '^[a-f0-9]{64}$'),
 organization_id uuid NOT NULL REFERENCES splitledger_stellar.organizations(id),
 wallet text NOT NULL, role text NOT NULL CHECK(role IN ('requester','reviewer','viewer')),
 expires_at timestamptz NOT NULL, used_at timestamptz
);
CREATE INDEX IF NOT EXISTS iam_invite_org ON splitledger_stellar.iam_invites(organization_id);
-- Separate from legacy bearer-capability workspaces. No public slw_ token is issued.
CREATE TABLE IF NOT EXISTS splitledger_stellar.organization_workspaces (
 id uuid PRIMARY KEY, organization_id uuid NOT NULL REFERENCES splitledger_stellar.organizations(id),
 expires_at timestamptz NOT NULL, state text NOT NULL CHECK(octet_length(state)<=4194304),
 revision bigint NOT NULL DEFAULT 0 CHECK(revision>=0), created_at timestamptz NOT NULL DEFAULT clock_timestamp(), UNIQUE(organization_id,id)
);
CREATE INDEX IF NOT EXISTS iam_workspace_org ON splitledger_stellar.organization_workspaces(organization_id);
CREATE TABLE IF NOT EXISTS splitledger_stellar.iam_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 organization_id uuid NOT NULL REFERENCES splitledger_stellar.organizations(id),
 actor_id uuid NOT NULL REFERENCES splitledger_stellar.iam_accounts(id),
 action text NOT NULL, target_id uuid, workspace_id uuid, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(organization_id,workspace_id) REFERENCES splitledger_stellar.organization_workspaces(organization_id,id)
);
CREATE INDEX IF NOT EXISTS iam_audit_org ON splitledger_stellar.iam_audit(organization_id,id DESC);
