# SplitLedger — Financial Execution Guard (Stellar)
 
## Phase 1: scope and status
A new, standalone workspace for previewing financial authorization rules and reconciling sample payment observations. Built during Stellar Hacks: Full Orbit. The existing root project is the earlier Cardano SplitLedger, submitted on December 12 (baseline commit 9344f31dcc0218fa5d1504e4cda1139df0a2331b). Its architectural lessons inform this workspace: exact integer arithmetic, strict validation and structured evidence fingerprints. The Cardano runtime, contracts, evidence, and tests are not presented as Stellar work.

By default, the web application evaluates **simulated payments only** and displays an archived, independently executed Stellar Testnet settlement. The separate [Soroban contract candidate](contracts/guard/README.md) has been compiled, deployed and exercised in CI on Testnet; it has not been independently audited. The default demo has no live Stellar connection or submission. See phase 11 for optional, separately configured Testnet execution. There is no custody or enterprise authentication. Optional PostgreSQL persistence is documented in phase 12. DEMO_USDC is an illustrative asset label, not a real token. A user-entered observation is not independent settlement verification. A SHA-256 fingerprint detects content changes when compared against a trusted copy; it is not a signature or proof of settlement.

## How to run
Node.js 22.18+; the lockfile pins the Stellar SDK for the optional execution lane. No paid credentials.
From the repository root:

```sh
npm ci --prefix stellar --ignore-scripts
node --test stellar/*.test.mjs
node stellar/server.mjs
```

Open http://localhost:8000. Change PORT to override. The demo is in English and responsive.

Container (optional): `docker build -f stellar/Dockerfile -t splitledger-stellar .`, then `docker run --rm -p 8000:8000 splitledger-stellar`.

## Demo
- Evaluate a 4,200-unit payment to Vendor Alpha; the preview is eligible.
- Try a policy violation; the recipient and transfer amount checks fail.
- Use 5,000 as amount for an additional authorization requirement; the preview itself does not approve the request; use the Payment workspace below.
- Reconcile a manual observation against the last evaluated intent; change its amount to demonstrate mismatch.
- Export the generated report JSON with a deterministic digest.

## Invariants
The policy checks exact amount units (7 decimal places), approved beneficiary and asset labels, positive spend cap, minimum remaining reserve, and the review threshold. All hard constraints take precedence over review. Input is treated as untrusted. Demo operations cannot transfer funds or grant on-chain authorization. Reconciliation recalculates policy eligibility, then compares normalized reference, asset, beneficiary and amount. Standalone policy previews are not persisted; browser session totals are not operational metrics. No personal or real financial data should be entered.

## Next phases
1. Soroban contract candidate and specification drafted: see [Financial Guard](contracts/guard/README.md). Native tests passed on GitHub Actions (15/15).
2. Compile and test the candidate with the official SDK 30 and disposable SAC; Use the committed Cargo.lock for the WASM build. Deploy only to Testnet after passing the gate.
3. Implement authenticated organizations, versioned policy approval and a persistent, tenant-isolated audit ledger.
4. Read real confirmed transaction events and reconcile against approved intent; publish actual Testnet contract IDs and transaction hashes.
5. Add adversarial contract, API and browser tests, threat model and independent security review before any production use.

## Existing Cardano product
The root app continues to run as documented in the original README. This component is independent and does not change the Plutus blueprint, wallet, legacy deployment or database.

## Isolated contract test executor (phase 3)

An administrator-run [Soroban host lab](lab/README.md) is available for testing the candidate without GitHub Actions. It prepares dependencies separately and runs the 15 expected native tests with network disabled and bounded resources. The host pilot and Studio gateway integration remain pending; the executor's own mocked tests are not contract execution evidence.

## Portable evidence bundle (phase 4)

Export a JSON bundle containing the evaluated policy and optional reconciliation. Import it in the Evidence panel to recompute every field using the supported policy and detect inconsistent hashes, rules, decisions or observations. A consistent bundle is not proof of authenticity, completeness, authorization, or an on-chain transaction: anyone can generate a new internally consistent simulation. No external AI, service, database or wallet is required.

Run `node --test stellar/*.test.mjs` for the complete web and evidence suite. The dedicated **Stellar guard validation** GitHub Actions workflow also attempts all 15 native Soroban tests and preserves the resolved Cargo.lock and test log. A successful native run is not equivalent to a WASM build or Testnet transaction.

## WASM and Testnet deployment candidate (phase 5)

The dedicated CI workflow pins the verified lock and toolchain, compiles the WASM using Stellar CLI, and records its digest. An explicit Testnet smoke request deploys a disposable guard and verifies persisted policy and nonce. See [the contract runbook](contracts/guard/README.md) for details and inspect workflow artifacts for evidence. The dashboard remains a simulation; no real funds or wallet are connected.

## Testnet settlement smoke (phase 6)

The confirmed deployment from phase 5 is documented in the contract runbook. The optional settlement workflow now checks a disposable 1 XLM Testnet payment end to end, reads the receipt back, verifies the beneficiary balance delta, and simulates replay and duplicate-reference rejection. The suite passed in [GitHub Actions run 49965613499](https://github.com/helijunior4545-glitch/SplitLedger/actions/runs/49965613499). The web preview still does not submit transactions.


## Historical Testnet settlement dashboard (phase 7)

The dashboard exposes a read-only archive at `GET /api/testnet/evidence`, clearly separated from simulated session counters. The original deployment and settlement JSON files are preserved in [testnet/](testnet/), together with the source commit, successful CI run, artifact ID, ZIP SHA-256 and per-file SHA-256 values. The server checks byte digests and cross-record policy, receipt, amount, nonce and transaction consistency before serving the record. These are integrity checks, not signatures or a live RPC re-query.

- Contract: [CD5CJFYJX2OC5OWUZPXDGXZD3GUFUXAT4QMIEETKHGG42RPX5BKHR6QS](https://stellar.expert/explorer/testnet/contract/CD5CJFYJX2OC5OWUZPXDGXZD3GUFUXAT4QMIEETKHGG42RPX5BKHR6QS)
- Transaction: [46011ae02aae4891c10264351341232c5347c9b407a7c700f3b91f1d6efdad4c](https://stellar.expert/explorer/testnet/tx/46011ae02aae4891c10264351341232c5347c9b407a7c700f3b91f1d6efdad4c)
- Amount: 1 native Testnet XLM; nonce 0 → 1; ledger 6290717.
- Review threshold: 50 XLM. This payment did not require reviewer authorization. Dual authorization is tested natively, and a separate dual-signed Testnet settlement is documented in phase 8.

The historical proof works offline with the included archive. Explorer availability and live state are not guaranteed, especially after Testnet resets. No real funds, secrets, AI APIs or additional hosting resources are required.

## Dual authorization pilot (phase 8)

The opt-in Testnet CI workflow exercises a payment at the review threshold using two independent disposable identities, without altering the smart contract. See the [contract runbook](contracts/guard/README.md). The pilot succeeded in [run 50003099179](https://github.com/helijunior4545-glitch/SplitLedger/actions/runs/50003099179). A 50 XLM reviewed payment was confirmed (ledger 6293968, nonce 1 → 2). The treasury signed the transaction and the distinct reviewer signed the Soroban authorization; both disposable keys were controlled by the CI runner, not separate humans. The original evidence is archived in [testnet/dual/](testnet/dual/) and displayed in the dashboard via `GET /api/testnet/dual-evidence`. At this phase no live wallet or approval workflow had been added; see phases 9–10. The [transaction](https://stellar.expert/explorer/testnet/tx/a4913c1ee29cf30ad9a8c405dde080e942e89ddca13f5f0c86dc97508bb6fa1a) and CI record are independently inspectable.


## Payment workspace — role-separated demonstration (phase 9)

The dashboard now has a working two-role payment queue. Start with `node stellar/server.mjs` and open `http://localhost:8000`. Create a workspace, save its two randomly generated access codes and share only the reviewer code with another browser. Submit a 5,000 DEMO_USDC request in the requester workspace, then join the same workspace in the other browser with the reviewer code and approve or reject it. Use Refresh to see the current server state. A lower eligible amount becomes ready for demo signing immediately; a policy-blocked request cannot be approved. No transaction is created or submitted.

The backend enforces capability scope, not browser-selected roles. Request fields are immutable after submission, and reference uniqueness is case-insensitive within a workspace. Approval or rejection requires the reviewer capability and the currently observed version. Pending and ready requests reserve the same simulated treasury balance (18,000 demo units), so cumulative requests cannot erode the 2,500 reserve; rejecting a pending request releases its reservation. Every transition records role, policy digest, version, timestamp and a linked event fingerprint. The exported snapshot contains no generated access codes. The event hashes are consistency fingerprints, not digital signatures or independent attestations. Phase 10 adds separate wallet proofs.

API (JSON only):
- `POST /api/workflow/workspaces` with `{}` creates requester/reviewer bearer codes and a scoped workspace.
- `GET /api/workflow` returns the workspace visible to the supplied `Authorization: Bearer <code>`.
- `POST /api/workflow/requests` with reference, recipient, asset, amount (all strings) requires the requester code; balance and policy are server-owned.
- `POST /api/workflow/requests/:id/review` with decision (`approve` or `reject`), expectedVersion (integer), and optional note (up to 160 characters) requires the reviewer code.
- There is intentionally no execute, custody or real settlement endpoint. Off-chain signing was added in phase 10.

Limits and deployment: this is a process-local, bounded demonstration (64 workspaces, 50 requests per workspace, two-hour expiry, all state lost on restart), not an enterprise IAM or durable ledger. Codes are bearer secrets shown once at creation and not persisted in browser storage; do not use production credentials or sensitive payment data. The creator initially sees both codes, so two roles do not prove two independent humans. Use HTTPS if exposing outside localhost. This demo is best run in a single replica; no database or paid services are needed. For a production workflow, implement authenticated organizations, member enrollment/revocation, durable transactional storage, deployment-specific rate limits, and separate wallet signatures tied to the exact approved intent and fresh on-chain policy. No live Testnet state is used in this queue. Historical on-chain proofs remain independently accessible below it.


## Wallet-signed payment intents (phase 10)

The demo workspace supports Varial/Freighter-compatible wallets using SEP-53 Ed25519 signed messages. Each role binds a different Stellar G-address by signing a short-lived, random, workspace- and role-specific challenge. Select Stellar Testnet in the extension. The requester submits a request, the reviewer approves a threshold-sized payment, and the required roles sign the exact approved intent using their bound wallets. After the first signature, refresh the other role's queue before signing. A below-threshold request requires only the requester signature.

The server validates the StrKey checksum and canonical base64 signature, scoped challenge, expiry, role, request version, wallet address and approval history. Each signature covers the request ID, amount, asset, recipient, reference, policy fingerprint and prior event digest. Proofs are exported alongside hash-linked events. A fully signed request becomes `signed_offchain` and retains its simulated reserve; this is NOT a settlement. Replays and stale challenges fail. Each scope has at most one outstanding challenge (5-minute expiry).

Additional JSON endpoints (same bearer authentication):
- `POST /api/workflow/wallet/challenge` with address; `POST /api/workflow/wallet/verify` with challengeId and signature.
- `POST /api/workflow/requests/:id/sign-challenge` with expectedVersion; `POST /api/workflow/requests/:id/sign` with expectedVersion, challengeId and signature.

The SDK is pinned and self-hosted: `@stellar/varial-sdk@7.0.0`, unmodified UMD bundle SHA-256 `13b83ece9af439c4cd8eef69e6a0ce41ca3ec386ef588312aa433a897a2dc73c`. See [license](web/vendor/VARIAL-LICENSE.txt) and [notice](web/vendor/VARIAL-NOTICE.md). No paid API, CDN, wallet seed, or funds are required. The server checks proofs independently of the extension; the selected network is a browser UX check, not an on-chain fact attested by a SEP-53 signature. These proofs establish possession of signing keys, not legal identity, account authority, signer weights, or Soroban authorization. No RPC query, transaction construction, broadcasting or new on-chain receipt occurs in the phase 10 demo. The process-local workspace limits from phase 9 still apply; use disposable Testnet keys and non-sensitive demo data. Real extension interaction requires manual browser verification; automated tests use generated keys, official SEP-53 vectors and a mocked extension API.


## Testnet execution — phase 11

The optional XLM Testnet workspace is intentionally separate from DEMO_USDC. A demo request is never converted into a real transaction. To enable it, configure the dedicated PostgreSQL URL in phase 12 and set `SPLITLEDGER_TESTNET_GUARD` to the JSON contents of a deployment artifact for a guard you control, with `contract_id`, `wasm_sha256`, and the exact `policy` (treasury, reviewer, native Testnet SAC, recipients and integer smallest-unit amounts). This contains public metadata only; no secrets. Generate your own disposable Testnet wallets, fund them via Friendbot and deploy the verified WASM with the policy. The archived guards' keys were destroyed; do not use them as interactive wallets. Never use mainnet keys.

The server pins the public Testnet RPC and network passphrase, checks the actual WASM digest and on-chain immutable policy before preparing/broadcasting, reads the fresh nonce, and simulates. The workspace displays a **local planning budget**, not the account balance; actual reserve is enforced by the on-chain guard. XLM intents sign the exact guard identity, asset, amount and recipient. Threshold payments require the independent reviewer to sign the real Soroban authorization preimage; the treasury wallet must separately sign the exact prepared transaction envelope. The server verifies both signatures, caps fees at 5 Testnet XLM, simulates in enforce mode and submits only on an explicit user action. No seed phrases, server signing keys, paid RPC or Mainnet option.

Flow: create XLM Testnet workspace, bind configured treasury/reviewer wallets, submit and approve a request, obtain off-chain signatures, prepare, authorize the reviewer if required, sign and submit from treasury, then check blockchain confirmation. The requester and reviewer must Refresh between steps. Confirmation requires successful transaction via RPC, exact signed envelope, exact result and persisted contract receipt. An uncertain submission records the transaction hash before attempting to send, and never automatically replaces it. Poll the recorded hash. If the session/transaction expires, manually investigate the original reference and hash before creating a new request. The in-memory workspace is not a durable payment ledger; export before leaving. Guard nonces and duplicate reference protection apply per instance, not globally. No automatic retries, restore, account multisig, delegation, or mainnet support.

The dedicated CI opt-in `testnet_workflow` (or `[testnet-workflow]` push marker) uses fresh disposable accounts, the same Node workflow engine and actual Testnet RPC, with SDK-generated signatures standing in for the browser extension. It writes a public receipt artifact only after reconciliation. The interactive browser extension still requires independent manual validation. Unit tests use actual XDR and Ed25519 against mocked RPC. The contract is unaudited; this is not production finance software.


### Phase 11 confirmed result

The reviewed 50 XLM **Testnet** workflow passed in [run 50031683007](https://github.com/helijunior4545-glitch/SplitLedger/actions/runs/50031683007). Contract `CDP7T3CYORLHA3OMLVNQC7VOTKZVZR2PAWYHI36IURKPYP6CNPZQKEMS`; [transaction](https://stellar.expert/explorer/testnet/tx/6a27b12bc85e9ea82f5b56d9c736f74c6dbe851e37095cc38c4e78e5a9582ef2), ledger 6295964. Public CI artifact: `stellar-testnet-deployment` (artifact 17104223052, archive SHA-256 `d6e9ae7bda6d3665aa9e688b50c2ff631dd989cbf23fce2c99173d38564997e8`). This was the SDK-driven workflow with disposable identities, not a browser-extension test.

## PostgreSQL workflow persistence — phase 12

Optional for simulation; **required** for interactive Testnet execution. Set only the dedicated variable `SPLITLEDGER_WORKFLOW_DATABASE_URL` in the Studio deployment or process environment. Example format (placeholder, not real credentials):

```sh
export SPLITLEDGER_WORKFLOW_DATABASE_URL='postgresql://USER:PASSWORD@HOST:5432/DATABASE'
npm ci --prefix stellar --ignore-scripts
node stellar/server.mjs
```

Use a separate PostgreSQL database and restricted owner/role; do not use the Cardano database or the Studio control-plane database. The role needs permission to create and use the dedicated `splitledger_stellar` schema at startup, or provision the schema with that role as owner. Use TLS with certificate verification when connecting across an untrusted network, configure via the database connection URL and deployment trust store, and keep credentials outside source control. The idempotent [migration](db/001-workspace.sql) touches only that schema. Failed database startup does not silently fall back to memory; readiness tests the configured storage. Disconnecting a working database rejects subsequent writes rather than accepting unsaved state. Without the URL, the default simulation remains entirely in memory (two-hour expiry); a configured Testnet guard refuses to start unless PostgreSQL is supplied.

Persistent workspaces are isolated by their random identifiers and hashed requester/reviewer bearer codes. The two role codes remain valid for 30 days, survive restarts, and are never stored in plaintext. Wallet bindings, challenges, immutable intents, approvals, signatures, event chains, local budget reservations, execution state, attempted transaction hash and verified receipts survive restart. No private wallet keys or fully signed treasury envelopes are stored. The aggregate is stored as versioned JSON text (not JSONB) to preserve existing digest byte ordering. Capability lookup is parameterized and workspace mutations use a single checked-out connection and row-level transaction locks, including across replicas. Creation is serialized to enforce capacity. Max 64 active workspaces, 256 retained workspaces, 50 requests/workspace, 4 MiB serialized state/workspace. Expired records are retained, not automatically deleted; access codes expire, so export before expiry and arrange operator recovery if needed. There is no automatic migration of prior memory-only workspaces.

Two committed transactions separate the durable `submission_unknown` checkpoint (known hash + signed envelope digest) from the explicit initial broadcast. A crash before/during/after RPC leaves the known hash for reconciliation and does not automatically resend. A changed/missing configured guard disables execution on old workspaces; their history remains accessible. Do not create a replacement payment until the original transaction is investigated. The underlying contract's nonce and reference checks also apply; business reference uniqueness is scoped to each workspace.

This is a compact per-workspace aggregate persistence model, not separate relational tables for every entity, immutable external auditing, account-based IAM, formal tenant RLS, or production custodial accounting. The two capabilities identify roles, not verified people. Database administrators remain trusted. Use HTTPS, backups and operational monitoring; organization enrollment, membership revocation, retention/export administration, and external security review remain future work. No Mainnet support.

For integration tests, supply a **disposable** database using `SPLITLEDGER_TEST_POSTGRES_URL` and run `node --test stellar/*.test.mjs`. The tests create records but never drop schemas or user data. The CI uses a PostgreSQL 15 service, covering concurrent role updates, tenant isolation, hash-only credentials, restart, expiry, readiness and checkpoint-before-broadcast. The opt-in Testnet workflow now also reopens the database connection after submission and verifies the original transaction hash before reconciliation.

## Phase 13 — typed HTTP architecture

The Stellar HTTP entrypoint is now a small Node bootstrap around Hono. `src/routes/` registers API operations and generates OpenAPI 3.1 at `/openapi.json`; `src/middleware/` owns errors, headers, input size limits, rate limiting and telemetry; `src/domain/` contains strict TypeScript policy and wallet logic; `src/services/` adapts the existing workflow and archive implementation. The existing public ES module imports remain compatible. The persistence, workflow and evidence internals are still JavaScript behind this typed boundary.

```sh
npm ci --prefix stellar --ignore-scripts
npm run lint --prefix stellar
npm run format:check --prefix stellar
npm run typecheck --prefix stellar
npm test --prefix stellar
node stellar/server.mjs
```

New optional configuration: `SPLITLEDGER_RATE_LIMIT` (default 240 general requests per socket peer per minute; sensitive requests have a smaller quota and an aggregate process cap), `SPLITLEDGER_METRICS_ENABLED=1` (aggregate JSON at `/api/metrics`), `SPLITLEDGER_REQUEST_LOGS=1` (redacted structured HTTP logs). Defaults remain simulation-only; invalid config aborts at startup. Strict request fields are enforced, wrong media type returns 415, and oversized bodies return 413. Errors include an operation-safe code and request ID. Metrics and limiter are not distributed; behind a reverse proxy clients may share a rate quota. OpenAPI is machine-readable; an interactive documentation UI is not included.

See [threat model](docs/THREAT-MODEL.md). Mainnet is intentionally unsupported. No legacy Cardano runtime change, contract change or new frontend framework in this phase.

Prior phase-12 verification: [CI run 50037735159](https://github.com/helijunior4545-glitch/SplitLedger/actions/runs/50037735159) confirmed the persistent wallet workflow, reopening after submission and a 50 XLM Testnet payment ([transaction](https://stellar.expert/explorer/testnet/tx/2cd2f0f553782c7736e9b99ca043b90e461cc66a3ff39f205ddfa096e74b5915)). This is historical evidence from the previous commit, not evidence that the refactored HTTP layer has already completed its CI gate.

## Phase 14 — typed workflow and persistent ledger

`src/domain/workflow.ts` owns the typed request state machine, workspace capabilities, wallet challenges, and event history; `workflow-types.ts` defines the contracts shared by the API, persistence and chain adapter. The PostgreSQL engine in `src/services/persistence.ts` uses typed rows, transactions and explicit typed callbacks instead of dispatching arbitrary method names. Existing module entrypoints remain compatible. The evidence verifier is also strict TypeScript.

The v1 storage codec in `src/domain/workspace-codec.ts` validates stored shape, capability hashes, reference/index uniqueness, request versions, recomputed policy previews and hash-linked audit records before hydration. It preserves the original JSON property ordering and database schema: no destructive migration or rehash is needed. A corrupt stored workspace fails closed, with a redacted storage error and rollback, rather than being silently repaired. These integrity checks detect inconsistent records; they are not authentication of the database or a substitute for database access control. Historical v1 records are expected to satisfy the original engine's invariants. There is still a separately typed boundary to the JavaScript Stellar SDK adapter.

The preceding [phase 13 CI](https://github.com/helijunior4545-glitch/SplitLedger/actions/runs/50039701422) completed successfully, including PostgreSQL-backed recovery after submission and [confirmed Testnet transaction](https://stellar.expert/explorer/testnet/tx/dac965580bfb2c82ad1c1de4390b23cb3851f1a2a33cb60b64d8fee304bda44c). This is historical evidence for phase 13, not a substitute for the new phase 14 CI.

## Phase 15 — organization IAM (optional, simulation only)

An independent PostgreSQL-backed organization API is available under `/api/iam`. The legacy demo, Cardano product and the optional existing Testnet execution lane are unchanged. IAM is **off by default**. Enable it in a trusted deployment with a dedicated PostgreSQL database and exact public HTTPS origin (HTTP localhost is accepted for local development):

```sh
SPLITLEDGER_IAM_ENABLED=1
SPLITLEDGER_IAM_ORIGIN=https://splitledger.example
# Set SPLITLEDGER_WORKFLOW_DATABASE_URL to the dedicated DB secret via your deployment secret manager.
```

Migration `db/002-iam.sql` initializes separate identity, membership, invitation, session, organization-workspace and audit tables. No existing workspaces are migrated or claimed. Start the existing web server and inspect `/openapi.json` for the enabled routes.

1. POST `/api/iam/challenge` with a Stellar G-address; sign the exact message with SEP-53. POST the challenge ID and signature to `/api/iam/login`. No seed, private key, balance, transaction fee or paid identity provider is needed.
2. Use the returned `sls_` bearer session in `Authorization` for organization endpoints. It is scoped to the configured origin, expires after one hour, and is revoked by POST `/api/iam/logout`. Challenge lifetime is five minutes; only token hashes are stored.
3. POST `/api/iam/organizations` to create an organization (owner). The owner creates an organization workspace and invites specific wallet addresses; an invited, authenticated wallet can accept the one-time code within 24 hours. Only the owner may revoke other memberships. Revoked membership is retained and cannot be reactivated in this version.
4. The **requester** submits a simulated payment intent; the **reviewer** can approve or reject pending review; the **viewer** is read-only; the **owner** administers members, creates workspaces and reads the audit log, but cannot submit or review. No role may execute a real payment in this lane. A wallet identity is not proof of a distinct legal person.
5. The organization audit associates successful mutations with authenticated account IDs and payment request IDs. Membership, session, and workspace locks are checked inside the same PostgreSQL transaction. Legacy workspace capability tokens never authorize organization operations; internal transient role capabilities are never exposed.

At phase 15 there was no organization frontend; API clients can exercise the workflow using the documented routes. Wallet signing of organization payment intents, organization Testnet execution, invite cancellation, account recovery, role transfer, distributed rate limiting and operational retention/archival remain future work. The opt-in pilot uses bounded quotas (accounts, organizations, sessions, challenges, invitations and workspaces); the limits are not a substitute for anti-abuse or production identity governance. See the threat model.

## Phase 16 — enterprise web interface

The SvelteKit + TypeScript dashboard lives at `/enterprise/`. The existing root Stellar demo and Testnet lab are preserved; the Cardano root project is unchanged. The dashboard integrates policy evaluation, wallet sign-in (Varial/Freighter or an external SEP-53 signer), organization creation, invitations, workspace management, payment requests, reviewer actions and owner audit. Data is read from the real API, not mock balances or fabricated records. The organization lane is explicitly simulation-only; IAM must be enabled as described above.

Local build and run:

```sh
npm ci --prefix stellar --ignore-scripts
npm run frontend:check --prefix stellar
npm run frontend:build --prefix stellar
npm test --prefix stellar
node stellar/server.mjs
```

The dedicated `stellar/Dockerfile` builds the SvelteKit static site in a separate build stage. Hono serves the generated files from the same origin; no additional frontend process or hosted service is needed. Generated files and build caches are ignored in Git. Script hydration is permitted by exact SHA-256 hashes only, with one narrowly scoped style-attribute hash for the SvelteKit accessible announcer. The frontend does not persist session tokens in browser storage.

Optional repeatable browser smoke: start the server against a **disposable local database** with IAM enabled and exact origin `http://127.0.0.1:18080`; install Python Playwright and Chromium separately; run `python stellar/frontend/browser-smoke.py`. It generates three disposable wallet identities, creates an organization, invites members, submits a simulated payment, reviews it, checks the audit log and checks 390px responsiveness. No actual transaction or funding is involved. The real wallet extension is not exercised by the external-signer smoke.

## Phase 17A — explicitly authorized organization Testnet pilot

The default remains simulation-only. A trusted operator can enable **one organization and one dedicated, newly deployed XLM Testnet guard** in the IAM lane. Never reuse a guard from the legacy workflow (existing legacy records are rejected); never configure concurrent deployments pointing at the same guard. Existing simulation workspaces are not converted. The legacy Testnet guard environment variable and the IAM pilot guard variable cannot coexist in a single deployment.

```sh
SPLITLEDGER_IAM_ENABLED=1
SPLITLEDGER_IAM_ORIGIN=https://splitledger.example
SPLITLEDGER_IAM_TESTNET_ORGANIZATION=<existing-organization-uuid>
# Set SPLITLEDGER_WORKFLOW_DATABASE_URL and SPLITLEDGER_IAM_TESTNET_GUARD
# (the verified guard deployment JSON, same format as SPLITLEDGER_TESTNET_GUARD)
# via the deployment environment. Do not configure SPLITLEDGER_TESTNET_GUARD.
```

The owner must invite the exact treasury wallet as requester and guard reviewer wallet as reviewer, and those wallets accept the invitations. Only these accounts can mutate a Testnet workspace. The API refuses payments below the contract review threshold so that both off-chain signatures and on-chain authorization are mandatory for eligible payments. Other members may view records but not mutate them. A guard and organization can each have only one pilot workspace, including expired workspaces.

All endpoints below are under `/api/iam/organizations/{org}` and require the caller's own IAM bearer session. Exact request schemas are in `/openapi.json`.

1. GET `/testnet/status`; owner POST `/workspaces` with `{"mode":"testnet"}`.
2. Under `/workspaces/{workspace}`, requester/reviewer each POST `/wallet/challenge` with `{}`, sign the SEP-53 message externally and POST `/wallet/verify` with challenge ID and base64 signature. Address is taken from the session, never from client input.
3. Requester POST `/requests` with reference, allowlisted Stellar recipient, XLM and decimal amount at or above the review threshold. Reviewer POST `/requests/{id}/review` with the current version and approval decision.
4. Both roles use `/requests/{id}/sign-challenge` and `/requests/{id}/sign` in sequence, always using the current version after each mutation.
5. Requester POST `/requests/{id}/testnet/prepare`. Reviewer signs SHA-256 of the returned Soroban authorization preimage, POSTs `/testnet/approve`; treasury signs the returned transaction envelope for Testnet and POSTs `/testnet/submit`.
6. Refresh the workspace and POST `/testnet/reconcile` with the current version using either authorized wallet. A submission-attempt hash reaches PostgreSQL WAL **before** broadcast. If the response is uncertain, reconcile that hash; do not submit a replacement. The persisted contract receipt and transaction envelope must match before status is marked settled.

The enterprise dashboard displays the Testnet pilot read-only, labels XLM as a planning balance and links recorded transaction hashes; Testnet signing and execution are currently API-only. Simulation UI stays fully interactive. No real user secret is imported or stored. If the pilot configuration changes, historical Testnet workspace reads and writes are blocked until the exact configuration is restored; workspace expiry also blocks access. This release does not provide Mainnet, live balance accounting, stablecoin issuance/transfer, multiple-recipient atomic settlement, or automatic background reconciliation.

GitHub CI can run the full IAM HTTP flow with disposable funded Testnet identities and PostgreSQL using `testnet_iam` or the `[testnet-iam]` commit marker. The artifact `testnet-iam.json` contains only public chain evidence and outcome metadata when confirmed. The new database test injects an uncertain RPC response, checks durable state before broadcast, tests concurrent submission, and reconciles after restart. No paid provider or mainnet funds are needed.
