# SplitLedger

> **Stellar development:** The new Financial Execution Guard workspace lives in [`stellar/`](stellar/README.md). Phase 1 is a standalone simulation; the existing Cardano product and deployment described below remain unchanged.

SplitLedger is a Cardano invoicing and payout product for small agencies that already accept crypto and share revenue with collaborators.

An agency issues a one-time invoice with an agreed split. The customer connects a wallet and pays. Once the payment is confirmed and distributed, the agency can verify settlement and share a receipt that identifies the transaction and both payouts.

## Try SplitLedger

- [Open the public landing demo](https://splitledger.lojasnova.com.br/#payment-demo) or [watch the 15-second payout demo](spec/splitledger-payout-demo.mp4). It shows a simulated valid split followed by rejection when the collaborator payout is below the agreed minimum. The demo submits no transaction.
- [Open the public Preprod verifier](https://splitledger.lojasnova.com.br/verify) with an invoice output reference and payment transaction hash. The verifier checks the settlement through the configured Preprod provider without requiring an account or wallet.

## Live Cardano Preprod evidence

### Funded invoice and settlement

The operator issued **SL-PREPROD-001** in the hosted organization workspace and paid **3 tADA** through the Eternl checkout on Cardano Preprod. The checkout displayed **Settlement verified on Preprod** for the **2 tADA agency payout** and **1 tADA collaborator payout**.

[Open the public settlement verifier](https://splitledger.lojasnova.com.br/verify?invoiceOutput=ec5b6dfd8d91c1036e69dc956dc33ac4d91c5e5e527e353165bd46e95c4e8527%230&paymentHash=127d775cc1ce26ea828ebe0d4cab79a0d9f1892bb83b32ba13be575f5d7fff92) and select **Verify on Preprod** to recheck the receipt.

| Evidence | Identifier |
| --- | --- |
| Invoice output | [`ec5b6dfd8d91c1036e69dc956dc33ac4d91c5e5e527e353165bd46e95c4e8527#0`](https://preprod.cardanoscan.io/transaction/ec5b6dfd8d91c1036e69dc956dc33ac4d91c5e5e527e353165bd46e95c4e8527) |
| Payment transaction | [`127d775cc1ce26ea828ebe0d4cab79a0d9f1892bb83b32ba13be575f5d7fff92`](https://preprod.cardanoscan.io/transaction/127d775cc1ce26ea828ebe0d4cab79a0d9f1892bb83b32ba13be575f5d7fff92) |
| Checkout evidence fingerprint (SHA-256) | `803354131d3eb0d3015322ca3148241f7ab44ea4a2f8e0513ae3023e80757f9b` |

1. **Invoice issued.** The checkout displayed the agency and collaborator terms and waited for payment.
2. **Payment submitted.** Eternl reported submission, and the checkout waited for the provider to observe it.
3. **Settlement verified.** The checkout displayed the transaction hash and receipt fingerprint after checking the Preprod provider response.
4. **Organization ledger reconciled.** A subsequent Preprod check recorded **24 confirmations** and marked the invoice **verified**. The organization dashboard showed **one verified invoice totaling 3 tADA**, with **2 tADA** allocated to the agency and **1 tADA** to the collaborator.

### Network and wallet checks

**Wallet ownership and balance observed — 11 December 2026.** In the hosted organization workspace, the operator signed the CIP-30 ownership challenge using Eternl. SplitLedger registered the verified payment address, and Treasury retrieved an address balance of **100 ADA on Cardano Preprod** (test funds). This observation covers wallet binding and balance retrieval. Invoice issuance, settlement and receipt verification are separate checks.

**Network integration verified — 11 December 2026.** The deployed SplitLedger V7.2.1 ARM64 runtime successfully queried Cardano Preprod through the authenticated LojasNova Studio HTTPS gateway and Demeter Blockfrost. The MeshJS adapter retrieved protocol parameters, cost models and real transaction outputs using the same native Node.js transport as the receipt reader.

| Check | Observed result |
| --- | --- |
| Latest block height at validation | 5,517,418 |
| Existing Preprod transaction | [1f467ffa2fd0…ab8367f4](https://preprod.cardanoscan.io/transaction/1f467ffa2fd0e8c510d387fd568c13bd0da3fa156c06cd0883955c9dab8367f4) |
| Transaction inputs / outputs | 2 / 4 |
| Outputs retrieved through MeshJS | 4 |
| Protocol fee coefficients | A = 44; B = 155,381 |
| Returned cost-model lengths (V1 / V2 / V3) | 332 / 332 / 350 |
| Settlement validator | [Inspect script address](https://preprod.cardanoscan.io/address/addr_test1wr7yrjy7w27xdzmcm6hndjq69gwcpqupzttpyn6k5f06amc6vl892) |
| Compiled blueprint hash | `fc41c89e72bc668b78deaf36c81a2a1d80838112d6124f56a25faeef` |

Validation source: [V7.2.1 commit](https://github.com/helijunior4545-glitch/SplitLedger/commit/9bccfadb56f5718dc522376b6dbe1bc5471db345) · [OCI validation](https://github.com/helijunior4545-glitch/SplitLedger/actions/runs/48838940993) · operator-run read-only diagnostic inside the deployed container. This is a dated observation, not a continuously refreshed health check. The public transaction is existing chain data, **not a SplitLedger-issued invoice or settlement**. The compiled validator identity was checked locally; the script address link is not proof of execution.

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

The settlement validator enforces the two ADA payouts and refunds the invoice deposit to the agency. It also supports agency-authorized cancellation. The workspace builds Preprod issuance and payment transactions with MeshJS. A CIP-30 browser wallet reviews, signs and submits each transaction. Live provider reads and MeshJS integration are verified as documented above. The funded Preprod pilot above records one issued invoice and its verified checkout settlement.

The enterprise account also supports persistent drafts, wallet ownership checks, confirmation monitoring, signed delivery, accounting acknowledgements and batch reconciliation at `/batches`. Imported orders remain drafts until individually authorized in a wallet. The pilot exercised organization issuance, public checkout and ledger reconciliation. The broader operations workflows are covered by CI.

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

## Verify a settlement receipt

Run `just build` to generate the CIP-57 blueprint and install the MeshJS dependencies. Copy `.env.example` to `.env.local`, set a Preprod Blockfrost project ID, then run `just frontend`.

In the invoice workspace, enter the consumed invoice output reference and the payment transaction hash. The server checks the validator address, the settlement redeemer and the payouts recorded on Preprod. The receipt distinguishes the customer label and payment purpose you enter from chain evidence. The application keeps those business fields in the browser and includes them in the optional JSON download.

## Payment activity

Save an invoice draft to record the customer, payment purpose and expected split. Choose **Reconcile draft** from Payment activity to link a Preprod transaction. A verified settlement with a different split cannot update that draft. The panel shows the block timestamp and transaction hash for verified receipts, and leaves the payment date pending until verification succeeds. You can recheck a receipt against Preprod from its saved record.

The local workspace remains browser-local. Provisioned organizations can use the PostgreSQL ledger, verified wallet bindings, operations dashboard, reconciliation and optional developer integrations at `/account`. See [runtime configuration](spec/postgres-runtime-v3.md).

The receipt view uses the provider-reported block time and confirmation count. Recheck a receipt after a rollback. A receipt records the settlement and cannot establish the customer's legal identity.

## Create an organization

Open `/account`, choose **Create account**, and enter an organization name, email and password. SplitLedger signs you in to a new, empty organization as its owner. Existing members can sign in with a provisioned access key. The email is a sign-in identifier, and no confirmation or password reset email is sent.

## Issue and pay an invoice

1. In the invoice workspace, connect a Cardano wallet funded on Preprod and save a draft. Choose **Issue on Preprod**, enter the collaborator's Preprod address, then review and sign in your wallet.
2. Open the resulting payment link in the customer's browser. Refresh invoice status if issuance is still pending. Verify the recipient addresses and amounts, connect a funded Preprod wallet and choose **Review and sign payment**.
3. From the agency's Payment activity, choose **Recheck on Preprod**. SplitLedger looks up the transaction that consumed the invoice output and checks the redeemer and payouts before it records the receipt.

Invoice issuance uses a 2 ADA script-output deposit, subject to the ledger minimum. Settlement returns the deposit to the agency. Keep both a funding input and suitable collateral available for the payer on Preprod. The hosted provider key stays on the server. Customer labels and descriptions stay in the operator's browser and are absent from the payment link and Cardano transaction.

After `just build`, run `just test-wallet-flow` for a local transaction construction test that evaluates the settlement script with fixture funding and protocol data. Live payment validation requires funded Preprod wallets and a provider key.

## LojasNova Studio

Create a web application from the repository root on the `main` branch. Select the OCI runtime, use the image command, expose container port `8000`, and check `/health/ready`. For browser-local demonstrations no database is required. For organization operations, provision a dedicated PostgreSQL database and run the eleven checksummed migrations with the separate migration role before enabling the restricted runtime credential. See [runtime configuration](spec/postgres-runtime-v3.md).

The Studio OCI workflow tests AMD64 and ARM64 images with a read-only filesystem and a non-root user. After both gates pass on `main`, it publishes the tested ARM64 image to GHCR and records the immutable digest under the `lojasnova/studio-web` commit status. The Studio runtime needs registry read access to the package. The workflow publishes the image; deployment is done in Studio.

For live checkout, set `BLOCKFROST_PROJECT_ID` as a runtime secret with a Cardano Preprod project key, enable outbound HTTPS to `cardano-preprod.blockfrost.io`, and serve the app over HTTPS for wallet clients. The landing and draft workspace can run without the provider key. The readiness probe verifies the local validator blueprint and dependencies and, when explicitly configured, the restricted PostgreSQL role and migration manifest.

For a Demeter Blockfrost Preprod port, set `BLOCKFROST_PROVIDER=demeter` and privately set `BLOCKFROST_PROJECT_ID` to the Demeter port API key. Both the reader and the MeshJS wallet-building transport use native Node fetch and send the key to `cardano-preprod.blockfrost-m1.dmtr.host` via the `project_id` header. Authorize only that hostname, not a key-prefixed hostname. The server transport permits reads and transaction evaluation, not submission. The browser wallet submits its own signed transaction in the web flow.

To smoke-test an image locally without a key:

```sh
docker build -t splitledger-studio .
docker run --rm -p 127.0.0.1:3105:8000 --read-only --cap-drop ALL splitledger-studio
# In a second terminal, after the health check is ready:
node scripts/studio-http-smoke.mjs
```

## Release validation (V6.5)

The publication gate includes JavaScript syntax and test inventory validation, real disposable PostgreSQL, authenticated HTTP contract tests, browser smoke and local wallet transaction construction using the compiled validator inside the tested OCI image. These are not live funded transactions. See [live release checklist](spec/live-release-validation.md) for a read-only verification command and the remaining deployment prerequisites. The funded pilot above records both checkout verification and the subsequent organization-ledger reconciliation. Webhook delivery and accounting posting were outside the pilot.

### Administrative database bootstrap

With the dedicated database and two separate existing roles prepared, use `npm run db:bootstrap` for read-only planning and `npm run db:bootstrap -- --apply` for atomic migrations and runtime grants. See the [configuration guide](spec/postgres-runtime-v3.md#v41-administrative-bootstrap). Production activation remains an explicit operator action.

Run `npm run validate:live -- --preflight` with `SPLITLEDGER_VALIDATE_ORIGIN` set to the exact deployed HTTPS origin for read-only deployment and asset checks before funding wallets. An automated pass is not a complete live acceptance.
