# V2 payment ledger foundation

Status: staged, not enabled in the HTTP runtime. The published browser-local workflow remains unchanged.

## Components
- `db/migrations/001_payment_ledger.sql`: PostgreSQL tenants, memberships, invoice projections, append-only payment events, RLS policies.
- `lib/payment-state.js`: explicit Preprod transitions, configurable confirmation threshold, rollback invalidation.
- `lib/payment-repository.js`: tenant-scoped transactional event recording with membership check, row lock, version increment, event idempotency and matching settlement evidence.

## Security boundaries
The runtime must derive actor identity from authenticated sessions or a verified service credential. Never trust a tenant, actor, payment state, confirmation count or evidence object supplied by a client. Only independently checked chain observations may enter the repository. An invoice must be bound to a verified agency identity and canonical output reference before it can be monitored. The schema and state machine are not a replacement for the Aiken validator or existing receipt verifier.

Use separate migration and runtime database roles. The runtime must be a non-owner, non-superuser, NOBYPASSRLS role with SELECT on memberships and only necessary privileges on invoices and events. Do not grant UPDATE, DELETE, TRUNCATE or schema ownership on payment events. Use TLS and the Studio-managed database connection; tenant context must be transaction-local. Never run migrations concurrently from every web replica.

## Gates before production activation
1. Add a pinned PostgreSQL client and lockfile; wire Studio database configuration and explicit migration command.
2. Implement authentication, tenant provisioning and membership management; enforce wallet ownership before attaching invoice outputs; canonicalize output references.
3. Exercise real PostgreSQL integration tests for RLS, transaction rollback, concurrent event delivery, idempotency conflicts and privilege boundaries.
4. Connect trusted chain observations to the repository; cover issuance rollback, cancellation rollback, canonical chain re-observation and provider outage/recovery.
5. Integrate workspace and API without losing existing checkout behavior; verify the OCI pipeline and run a funded Preprod settlement.
6. Only after these gates, change the landing status to advertise shared persistence or automatic monitoring.

Run `node --test lib/payment-state.test.js` for pure domain tests. These are not database integration tests.

## Verification experience
The public `/verify` page reads `/api/receipt`, requires no wallet or customer metadata, and exposes provider-reported confirmations, validator identity, block hash and redeemer data hash. The versioned `splitledger.settlement.v1` digest is SHA-256 over the UTF-8 JSON array defined in `settlementDigest`. Confirmation counts are deliberately excluded so that confirmation growth does not change the fingerprint. This is not a signature, proof of canonicality, or a substitute for querying a trusted chain provider. The landing sequence explicitly simulates valid and short-payout scenarios. The public inspector is not yet connected to the persistent tenant ledger. Funded Preprod validation remains required.

## Settlement monitor
The internal `monitorTenant` batch checks at most 20 previously bound invoice outputs for one provisioned tenant/actor, ordered by least recently observed first. It obtains chain observations through the existing Preprod inspector, compares expected terms and stable evidence fingerprints, and writes only allowed transitions under the invoice row lock and expected version. Confirmation policy defaults to 8 for this development phase; it is not a claim of irreversible finality. Observations are persisted separately from the financial projection in migration 003. Provider errors and 404s do not revoke a prior financial state; a changed settlement, block fingerprint or unexpected unspent output is flagged for review. Consumers must treat the last verified state as historical when the latest observation is unavailable, stale or under review. Automatic canonical rollback/cancellation attribution requires further independent chain checks. The runtime scheduler, tenant onboarding and ownership proof, production DB driver lockfile, HTTP routes and worker supervision are not enabled yet. The landing monitor is explicitly a simulation of the planned operational flow.
