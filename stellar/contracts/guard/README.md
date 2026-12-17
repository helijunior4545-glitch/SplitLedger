# Financial Guard — Soroban contract candidate (phase 2)

**Status: source and test cases only.** Rust, Cargo and Stellar CLI were unavailable in the editing environment. The contract has not been compiled, run, audited, deployed or connected to the preview UI. No real funds have moved. There are no contract IDs or transaction hashes yet.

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
cargo test --manifest-path stellar/contracts/guard/Cargo.toml
cd stellar/contracts/guard
stellar contract build
```

Do not publish a release artifact until the test suite passes, Cargo.lock has been generated and committed, the WASM is built using the official CLI, and its digest is recorded. The documented commands require network access to dependencies on the first run. No deployment or signing commands run automatically.

Test cases cover exact balances, wrong asset, denied beneficiary, zero/negative/oversized amounts, actual reserve shortfall and boundary, missing treasury authorization, threshold requiring reviewer authorization, expiry, zero reference, replay and duplicate reference, failed SAC transfer rollback, and constructor rejection. These are authored tests, not executed evidence. Account-based trustline paths and archived-reference restoration must still be validated on testnet.

## Official references

- https://stellar.org/blog/developers/soroban-rust-sdk-v30
- https://docs.rs/soroban-sdk/30.0.0/soroban_sdk/
- https://developers.stellar.org/docs/build/guides/testing
- https://developers.stellar.org/docs/tools/cli/cookbook/restore-contract-storage
