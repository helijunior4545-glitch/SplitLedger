# SplitLedger

SplitLedger is a Cardano invoicing and payout product for small agencies that already accept crypto and share revenue with collaborators.

An agency issues a one-time invoice with an agreed split. The customer connects a wallet and pays. Once the payment is confirmed and distributed, the agency can verify settlement and share a receipt that identifies the transaction and both payouts.

## Team

- Heli Junior

## Cardano scaffold

The root commit was generated with `cardano-init@0.6.1`, using Aiken, MeshJS and Yaci DevKit. The generated Gift Card example provides a baseline for `just build` and `just test`. The SplitLedger settlement validator uses the official `contracts-library-aiken` authorization helper to check the agency signature on cancellation. See the [settlement specification](spec/settlement.md).

## Hackathon scope

- One invoice, one asset and two recipients.
- Wallet connection and settlement on Cardano Preprod.
- Tests for valid settlement and rejection when a recipient or payout is changed.
- A receipt derived from confirmed on-chain evidence.

The initial business hypothesis is a monthly fee for agencies that currently reconcile client payments and collaborator payouts manually.

## Status

The invoice draft calculates exact ADA splits in lovelace. A browser wallet can connect through CIP-30, and the interface reports whether it is on a Cardano test network. CIP-30 network ID alone does not distinguish Preview from Preprod.

The settlement validator enforces the two ADA payouts and refunds the invoice deposit to the agency. It also supports agency-authorized cancellation. Wallet transaction construction and submission, Preprod deployment and confirmed receipts are pending.

## Contract checks

`just test-on-chain` runs the Aiken suite. The SplitLedger tests cover valid settlement, changed recipients, insufficient payouts, multiple invoice inputs, authorized cancellation and cancellation without authorization or a full refund.

## Development

Use Node.js 22 or later.

```sh
npm ci
npm test
npm start
```

Open the landing page on port 3000. The invoice workspace is available at `/workspace`. Use the `PORT` environment variable to change the port.
