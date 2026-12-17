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
