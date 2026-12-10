import assert from "node:assert/strict";
import { test } from "node:test";
import { parseReceiptRequest, ReceiptError, verifyReceipt } from "./receipt.js";

const invoiceHash = "ab".repeat(32);
const paymentHash = "cd".repeat(32);
const blockHash = "ef".repeat(32);
const redeemerHash = "12".repeat(32);
const reference = { invoiceHash, invoiceIndex: 1, paymentHash };
const amount = quantity => [{ unit: "lovelace", quantity }];
const validator = {
  address: "settlement",
  hash: "validator",
  isSettlement: cbor => cbor === "d87980",
  decodeInvoice: () => ({
    agencyAddress: "agency",
    collaboratorAddress: "collaborator",
    agencyPayout: 5_000_000n,
    collaboratorPayout: 3_000_000n,
  }),
};

function fixture() {
  const payment = { hash: paymentHash, block: blockHash, valid_contract: true };
  const utxos = {
    hash: paymentHash,
    inputs: [{
      tx_hash: invoiceHash, output_index: 1, address: validator.address,
      inline_datum: "invoice", amount: amount("2000000"),
    }],
    outputs: [
      { address: "agency", amount: amount("7000000") },
      { address: "collaborator", amount: amount("3000000") },
    ],
  };
  const spend = { script_hash: validator.hash, purpose: "spend", redeemer_data_hash: redeemerHash };
  const action = { cbor: "d87980" };
  const block = { hash: blockHash, time: 1796904000, confirmations: 1 };
  const responses = new Map([
    [`/txs/${paymentHash}`, payment],
    [`/txs/${paymentHash}/utxos`, utxos],
    [`/txs/${paymentHash}/redeemers`, [spend]],
    [`/scripts/datum/${redeemerHash}/cbor`, action],
    [`/blocks/${blockHash}`, block],
  ]);
  const chain = { get: async path => {
    assert.ok(responses.has(path), `Unexpected provider path: ${path}`);
    return responses.get(path);
  } };
  return { chain, payment, utxos, action, block };
}

test("verifies the invoice spend, records both payouts and reports the block timestamp", async () => {
  const { chain } = fixture();
  const receipt = await verifyReceipt(reference, chain, validator);
  assert.equal(receipt.invoiceOutput, `${invoiceHash}#1`);
  assert.equal(receipt.paymentHash, paymentHash);
  assert.equal(receipt.recordedAt, "2026-12-10T12:00:00.000Z");
  assert.equal(receipt.agency.receivedLovelace, "7000000");
  assert.equal(receipt.collaborator.receivedLovelace, "3000000");
  assert.equal(receipt.depositLovelace, "2000000");
});

test("rejects an unrelated invoice and a reference-only input", async () => {
  const { chain, utxos } = fixture();
  await assert.rejects(verifyReceipt({ ...reference, invoiceIndex: 0 }, chain, validator), /does not spend/);
  utxos.inputs[0].reference = true;
  await assert.rejects(verifyReceipt(reference, chain, validator), /does not spend/);
});

test("rejects a cancelled invoice and a failed contract transaction", async () => {
  const { chain, payment, action } = fixture();
  action.cbor = "d87a80";
  await assert.rejects(verifyReceipt(reference, chain, validator), /settlement action/);
  payment.valid_contract = false;
  await assert.rejects(verifyReceipt(reference, chain, validator), /valid contract/);
});

test("rejects a short payout and missing block confirmation evidence", async () => {
  const { chain, utxos, block } = fixture();
  utxos.outputs[1].amount = amount("2999999");
  await assert.rejects(verifyReceipt(reference, chain, validator), /required by the invoice/);
  utxos.outputs[1].amount = amount("3000000");
  delete block.confirmations;
  await assert.rejects(verifyReceipt(reference, chain, validator), /confirmation evidence/);
});

test("accepts only bounded invoice references and transaction hashes", () => {
  const params = new URLSearchParams({ invoiceOutput: `${invoiceHash.toUpperCase()}#1`, paymentHash });
  assert.deepEqual(parseReceiptRequest(params), reference);
  params.set("invoiceOutput", `${invoiceHash}#99999`);
  assert.throws(() => parseReceiptRequest(params), ReceiptError);
});
