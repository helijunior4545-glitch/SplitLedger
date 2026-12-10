const hashPattern = /^[a-f0-9]{64}$/i;
const referencePattern = /^([a-f0-9]{64})#(\d{1,5})$/i;
const amountPattern = /^\d+$/;

export class ReceiptError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function parseInvoiceOutput(value) {
  const reference = referencePattern.exec(typeof value === "string" ? value : "");
  if (!reference || Number(reference[2]) > 65535) {
    throw new ReceiptError(400, "Enter an invoice output in transaction hash#index format.");
  }
  return { invoiceHash: reference[1].toLowerCase(), invoiceIndex: Number(reference[2]) };
}

export function parseReceiptRequest(params) {
  const reference = parseInvoiceOutput(params.get("invoiceOutput"));
  const paymentHash = params.get("paymentHash") ?? "";
  if (!hashPattern.test(paymentHash)) {
    throw new ReceiptError(400, "Enter a valid payment transaction hash.");
  }
  return { ...reference, paymentHash: paymentHash.toLowerCase() };
}

function lovelace(amounts) {
  const quantity = amounts.find(amount => amount.unit === "lovelace")?.quantity ?? "0";
  if (typeof quantity !== "string" || !amountPattern.test(quantity)) {
    throw new ReceiptError(502, "Preprod returned an invalid amount.");
  }
  return BigInt(quantity);
}

export async function verifyReceipt({ invoiceHash, invoiceIndex, paymentHash }, chain, validator) {
  const [payment, utxos, redeemers] = await Promise.all([
    chain.get(`/txs/${paymentHash}`),
    chain.get(`/txs/${paymentHash}/utxos`),
    chain.get(`/txs/${paymentHash}/redeemers`),
  ]);
  if (payment.hash !== paymentHash || utxos.hash !== paymentHash ||
      payment.valid_contract !== true || !hashPattern.test(payment.block ?? "")) {
    throw new ReceiptError(422, "The payment is not a confirmed, valid contract transaction.");
  }

  const invoiceInput = utxos.inputs.find(input =>
    input.tx_hash === invoiceHash && input.output_index === invoiceIndex &&
    input.address === validator.address && !input.reference && !input.collateral);
  if (!invoiceInput?.inline_datum) {
    throw new ReceiptError(422, "The payment does not spend that SplitLedger invoice with an inline datum.");
  }

  const spend = redeemers.filter(redeemer =>
    redeemer.purpose === "spend" && redeemer.script_hash === validator.hash);
  if (spend.length !== 1 || !hashPattern.test(spend[0].redeemer_data_hash ?? "")) {
    throw new ReceiptError(422, "The payment must contain exactly one SplitLedger spending action.");
  }

  const redeemer = await chain.get(`/scripts/datum/${spend[0].redeemer_data_hash}/cbor`);
  if (!validator.isSettlement(redeemer.cbor)) {
    throw new ReceiptError(422, "The invoice was not consumed by a settlement action.");
  }

  const invoice = validator.decodeInvoice(invoiceInput.inline_datum);
  const deposit = lovelace(invoiceInput.amount);
  const outputs = utxos.outputs.filter(output => !output.collateral);
  const paymentTo = address => outputs.reduce(
    (sum, output) => output.address === address ? sum + lovelace(output.amount) : sum, 0n);
  const agencyReceived = paymentTo(invoice.agencyAddress);
  const collaboratorReceived = paymentTo(invoice.collaboratorAddress);
  if (deposit <= 0n || invoice.agencyPayout <= 0n || invoice.collaboratorPayout <= 0n ||
      invoice.agencyAddress === invoice.collaboratorAddress ||
      agencyReceived < deposit + invoice.agencyPayout || collaboratorReceived < invoice.collaboratorPayout) {
    throw new ReceiptError(422, "The transaction does not contain the payouts required by the invoice.");
  }

  const block = await chain.get(`/blocks/${payment.block}`);
  if (block.hash !== payment.block || !Number.isSafeInteger(block.time) ||
      block.time <= 0 || block.time > 8_640_000_000_000 ||
      !Number.isSafeInteger(block.confirmations) || block.confirmations < 0) {
    throw new ReceiptError(502, "Preprod did not provide valid confirmation evidence.");
  }

  return {
    network: "preprod",
    invoiceOutput: `${invoiceHash}#${invoiceIndex}`,
    paymentHash,
    recordedAt: new Date(block.time * 1000).toISOString(),
    confirmations: block.confirmations,
    agency: {
      address: invoice.agencyAddress,
      invoicedLovelace: String(invoice.agencyPayout),
      receivedLovelace: String(agencyReceived),
    },
    collaborator: {
      address: invoice.collaboratorAddress,
      invoicedLovelace: String(invoice.collaboratorPayout),
      receivedLovelace: String(collaboratorReceived),
    },
    depositLovelace: String(deposit),
  };
}
