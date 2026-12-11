# V5.0 — Live release validation

## Automated gates
- Syntax validation for every tracked JavaScript module in the web application, backend and scripts; the test inventory must match explicit unit, PostgreSQL and compiled-wallet CI gates.
- Disposable PostgreSQL: migrations, runtime grants, tenant isolation, signed wallet challenges, versioned financial events, webhook outbox and retry.
- HTTP requests against the real identity and developer handlers with the same disposable database: login, secure cookie attributes, origin rejection, replay, cross-tenant denial, audit and logout. The HTTP fixture uses loopback and explicit cookie transport; it is not an HTTPS browser security test.
- OCI AMD64 and ARM64: compiled validator, local transaction construction and evaluation with fixture inputs, non-root read-only runtime, smoke tests; publication requires the financial suite.
- Existing Yaci devnet task may skip when its executable is missing. Do not describe a skip as a successful live devnet test.

## Public preflight before funding wallets

From the checked-out repository or installed image, set the exact published HTTPS origin, then run:

```sh
SPLITLEDGER_VALIDATE_ORIGIN=https://your-approved-studio-origin npm run validate:live -- --preflight
```

The GET-only preflight checks liveness/readiness, compiled validator identity, the content-derived asset release, six HTML routes, including batch reconciliation, immutable theme, batch, artwork and other dependent assets, configured enterprise services, and (when supplied privately) a valid organization access key. It reports failed versus blocked separately. It does not verify provider connectivity merely from a configured key, prove a particular OCI digest from an asset hash, or perform a funded transaction. A blocked result is expected before the enterprise configuration is complete. No credential is sent to any other origin, and redirects are rejected.

## Real environment checklist
1. Deploy the validated OCI digest via Studio, with a dedicated PostgreSQL database, all required migrations, restricted runtime grants and exact HTTPS origin. See postgres-runtime-v3.md. Do not put migration credentials into the web runtime.
2. Set a real Preprod provider key and provision a test organization. Enable the developer API and enroll its dedicated operator in monitor configuration. If testing webhook, configure a receiver under your control and verify HMAC, timestamp and durable deduplication.
3. In /account sign in and prove control of the agency address; register a persistent draft. In the organization ledger prepare and authorize issuance with a funded Preprod wallet containing a UTxO at the verified agency address. Review/sign issuance yourself. The ledger reserves the exact output before submission; use reconciliation to observe it. In /pay use a funded payer wallet and suitable collateral. Review/sign yourself. Never share seed phrases or private keys.
4. Confirm the monitored record progresses to verified with at least eight confirmations. Inspect the public /verify receipt and the stored audit events. If testing webhook, independently verify the receiver log and deduplication; HTTP 2xx in the outbox alone is not independent receiver evidence.
5. From a private terminal, set the following environment variables (secret through a protected environment, never command history or a committed file), then run npm run validate:live. The command performs GET requests only; it does not create a session, issue, sign, submit or reconcile a transaction.

```text
SPLITLEDGER_VALIDATE_ORIGIN=https://your-approved-studio-origin
SPLITLEDGER_VALIDATE_ACCESS_KEY=<provisioned organization access key>
SPLITLEDGER_VALIDATE_INVOICE_ID=<persistent invoice UUID>
SPLITLEDGER_VALIDATE_REQUIRE_WEBHOOK=1
```

The command fails on missing configuration, invalid readiness, tenant mismatch, incomplete audit, missing ordered enterprise prepared-issuance lifecycle, stale current ledger observation (older than five minutes), changed chain evidence, deployed validator identity mismatch, either registered payout differing from the receipt, fewer than eight confirmations, missing monitor status or (when requested) no delivered outbox entry. A passed automated report still includes acceptance: manual_required: wallet approval, automatic-versus-manual monitor provenance, and independent receiver evidence cannot be inferred from the API alone. It emits a JSON report with transaction references and digest only on success, never credentials. Treat it as test evidence, not a signature, independent receiver receipt, or guarantee of future chain finality. Monitor status is local to the serving replica; use a single enabled replica for this release check. Set REQUIRE_WEBHOOK=0 only for an explicitly scoped non-webhook check.

## Preprod accounting pilot

1. In an isolated Preprod organization, enter the customer and order references when creating the invoice. Issue it with the verified agency wallet and pay with a separate Cardano wallet.
2. Use a controlled test receiver. After verifying the webhook signature, persist the accounting entry and its stable event ID. Simulate a lost acknowledgement by returning a failure for that event even after it has been persisted, until the outbox reports an exhausted delivery. Enable successful responses, then requeue from the invoice audit as an owner. The receiver must reuse the original ledger entry and accounting reference.
3. Confirm the posting through `POST /api/v1/postings` using that reference. Verify in the receiver journal that the delivery replay used the same event ID and produced exactly one accounting entry.
4. Along with the live-check configuration above, set `SPLITLEDGER_VALIDATE_POSTING_REFERENCE` to the receiver's accounting reference. Run `npm run validate:live -- --pilot`. This GET-only check compares both registered payouts against the current Preprod receipt and requires the current confirmation's delivered outbox entry, recorded recovery and matching accounting posting. The report excludes the commercial and accounting references. Keep an independent, redacted receiver record and wallet approval evidence with the report.

## Current evidence
The live verification is not executed by normal CI. Deployment credentials, actual funded wallets, and receiver access are external prerequisites. No funded Preprod transaction or production database activation is inferred from passing tests.

## V6.5 quality gate boundary
The OCI status identifies an image tested in CI, not a deployed instance. Before submission record the exact commit and OCI digest, deploy that digest in Studio, run preflight, then execute the funded Preprod checklist and preserve the transaction references and independent receiver evidence. Keep failed, blocked and manual-required checks visible; do not treat a simulation or skipped devnet as acceptance. No migration or new feature is needed for this gate.

### Landing interaction refinement
The settlement and wallet illustrations use original SVG routes with finite luminous pulses. Evidence ports connect only completed checks; a failed condition stops the visual sequence. The illustrations follow the existing replay and stage controls, use the same responsive design tokens and respect reduced motion. No simulated request represents a real wallet authorization or blockchain event.

### V7.0 integrated consistency review
Canonical integer lovelace parsing and the combined per-invoice supply bound are shared by the CSV preview and persistent ledger. The organization-specific 1 ADA minimum remains enforced. The read-only release check rejects non-integer or coerced confirmation depths, unordered or duplicate event sequences, a latest event other than confirmation, and invalid webhook validation flags. The existing tenant authorization, payout comparisons and manual acceptance boundary remain unchanged. No database migration or new static asset.

### V7.1 final polish
Public receipt presentation distinguishes agency, collaborator and evidence fingerprint using existing theme tokens. Reset clears prior rendered receipt content and download access before each new read; incomplete responses cannot unlock export. Batch selection can refresh even when no saved batches are listed, and import refresh disables selection while loading the registered snapshot. Browser checks cover receipt presentation, failed re-verification, download invalidation and empty-batch refresh availability. This closes the planned refinement cycle; live funded acceptance and production deployment remain separate gates.
