# PostgreSQL runtime integration (V3.0)

The existing browser-local workspace remains functional. PostgreSQL runtime is explicitly opt-in. It Browser organization access is optional in V3.1; payment workspace persistence and continuous monitoring remain disabled.

1. Provision a dedicated database. Use a separate migration owner and a LOGIN runtime role with NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION; never use the Studio administrative credential for the web runtime.
2. Run `npm run db:migrate` once with SPLITLEDGER_MIGRATION_DATABASE_URL pointing at the migration owner. Do not put this variable in the web service. Migrations use a transaction advisory lock and record SHA-256 digests. Existing manually applied schemas without migration history require explicit reconciliation, not automatic adoption.
3. As the database administrator, grant only the following to the dedicated runtime role (replace splitledger_runtime with the actual role). Ensure it has no inherited administrative privileges or public CREATE rights.

```sql
GRANT USAGE ON SCHEMA public TO splitledger_runtime;
GRANT SELECT ON sl_schema_migrations,sl_tenants,sl_memberships,sl_api_credentials TO splitledger_runtime;
GRANT SELECT,INSERT,UPDATE ON sl_invoices,sl_monitor_observations,sl_browser_sessions,sl_wallet_challenges,sl_verified_wallets TO splitledger_runtime;
GRANT SELECT,INSERT ON sl_payment_events TO splitledger_runtime;
```

4. Set SPLITLEDGER_DATABASE_URL in the protected Studio runtime environment, with sslmode=verify-full (default). On an explicitly isolated private network only, sslmode=disable additionally requires SPLITLEDGER_ALLOW_PRIVATE_DB=1. The runtime rejects unexpected URL query parameters. No migration credential belongs in the web container.
5. /health/ready returns 503 if an explicitly configured ledger fails validation. /api/platform reports the coarse database state; it does not expose the DSN, role or SQL errors. The browser workspace remains local until V3.1+.

This is a readiness check, not a complete independent security audit. It verifies role attributes, direct/inherited ownership and table privileges, forced RLS flags and migration checksums; deployment still requires correct PostgreSQL network isolation and restricted role membership. Do not enable on a shared or administrative database. Back up before applying migrations. Test on an isolated disposable database first.

## V3.1 controlled organization access
Run migration 004 and apply the updated grants before deploying with an enabled DB. Set SPLITLEDGER_PUBLIC_ORIGIN to the exact HTTPS origin. Use `npm run db:provision-organization` in a private one-shot terminal with migration DSN, SPLITLEDGER_ORGANIZATION_NAME and SPLITLEDGER_OWNER_SUBJECT. The output contains an initial seven-day access key; deliver securely, never log or commit it. Each organization is new; no public self-registration, password recovery, member management UI or wallet ownership binding yet. The owner key can also authenticate internal ledger credential operations; it is not a wallet secret. The /account page exchanges the key for an independent eight-hour-or-shorter server-side session, with a Secure HttpOnly SameSite=Strict host-only cookie. Sessions recheck source credential expiry/revocation and current membership. Logout revokes the session; administrators can revoke the original credential to disable all related sessions. Provisioning and cleanup require administrative procedures. The login limit is per instance; an edge rate limit is required before public multi-replica exposure. Browser drafts remain local, and sign-in never implies migration of those records.

## V3.2 wallet ownership
Apply migration 005 and updated grants before enabling runtime. Owners alone can create five-minute challenges and revoke bindings; other current members can list them. Each challenge binds the origin, organization, session, address and random nonce; it is consumed atomically under a row lock. Verification checks CIP-30 un-hashed COSE_Sign1, Ed25519, protected address and payment key hash. Initially supports key-controlled testnet base (types 0/2) and enterprise (type 6) addresses only. Wallet ownership is not network funding proof: Preview and Preprod share testnet address encoding. The same address can be legitimately controlled by more than one organization. The record stores a proof fingerprint, not the full signature; it is a server verification record, not a standalone third-party proof. Revocation retains history. No payment issuance gate is enabled until V3.3, and no real wallet test or production migration is implied. Expired challenge/session cleanup and deployment edge limits must be configured before broad public access.

## V3.3 persistent organization payment API
Authenticated session routes under /api/organization support creating a draft, listing the latest 100 invoices, attaching an independently observed Preprod invoice output, and manually reconciling one invoice. Draft IDs are caller-generated UUIDs for retry safety, scoped to the tenant; amounts are exact lovelace strings. Owner or Operator is required for mutations; Viewer can read. The agency address must have an active verified binding when creating or attaching. Attaching does not submit a wallet transaction: it checks an already issued output, then records two issuance events atomically. Reconciliation records the chain observation and financial event together, checks row versions, and uses an eight-confirmation policy (not absolute finality). A missing or unavailable provider never marks a payment verified or cancelled. Browser-local checkout remains separate; there is no automatic migration of local records. Worker activation and funded Preprod validation remain pending.

The authenticated /account interface includes persistent draft creation, output attachment, and manual reconciliation. It uses verified addresses from the wallet endpoint. No new public landing section was added.
