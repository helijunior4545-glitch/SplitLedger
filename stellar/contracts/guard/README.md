# Financial Guard — Soroban contract candidate (phase 2)

**Status:** all 15 native Soroban tests passed at commit `465651cea84a596a0857863c22be60491be26930` in [GitHub Actions](https://github.com/helijunior4545-glitch/SplitLedger/actions/runs/49961997207). The dependency lock from that run is now committed. WASM build and disposable Testnet deployment verification are performed by the dedicated workflow; inspect its artifacts for actual results. The contract is unaudited and not connected to the web preview. No real funds have moved.

## Purpose and trust boundary

A single immutable guard instance represents one treasury, one second approver, one built-in Stellar Asset Contract (SAC) and a bounded list of recipients. It routes an explicitly signed payment from the treasury directly to the beneficiary; it takes no deposit, allowance, custody or fee. It is **not** a fully enforced wallet policy: an ordinary treasury account can transfer outside the guard. To enforce a policy across all spending, later work must use an appropriately designed custom account, delegated authorization, or managed signing model. It is not a global invoice registry. The same reference can appear in a different guard instance.

The deployment operator must verify the intended SAC address (including asset issuer, network and token identity), the treasury and reviewer addresses, and the contract code identity. A seven-decimal SAC is enforced via its executable type and decimals, but the issuer's asset controls (authorization, freeze, clawback) remain in force. The guard does not prevent issuer action after settlement. An asset issuer itself is not an ordinary finite-balance payer or beneficiary and should not be used as either. Separate approver addresses are required; they do not prove separate human control.

## Interface and invariants

| Method | Purpose |
| --- | --- |
| constructor | Immutable policy, nonempty unique allowlist (max 32); treasury authorizes deployment |
| get_policy | Read immutable policy |
| next_nonce | Read exact next sequence; initialized once at zero |
| execute | Require exact next nonce, nonzero 32-byte reference, permitted recipient and asset, positive bounded amount, bounded expiry, payer authorization and second authorization at or above threshold |
| get_receipt | Read persistent settlement record by reference |

All amounts are signed 128-bit values in 10^-7 token units, never floating point. Expiry uses current ledger sequence, with a maximum horizon of 720 ledgers, inclusive. Treasury authorization binds the actual invocation and token transfer; reviewer authorization binds the same payment invocation. The host handles authorization signatures and network/contract binding. No client-supplied approval boolean or balance is trusted.

The reserve is checked against the actual token balance in the same invocation. Exact debit and credit are rechecked after the SAC transfer. The nonce, receipt and token movement are intended to commit atomically or all revert. The receipt and typed `payment_settled` event include the nonce, reference, actual recipient, asset, amount, payer, remaining treasury balance, review requirement fulfilled, and ledger number. The reference is an opaque commitment; keep private invoice data off-chain. Its uniqueness is scoped to the guard instance. Use a canonical off-chain invoice identifier commitment; the contract does not verify invoice contents.

Instance state and persistent reference records have bounded TTL extensions. No reset, removal or update method exists; referenced archived records must be restored as required by the protocol/RPC simulation. Never redeploy an instance and treat it as the same identity. Contract state/receipt archival, restoration, resource limits, simultaneous pending payments, reviewer key loss and contract migration need dedicated acceptance tests before real use. No per-day volume limit exists; the cap is per invocation, and the reserve is only a postcondition of routed payments.

## Build and test gate

SDK fixed to `30.0.0`, matching Protocol 30. The SDF states SDK 30 requires Stellar CLI 30 or newer and was unaudited when announced. Testnet only until audited and validated. Install a supported Rust toolchain and Stellar CLI following official documentation. From the repository root:

```sh
rustup target add wasm32v1-none
cargo test --locked --manifest-path stellar/contracts/guard/Cargo.toml
cd stellar/contracts/guard
stellar contract build --locked
```

Do not publish a release artifact until the test suite passes, Cargo.lock has been generated and committed, the WASM is built using the official CLI, and its digest is recorded. The documented commands require network access to dependencies on the first run. No deployment or signing commands run automatically.

Test cases cover exact balances, wrong asset, denied beneficiary, zero/negative/oversized amounts, actual reserve shortfall and boundary, missing treasury authorization, threshold requiring reviewer authorization, expiry, zero reference, replay and duplicate reference, failed SAC transfer rollback, and constructor rejection. The native tests passed in the linked run; the Testnet deployment and any payment execution require separate evidence. Account-based trustline paths and archived-reference restoration must still be validated on testnet.

## Official references

- https://stellar.org/blog/developers/soroban-rust-sdk-v30
- https://docs.rs/soroban-sdk/30.0.0/soroban_sdk/
- https://developers.stellar.org/docs/build/guides/testing
- https://developers.stellar.org/docs/tools/cli/cookbook/restore-contract-storage

## CI build and disposable Testnet deployment

The workflow pins Rust 1.100.1, SDK 30.0.0, the verified Cargo.lock and Stellar CLI 30.1.0 (release package SHA-256 checked before extraction). It requires the native tests before building the optimized WASM with the official CLI. The build artifact contains the WASM and a manifest with commit, compiler versions, lock digest and WASM digest. This is a candidate, not an audited or independently reproduced release.

To request the optional Testnet-only smoke, use the workflow dispatch input `testnet_deploy` or an explicit `[testnet-smoke]` marker in the push commit message. The script generates new disposable identities in an isolated temporary directory, uses the faucet for the treasury, deploys the WASM against the native XLM SAC, and reads back the policy and initial nonce. Only public deployment metadata is retained. No production credentials, mainnet calls, or payments are made. The source code and Testnet artifacts are public; Testnet may reset.

A successful deployment/read-back is not evidence of a successful payment. The next milestone is to validate settlement and reconciliation of genuine Testnet events.

### Verified Testnet deployment (phase 5)

- Contract: `CAKS7MSY2VC2HNJUNP522H67GMH3KIHKWL3UW72ZP7ILGW7G56UWBUIM`
- [Deployment transaction](https://stellar.expert/explorer/testnet/tx/5155d2f1575e2419dc79dcecb2beb569d78d27b53524cff12c8244ad28ef867b)
- [Successful CI run](https://github.com/helijunior4545-glitch/SplitLedger/actions/runs/49963119089)
- WASM SHA-256: `a8b9f899582c56b87542238594d5673024a3b0da0c5ba04aea7b929ea9e50ca8`

This deployment verified the stored policy and initial nonce. Its keys were destroyed; it was never used for payments.

### Settlement smoke (phase 6)

Use the workflow dispatch input `testnet_settle` or explicit `[testnet-settle]` push marker. A fresh disposable instance and two faucet-funded testnet accounts are used. The runner submits one below-review-threshold 1 XLM **testnet** payment, verifies RPC final status, reads the stored receipt and exact beneficiary balance change, then simulates nonce replay and duplicate business reference rejection. Negative probes must identify the precise contract errors; generic transport failures are not evidence. It verifies that the nonce and balance remain unchanged after both probes. The artifact contains public transaction and receipt data only. The runner discards all keys, does not use Mainnet, and does not exercise the two-signature path on-chain yet. Results are valid only after successful CI execution.

### Dual authorization pilot (phase 8)

The explicit `testnet_dual` CI input (or `[testnet-dual]` commit marker) deploys a new disposable guard, settles 1 XLM, then tests a 50 XLM payment at the review threshold. It uses the pinned Stellar Python SDK in a separate temporary virtual environment and existing CLI-generated, disposable identities. The contract ABI and contract rules are unchanged.

The SDK records the required authorization entries, checks their exact invocation and signer roles, and performs an enforce-mode simulation with the reviewer missing. Only authorization-specific rejection counts. It then signs the independent reviewer authorization and treasury transaction envelope, checks the signed simulation, submits exactly one reviewed payment, and verifies the final transaction envelope, receipt, recipient balance delta and nonce. Evidence is only written after all checks pass. No private keys or signed envelopes are retained in the artifact. No Mainnet option, real funds, paid API, or production wallet is used. The pilot is not an interactive multi-user approval workflow.
