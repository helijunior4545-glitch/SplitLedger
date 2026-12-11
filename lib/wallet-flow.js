import { createPreprodReader, preprodProviderConfig, createPreprodMeshProvider, loadSettlementValidator, requireMesh } from "./preprod.js";
import { parseInvoiceOutput, ReceiptError, verifyReceipt } from "./receipt.js";

const deposit = 2_000_000n;
const maxLovelace = 45_000_000_000_000_000n;
const hex = /^[a-f0-9]+$/i;

function cbor(value, max) {
  return typeof value === "string" && value.length <= max &&
    value.length % 2 === 0 && hex.test(value);
}

function payout(value) {
  if (typeof value !== "string" || !/^\d{1,17}$/.test(value) ||
      BigInt(value) < 1_000_000n || BigInt(value) > maxLovelace) {
    throw new ReceiptError(400, "Each wallet payout must be at least 1 ADA.");
  }
  return BigInt(value);
}

async function readInvoice(reference, chain, validator, mesh) {
  const { invoiceHash, invoiceIndex } = parseInvoiceOutput(reference);
  const [source, transaction] = await Promise.all([
    chain.get(`/txs/${invoiceHash}/utxos`),
    chain.get(`/txs/${invoiceHash}`),
  ]);
  const output = source.outputs.find(candidate => candidate.output_index === invoiceIndex);
  if (source.hash !== invoiceHash || transaction.hash !== invoiceHash || transaction.valid_contract !== true ||
      !output?.inline_datum || output.address !== validator.address || output.collateral ||
      output.amount.length !== 1 || output.amount[0].unit !== "lovelace") {
    throw new ReceiptError(422, "This output is not a funded SplitLedger invoice.");
  }
  const terms = validator.decodeInvoice(output.inline_datum);
  const agencyKey = mesh.deserializeAddress(terms.agencyAddress).pubKeyHash;
  const agencySigned = agencyKey && source.inputs.some(input =>
    !input.collateral && !input.reference && input.address.startsWith("addr_test1") &&
    mesh.deserializeAddress(input.address).pubKeyHash === agencyKey);
  if (!agencySigned) throw new ReceiptError(422, "The agency did not fund this invoice.");
  return {
    invoiceHash,
    invoiceIndex,
    reference: `${invoiceHash}#${invoiceIndex}`,
    terms,
    deposit: BigInt(output.amount[0].quantity),
    paymentHash: output.consumed_by_tx,
  };
}

export async function inspectInvoice(reference, projectId, {signal}={}) {
  const chain = createPreprodReader(projectId,{signal});
  const validator = await loadSettlementValidator();
  const invoice = await readInvoice(reference, chain, validator, requireMesh("@meshsdk/core"));
  const { terms, paymentHash } = invoice;
  let evidence;
  if (paymentHash) {
    try {
      evidence = await verifyReceipt(invoice, chain, validator);
    } catch (error) {
      if (!(error instanceof ReceiptError) || error.status !== 422) throw error;
    }
  }
  return {
    reference: invoice.reference,
    consumedBy: paymentHash ?? null,
    state: evidence ? "verified" : paymentHash ? "closed" : "issued",
    agencyAddress: terms.agencyAddress,
    collaboratorAddress: terms.collaboratorAddress,
    agencyAmount: String(terms.agencyPayout),
    collaboratorAmount: String(terms.collaboratorPayout),
    evidence,
  };
}

async function confirmFunding(built, chain, invoiceReference) {
  const selected = [...built.inputs, ...(built.collateral?.inputs ?? [])];
  const checks = selected.filter(input => `${input.txHash}#${input.outputIndex}` !== invoiceReference);
  if (!checks.length || checks.length > 24) {
    throw new ReceiptError(422, "Use a funded Preprod wallet with a smaller set of inputs.");
  }
  const origins = new Map(await Promise.all([...new Set(checks.map(input => input.txHash))]
    .map(async hash => [hash, await chain.get(`/txs/${hash}/utxos`)])));
  if (checks.some(input => !origins.get(input.txHash).outputs.some(output =>
    output.output_index === input.outputIndex && output.address === input.address && !output.consumed_by_tx))) {
    throw new ReceiptError(422, "Wallet inputs are unavailable on Preprod. Check the wallet network and retry.");
  }
}

export async function buildWalletTransaction(action, data, projectId, dependencies = {}) {
  const config = preprodProviderConfig(projectId);
  if (!config) {
    throw new ReceiptError(503, "A Preprod provider credential is required for wallet transactions.");
  }
  const chain = dependencies.chain ?? createPreprodReader(projectId);
  const wallet = data?.wallet;
  if (!cbor(wallet?.changeAddress, 240) || !Array.isArray(wallet.utxos) ||
      !wallet.utxos.length || wallet.utxos.length > 128 || wallet.utxos.some(value => !cbor(value, 18000))) {
    throw new ReceiptError(400, "Connect a funded CIP-30 wallet on Preprod.");
  }

  const mesh = requireMesh("@meshsdk/core");
  const codec = requireMesh("@meshsdk/core-cst");
  const script = await loadSettlementValidator();
  const changeAddress = codec.Address.fromString(wallet.changeAddress)?.toBech32();
  if (!changeAddress?.startsWith("addr_test1") || !mesh.deserializeAddress(changeAddress).pubKeyHash) {
    throw new ReceiptError(400, "Use a Preprod payment wallet.");
  }

  const provider = dependencies.provider ?? createPreprodMeshProvider(projectId);
  const builder = new mesh.TxBuilder({ network: "preprod", provider, ...dependencies.builderOptions });
  const payer = { changeAddress, utxos: wallet.utxos };
  let parts;
  let invoiceReference;
  if (action === "issue") {
    const agencyAmount = payout(data.agencyAmount);
    const collaboratorAmount = payout(data.collaboratorAmount);
    if (agencyAmount + collaboratorAmount > maxLovelace) {
      throw new ReceiptError(400, "The combined payout is above the supported limit.");
    }
    const collaborator = typeof data.collaboratorAddress === "string" && data.collaboratorAddress.startsWith("addr_test1")
      ? codec.Address.fromString(data.collaboratorAddress)?.toBech32() : undefined;
    const funding = wallet.utxos.map(mesh.toUtxo).find(utxo =>
      utxo.address.startsWith("addr_test1") && mesh.deserializeAddress(utxo.address).pubKeyHash &&
      (!dependencies.requiredAgencyAddress || utxo.address === dependencies.requiredAgencyAddress));
    if (dependencies.requiredAgencyAddress && !funding) throw new ReceiptError(422,"The wallet must contain a funding UTxO at the verified agency address.");
    if (!funding || !collaborator || funding.address === collaborator) {
      throw new ReceiptError(400, "Enter a distinct Cardano testnet address for the collaborator.");
    }
    const asDatumAddress = address => {
      const keys = mesh.deserializeAddress(address);
      const factory = keys.pubKeyHash ? mesh.mPubKeyAddress : mesh.mScriptAddress;
      const credential = keys.pubKeyHash || keys.scriptHash;
      const stake = keys.stakeCredentialHash || keys.stakeScriptCredentialHash || undefined;
      const datum = factory(credential, stake, Boolean(keys.stakeScriptCredentialHash));
      const encoded = mesh.serializeData(datum, "Mesh");
      if (mesh.serializeAddressObj(mesh.deserializeDatum(encoded), 0) !== address) {
        throw new ReceiptError(400, "Use a Cardano base or enterprise payment address.");
      }
      return datum;
    };
    const datum = mesh.mConStr0([asDatumAddress(funding.address), asDatumAddress(collaborator), agencyAmount, collaboratorAmount]);
    parts = [
      mesh.spend.pubKey({ utxo: funding }),
      mesh.output({ address: script.address, value: { lovelace: deposit }, datum: { type: "inline", data: datum }, label: "invoice" }),
    ];
  } else {
    const invoice = await readInvoice(data.invoiceOutput, chain, script, mesh);
    if (invoice.paymentHash) throw new ReceiptError(409, "This invoice is already closed on Preprod.");
    invoiceReference = invoice.reference;
    const { terms } = invoice;
    const [utxo] = await provider.fetchUTxOs(invoice.invoiceHash, invoice.invoiceIndex);
    if (!utxo || utxo.input.txHash !== invoice.invoiceHash ||
        utxo.input.outputIndex !== invoice.invoiceIndex || utxo.output.address !== script.address) {
      throw new ReceiptError(422, "The invoice output is unavailable.");
    }
    parts = [
      mesh.spend.plutus({ utxo, script: { code: script.code, version: "V3" }, redeemer: { data: mesh.mConStr0([]) } }),
      mesh.output({ address: terms.agencyAddress, value: { lovelace: terms.agencyPayout + invoice.deposit } }),
      mesh.output({ address: terms.collaboratorAddress, value: { lovelace: terms.collaboratorPayout } }),
    ];
  }
  const built = await builder.build(parts, { payer });
  await confirmFunding(built, chain, invoiceReference);
  if (action === "issue") {
    const output = built.outputs.find(candidate => candidate.label === "invoice");
    if (!output) throw new Error("Missing invoice output");
    invoiceReference = `${built.txHash}#${output.outputIndex}`;
  }
  return { tx: built.tx, txHash: built.txHash, invoiceReference, feeLovelace: String(built.fee) };
}

export async function assembleWalletTransaction({ tx, witness } = {}) {
  if (!cbor(tx, 32768) || !cbor(witness, 32768)) {
    throw new ReceiptError(400, "The wallet returned an invalid transaction or signature.");
  }
  const mesh = requireMesh("@meshsdk/core");
  const signed = await mesh.addWitnesses(tx, witness);
  if (mesh.resolveTxHash(signed) !== mesh.resolveTxHash(tx)) {
    throw new ReceiptError(422, "The wallet changed the transaction body.");
  }
  return { tx: signed };
}
