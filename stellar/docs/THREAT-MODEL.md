# Stellar execution guard — trust boundaries

**Scope:** simulation and optionally configured Stellar Testnet. Not audited, not ready for real funds. No Cardano code is involved.

| Boundary / threat | Current control | Remaining risk |
|---|---|---|
| Untrusted browser / oversized or malformed inputs | Strict JSON schemas, 16 KiB streaming body limit, same-origin CSP, denied framing | No browser security audit yet |
| Workspace capability theft or cross-workspace access | Opaque bearer capability, workspace-scoped access checks, no credential logging | Capability possession grants access; enterprise identity, revocation and membership missing |
| Wallet proof replay or changed intent | Signed challenge, one-time consumption, version checks; Testnet contract nonce and reference checks | Independent review and key lifecycle needed |
| Concurrent requests / uncertain submission | PostgreSQL transactional persistence and checkpoints; explicit reconciliation | Failover, migration rollback drill and operational recovery review pending |
| Abusive traffic | Bounded per-process rate limiter using socket peer, separate sensitive limits, aggregate cap | Shared reverse proxy can aggregate clients; horizontal replicas require distributed limiting and proxy trust design |
| Provider errors and secrets | Redacted HTTP errors, opt-in structured operation metadata; validate environment at boot | External logs and secret store configuration remain operator responsibilities |
| Chain or asset substitution | Explicit Testnet guard configuration; contract and signed transaction checks; no mainnet switch | No production custody, monitoring or chain audit |

Metrics are opt-in process-local aggregates, not billing figures. Do not store real financial or personal data in demo workspaces. Run behind HTTPS with a dedicated PostgreSQL database if enabling Testnet; use disposable wallet identities. Do not expose environment secrets, bearer capabilities, signatures or unsigned/signed XDR in logs. Contract and HTTP controls are complementary, not interchangeable.

Phase 14: workspace hydration validates stored structure, reconstructs the canonical policy preview, and checks event hash links and versions before any mutation or broadcast. Tests corrupt a stored event and confirm that reads and writes fail closed without modifying the row. These checks cannot establish authenticity against an attacker with arbitrary database write access who can recompute digests; encrypted backups, least-privilege database access and external audit anchoring remain separate controls.

## Phase 15 organization pilot
- A SEP-53 wallet signature proves key control, not individual identity, employment, or KYC. Origin-bound challenge, expiry, single-use transactional consumption and hashed expiring sessions prevent ordinary replay; keep tokens out of URLs and logs.
- A membership belongs to a specific organization and has exactly one immutable role. Owner cannot submit/review. Requester and reviewer are separate accounts, not necessarily separate people. All workspace reads/mutations check the active membership under a lock and use the organization ID in queries; revocation serializes with requests. Tenant isolation is enforced by service queries and constraints, not PostgreSQL RLS. The organization workspace does not have legacy capability rows and cannot access Testnet execution.
- Invitation tokens are hashed, short-lived, recipient-wallet-bound, and consumed transactionally. Owner recovery, invite cancellation, role transfer and identity lifecycle policy are not yet provided.
- Audit writes share the business transaction and identify actor/target; they are not immutable against a privileged database administrator. Database backups, least privilege, retention and external anchoring remain operator tasks.
- Public signup is opt-in and bounded but not Sybil-resistant. Per-process rate limiting is only supplemental. Do not enable public pilot on an untrusted or shared deployment without an abuse-response plan. No real funds, personal or commercial data.

## Phase 17A dedicated Testnet pilot
- Separate operator configuration pins one organization and guard. Legacy execution is mutually exclusive at boot; the workspace creation check rejects guards already present in legacy state and duplicate organization/guard workspaces. This is not a distributed guard registry across separate databases or deployments: operators must use a fresh dedicated contract.
- Only the exact bound treasury and reviewer wallet identities can mutate the pilot. Requests below the guard review threshold are refused; policy rejection is terminal. Both role signatures, the reviewer Soroban authorization and treasury envelope signature are required for an eligible reviewed payment. No secret custody, no Mainnet.
- Membership/session locks and workspace row locks serialize state changes, including revocation. The submission attempt is synchronously committed before the second transaction revalidates membership and tries broadcasting the exact signed envelope. On timeout or interruption, the known hash remains; automatic replay or replacement is intentionally absent. A revocation committed before the broadcast transaction prevents sending; revocation does not invalidate a signature already released to the chain.
- Reconciliation validates transaction hash, envelope and stored contract receipt with the existing pinned Testnet adapter. Expired or changed pilot configuration blocks access and therefore requires operator recovery; no background repair is included. Planning balances are not chain balances.
