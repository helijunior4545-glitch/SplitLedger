# V3.7 — Live release validation

## Automated gates
- Disposable PostgreSQL: migrations, runtime grants, tenant isolation, signed wallet challenges, versioned financial events, webhook outbox and retry.
- HTTP requests against the real identity and developer handlers with the same disposable database: login, secure cookie attributes, origin rejection, replay, cross-tenant denial, audit and logout. The HTTP fixture uses loopback and explicit cookie transport; it is not an HTTPS browser security test.
- OCI AMD64 and ARM64: compiled validator, local transaction construction and evaluation with fixture inputs, non-root read-only runtime, smoke tests; publication requires the financial suite.
- Existing Yaci devnet task may skip when its executable is missing. Do not describe a skip as a successful live devnet test.

## Real environment checklist
1. Deploy the validated OCI digest via Studio, with a dedicated PostgreSQL database, eight migrations, restricted runtime grants and exact HTTPS origin. See postgres-runtime-v3.md. Do not put migration credentials into the web runtime.
2. Set a real Preprod provider key and provision a test organization. Enable read-only developer API and enroll its dedicated operator in monitor configuration. If testing webhook, configure a receiver under your control and verify HMAC, timestamp and durable deduplication.
3. In /account sign in and prove control of the agency address; register a persistent draft. In the organization ledger prepare and authorize issuance with a funded Preprod wallet containing a UTxO at the verified agency address. Review/sign issuance yourself. The ledger reserves the exact output before submission; use reconciliation to observe it. In /pay use a funded payer wallet and suitable collateral. Review/sign yourself. Never share seed phrases or private keys.
4. Confirm the monitored record progresses to verified with at least eight confirmations. Inspect the public /verify receipt and the stored audit events. If testing webhook, independently verify the receiver log and deduplication; HTTP 2xx in the outbox alone is not independent receiver evidence.
5. From a private terminal, set the following environment variables (secret through a protected environment, never command history or a committed file), then run npm run validate:live. The command performs GET requests only; it does not create a session, issue, sign, submit or reconcile a transaction.

```text
SPLITLEDGER_VALIDATE_ORIGIN=https://your-approved-studio-origin
SPLITLEDGER_VALIDATE_ACCESS_KEY=<provisioned organization access key>
SPLITLEDGER_VALIDATE_INVOICE_ID=<persistent invoice UUID>
SPLITLEDGER_VALIDATE_REQUIRE_WEBHOOK=1
```

The command fails on missing configuration, invalid readiness, tenant mismatch, incomplete audit, stale or changed chain evidence, fewer than eight confirmations, missing monitor status or (when requested) no delivered outbox entry. It emits a JSON report with transaction references and digest only on success, never credentials. Treat it as test evidence, not a signature, independent receiver receipt, or guarantee of future chain finality. Monitor status is local to the serving replica; use a single enabled replica for this release check. Set REQUIRE_WEBHOOK=0 only for an explicitly scoped non-webhook check.

## Current evidence
The live verification is not executed by normal CI. Deployment credentials, actual funded wallets, and receiver access are external prerequisites. No funded Preprod transaction or production database activation is inferred from passing tests.
