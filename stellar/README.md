# SplitLedger — Financial Execution Guard (Stellar)
 
## Phase 1: scope and status
A new, standalone workspace for previewing financial authorization rules and reconciling sample payment observations. Built during Stellar Hacks: Full Orbit. The existing root project is the earlier Cardano SplitLedger, submitted on December 12 (baseline commit 9344f31dcc0218fa5d1504e4cda1139df0a2331b). Its architectural lessons inform this workspace: exact integer arithmetic, strict validation and structured evidence fingerprints. The Cardano runtime, contracts, evidence, and tests are not presented as Stellar work.

This first phase is **simulation only**. There is no live Stellar connection, wallet, Soroban contract, signing, submission, custody, trusted balance, authentication or durable ledger. DEMO_USDC is an illustrative asset label, not a real token. A user-entered observation is not independent settlement verification. A SHA-256 fingerprint detects content changes when compared against a trusted copy; it is not a signature or proof of settlement.

## How to run
Node.js 22+; no third-party dependencies or credentials.
From the repository root:

```sh
node --test stellar/policy.test.mjs
node stellar/server.mjs
```

Open http://localhost:8000. Change PORT to override. The demo is in English and responsive.

Container (optional): `docker build -f stellar/Dockerfile -t splitledger-stellar .`, then `docker run --rm -p 8000:8000 splitledger-stellar`.

## Demo
- Evaluate a 4,200-unit payment to Vendor Alpha; the preview is eligible.
- Try a policy violation; the recipient and transfer amount checks fail.
- Use 5,000 as amount for an additional authorization requirement; no approval mechanism is implemented.
- Reconcile a manual observation against the last evaluated intent; change its amount to demonstrate mismatch.
- Export the generated report JSON with a deterministic digest.

## Invariants
The policy checks exact amount units (7 decimal places), approved beneficiary and asset labels, positive spend cap, minimum remaining reserve, and the review threshold. All hard constraints take precedence over review. Input is treated as untrusted. No operation in this app can transfer funds or grant authorization. Reconciliation recalculates policy eligibility, then compares normalized reference, asset, beneficiary and amount. No state is persisted; browser session totals are not operational metrics. No personal or real financial data should be entered.

## Next phases
1. Define a Soroban policy contract specification with explicit authorization, token identity, replay protection, on-chain balance checks and atomic transfer or revert.
2. Test with official Stellar SDK and disposable test contracts; verify SDK/version dependencies against current documentation.
3. Implement authenticated organizations, versioned policy approval and a persistent, tenant-isolated audit ledger.
4. Read real confirmed transaction events and reconcile against approved intent; publish actual Testnet contract IDs and transaction hashes.
5. Add adversarial contract, API and browser tests, threat model and independent security review before any production use.

## Existing Cardano product
The root app continues to run as documented in the original README. This component is independent and does not change the Plutus blueprint, wallet, legacy deployment or database.
