# V4 — Financial infrastructure & experience
The V3 codebase provides optional enterprise identity, persistent invoice terms, verified Cardano testnet payment addresses, reconciliation, read-only developer queries and signed confirmation webhooks. Production activation and funded Preprod settlement remain unproven.

## V4 direction
1. Operational readiness: provision restricted PostgreSQL roles, migrations, protected runtime configuration and a real funded Preprod acceptance run.
2. Integrated financial workflow: connect enterprise drafts to wallet issuance and checkout with verified recipient matching; preserve manual wallet consent and explicit transaction review.
3. Financial control plane: overview, exception queue, evidence and integrations; display actual amounts, observation timestamps and delivery states, never simulated live balances.
4. Reliability: provider availability, quotas, worker recovery, credential lifecycle, audit export and safe requeue.
5. Visual architecture: one hero choreography of rules, authorization, payout, verification and recording. The existing verification and monitor stages explain rejection and loss of chain visibility. Expand those existing demonstrations rather than repeating the story in new sections. Two subtle background watermarks maximum. Motion is finite, replayable, cancellable on input changes, respects reduced motion and is explicitly illustrative. In authenticated pages motion should represent real fetched states, never invented activity.

## V4.0 first visual revision
The existing hero now includes a five-stage illustrative sequence with coordinated movement. No new landing section, new image, or new stylesheet. The operations link opens /account. OCI test fixture is mounted read-only from the checked-out source to keep test files out of distributed images.

## V4.1 operational bootstrap
A one-shot administrative command plans or applies migrations and least-privilege grants using separate existing roles and explicit database confirmation. No automatic production migration, external provider activation or funded transaction is implied. The public landing is unchanged during this backend step.

## V4.2 unified issuance
The organization draft supplies authoritative addresses and amounts. A server-built unsigned transaction is reserved by a new append-only issuance_prepared event before wallet signing or submission. The issuing state is pending, not proof of submission. An interrupted flow resumes the same unsigned transaction (never builds a replacement automatically). No private key or signed transaction is persisted. The unsigned CBOR is visible in the organization's authorized audit export and contains transaction data; treat it as private prior to submission. The worker or manual reconciliation observes the actual Preprod output independently. If the original inputs become unavailable, operator review is required; automated replacement/cancellation is intentionally not implemented. Existing checkout remains non-custodial. Migration 007 must be applied before enabling the database. A verified funding address must match the selected funding UTxO exactly. The account interface reuses wallet.js and existing CSS stage styling; the landing stays unchanged. Funded Preprod acceptance is pending.
