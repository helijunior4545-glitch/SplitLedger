# SplitLedger settlement

An invoice is a single ADA-only UTxO at the settlement validator. Its datum records the agency and collaborator payment addresses and their positive payout amounts in lovelace. The agency uses a verification-key payment credential. The app must verify that the agency issued the invoice before sharing it with a customer.

- **Settle:** The payer consumes the invoice, funds the two payouts and pays transaction fees. The agency receives its payout plus the invoice deposit. The collaborator receives its payout. The validator checks the exact destination addresses and the minimum required amounts.
- **Cancel:** Only the agency key may authorize cancellation. The transaction returns the invoice deposit to the agency.
- **Transaction scope:** A transaction may spend only one input with this validator credential. The consumed output reference identifies the invoice and can be settled or cancelled once. The application must track that reference when confirming a receipt.
