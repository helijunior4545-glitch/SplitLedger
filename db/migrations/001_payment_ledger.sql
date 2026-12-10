-- SplitLedger V2: database foundation. Apply with a dedicated migration role.
-- Runtime role must be non-owner, NOSUPERUSER, NOBYPASSRLS and granted only
-- required privileges. Never expose arbitrary SQL or tenant context to clients.
BEGIN;
CREATE TABLE sl_tenants (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE sl_memberships (
  tenant_id uuid NOT NULL REFERENCES sl_tenants(id),
  subject text NOT NULL CHECK (length(subject) BETWEEN 1 AND 255),
  role text NOT NULL CHECK (role IN ('owner','operator','viewer')),
  PRIMARY KEY (tenant_id, subject)
);
CREATE TABLE sl_invoices (
  tenant_id uuid NOT NULL REFERENCES sl_tenants(id),
  id uuid NOT NULL,
  network text NOT NULL CHECK (network = 'preprod'),
  reference text NOT NULL CHECK (length(reference) BETWEEN 1 AND 80),
  agency_lovelace bigint NOT NULL CHECK (agency_lovelace > 0),
  collaborator_lovelace bigint NOT NULL CHECK (collaborator_lovelace > 0),
  agency_address text,
  collaborator_address text,
  invoice_output text CHECK (invoice_output ~ '^[a-f0-9]{64}#[0-9]{1,5}$'),
  payment_hash text CHECK (payment_hash ~ '^[a-f0-9]{64}$'),
  state text NOT NULL DEFAULT 'draft' CHECK (state IN
    ('draft','issuing','issued','confirming','verified','cancelled','mismatch','rolled_back')),
  version bigint NOT NULL DEFAULT 0 CHECK (version >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,id),
  UNIQUE (network,invoice_output),
  CHECK (agency_address IS NULL OR collaborator_address IS NULL OR agency_address <> collaborator_address),
  CHECK (agency_lovelace <= 45000000000000000 - collaborator_lovelace),
  CHECK (state = 'draft' OR invoice_output IS NOT NULL),
  CHECK (state NOT IN ('confirming','verified','rolled_back') OR payment_hash IS NOT NULL)
);
CREATE TABLE sl_payment_events (
  tenant_id uuid NOT NULL,
  invoice_id uuid NOT NULL,
  sequence bigint NOT NULL CHECK (sequence > 0),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 160),
  kind text NOT NULL CHECK (kind IN ('issuance_submitted','issuance_observed','settlement_observed',
    'confirmation_reached','cancellation_observed','mismatch_observed','rollback_observed')),
  evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,invoice_id,sequence),
  UNIQUE (tenant_id,invoice_id,idempotency_key),
  FOREIGN KEY (tenant_id,invoice_id) REFERENCES sl_invoices(tenant_id,id)
);
CREATE INDEX sl_invoices_monitor_idx ON sl_invoices (tenant_id,state,updated_at);
ALTER TABLE sl_tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE sl_tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY sl_tenant_scope ON sl_tenants USING
  (id = nullif(current_setting('splitledger.tenant_id',true),'')::uuid)
  WITH CHECK (id = nullif(current_setting('splitledger.tenant_id',true),'')::uuid);
DO $$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['sl_memberships','sl_invoices','sl_payment_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',tab);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',tab);
    EXECUTE format('CREATE POLICY tenant_scope ON %I USING (tenant_id = nullif(current_setting(''splitledger.tenant_id'',true),'''')::uuid) WITH CHECK (tenant_id = nullif(current_setting(''splitledger.tenant_id'',true),'''')::uuid)',tab);
  END LOOP;
END $$;
CREATE FUNCTION sl_reject_event_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'SplitLedger payment events are append-only';
END $$;
CREATE TRIGGER sl_payment_events_append_only BEFORE UPDATE OR DELETE ON sl_payment_events
FOR EACH ROW EXECUTE FUNCTION sl_reject_event_mutation();
REVOKE ALL ON sl_tenants,sl_memberships,sl_invoices,sl_payment_events FROM PUBLIC;
COMMIT;
