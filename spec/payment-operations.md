# Payment operations

## Invoice lifecycle

- **Draft:** the operator records commercial details and the expected split.
- **Issuance pending:** the wallet has signed an issuance transaction. The workspace saves its output reference before requesting broadcast so an uncertain submission can be checked against the same reference.
- **Issued:** Preprod confirms the creation of the invoice output. The payment link contains the output reference; a second browser can resolve the on-chain amounts and recipient addresses.
- **Verified:** the provider reports a settlement that consumed this invoice and passed the contract payout checks. A cancellation or unrelated transaction cannot produce a paid receipt.

The wallet approves every transaction. SplitLedger constructs the transaction and assembles its witness set; the wallet broadcasts it. The customer label and invoice purpose are business records. The ledger proves the payment terms, spend and block inclusion.

## Shared company workspaces

The current operator ledger is browser-local. A shared workspace should keep organizations, members and invoice records in an authenticated database with organization scoping enforced on every read and write. Keep billing, approval and finance roles distinct so companies can delegate operations.

Use the network and invoice output reference as the unique on-chain payment key. Persist issuance transactions before recording broadcast outcomes. Dispatch confirmation checks through a retryable queue, deduplicate events by network and transaction reference, and persist status changes and audit events together. Recheck confirmation depth and rollbacks; the UI should read recorded evidence and its last verification time.

Keep the confirmation worker independent of wallet signing and the dashboard. Start with one provider and one ADA invoice format. New payment networks and accounting integrations should map evidence to the same business record without changing who can authorize or verify settlement.
