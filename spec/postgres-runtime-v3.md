# PostgreSQL runtime integration (V3.0)

The existing browser-local workspace remains functional. PostgreSQL runtime is explicitly opt-in. It does not yet enable browser login, ledger HTTP endpoints or continuous monitoring.

1. Provision a dedicated database. Use a separate migration owner and a LOGIN runtime role with NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION; never use the Studio administrative credential for the web runtime.
2. Run `npm run db:migrate` once with SPLITLEDGER_MIGRATION_DATABASE_URL pointing at the migration owner. Do not put this variable in the web service. Migrations use a transaction advisory lock and record SHA-256 digests. Existing manually applied schemas without migration history require explicit reconciliation, not automatic adoption.
3. As the database administrator, grant only the following to the dedicated runtime role (replace splitledger_runtime with the actual role). Ensure it has no inherited administrative privileges or public CREATE rights.

```sql
GRANT USAGE ON SCHEMA public TO splitledger_runtime;
GRANT SELECT ON sl_schema_migrations,sl_memberships,sl_api_credentials TO splitledger_runtime;
GRANT SELECT,INSERT,UPDATE ON sl_invoices,sl_monitor_observations TO splitledger_runtime;
GRANT SELECT,INSERT ON sl_payment_events TO splitledger_runtime;
```

4. Set SPLITLEDGER_DATABASE_URL in the protected Studio runtime environment, with sslmode=verify-full (default). On an explicitly isolated private network only, sslmode=disable additionally requires SPLITLEDGER_ALLOW_PRIVATE_DB=1. The runtime rejects unexpected URL query parameters. No migration credential belongs in the web container.
5. /health/ready returns 503 if an explicitly configured ledger fails validation. /api/platform reports the coarse database state; it does not expose the DSN, role or SQL errors. The browser workspace remains local until V3.1+.

This is a readiness check, not a complete independent security audit. It verifies role attributes, direct/inherited ownership and table privileges, forced RLS flags and migration checksums; deployment still requires correct PostgreSQL network isolation and restricted role membership. Do not enable on a shared or administrative database. Back up before applying migrations. Test on an isolated disposable database first.
