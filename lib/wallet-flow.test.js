import assert from "node:assert/strict";
import { test } from "node:test";
import { loadSettlementValidator, requireMesh, createPreprodMeshProvider } from "./preprod.js";
import { buildWalletTransaction } from "./wallet-flow.js";

const mesh = requireMesh("@meshsdk/core");
const codec = requireMesh("@meshsdk/core-cst");
const address = key => codec.Address.fromString("60" + key.repeat(28)).toBech32();
const agency = address("01");
const collaborator = address("02");
const customer = address("03");

function funding(tag, addr, quantity) {
  return {
    input: { txHash: tag.repeat(32), outputIndex: 0 },
    output: { address: addr, amount: [{ unit: "lovelace", quantity }] },
  };
}

function wallet(key, utxos) {
  return {
    changeAddress: "60" + key.repeat(28),
    utxos: utxos.map(utxo => codec.toTxUnspentOutput(utxo).toCbor()),
  };
}

function observedOutput(address, amount, fields = {}) {
  return { address, amount, output_index: 0, consumed_by_tx: null, ...fields };
}

test("builds issuance and locally evaluates settlement against the compiled SplitLedger validator", async () => {
  const agencyFunding = funding("aa", agency, "50000000");
  const customerFunding = [funding("bb", customer, "50000000"), funding("cc", customer, "10000000")];
  const responses = new Map([agencyFunding, ...customerFunding].map(utxo => [
    `/txs/${utxo.input.txHash}/utxos`,
    { outputs: [observedOutput(utxo.output.address, utxo.output.amount)] },
  ]));
  const chain = { get: async path => {
    assert.ok(responses.has(path), `Missing provider fixture: ${path}`);
    return responses.get(path);
  } };
  let invoiceUtxo;
  const provider = { fetchUTxOs: async () => [invoiceUtxo] };
  const builderOptions = {
    params: mesh.DEFAULT_PROTOCOL_PARAMETERS,
    costModels: ["V1", "V2", "V3"].map(version => mesh[`DEFAULT_${version}_COST_MODEL_LIST`]),
  };
  const dependencies = { chain, provider, builderOptions };
  await assert.rejects(buildWalletTransaction("issue", { wallet:wallet("01",[agencyFunding]),agencyAmount:"5000000",collaboratorAmount:"3000000",collaboratorAddress:collaborator },"preprod-fixture",{...dependencies,requiredAgencyAddress:customer}),/verified agency address/);
  const issued = await buildWalletTransaction("issue", {
    wallet: wallet("01", [agencyFunding]),
    agencyAmount: "5000000",
    collaboratorAmount: "3000000",
    collaboratorAddress: collaborator,
  }, "preprod-fixture", {...dependencies,requiredAgencyAddress:agency});
  assert.equal(mesh.resolveTxHash(issued.tx), issued.txHash);
  const validator = await loadSettlementValidator();
  const [, index] = issued.invoiceReference.split("#");
  const issuedCbor = codec.deserializeTx(issued.tx).body().outputs()[Number(index)];
  assert.equal(issuedCbor.address().toBech32(), validator.address);
  const inline = issuedCbor.datum().asInlineData().toCbor();
  assert.deepEqual(validator.decodeInvoice(inline), {
    agencyAddress: agency, collaboratorAddress: collaborator, agencyPayout: 5_000_000n, collaboratorPayout: 3_000_000n,
  });
  invoiceUtxo = {
    input: { txHash: issued.txHash, outputIndex: Number(index) },
    output: {
      address: validator.address,
      amount: [{ unit: "lovelace", quantity: String(issuedCbor.amount().coin()) }],
      plutusData: inline,
    },
  };
  const observed = observedOutput(validator.address, invoiceUtxo.output.amount, { inline_datum: inline, output_index: Number(index) });
  responses.set(`/txs/${issued.txHash}`, { hash: issued.txHash, valid_contract: true });
  responses.set(`/txs/${issued.txHash}/utxos`, {
    hash: issued.txHash, inputs: [{ address: agency }], outputs: [observed],
  });

  const request = { wallet: wallet("03", customerFunding), invoiceOutput: issued.invoiceReference };
  const settled = await buildWalletTransaction("pay", request, "preprod-fixture", dependencies);
  const transaction = codec.deserializeTx(settled.tx);
  assert.ok(transaction.body().inputs().values().some(input => input.transactionId() === issued.txHash));
  const amounts = new Map(transaction.body().outputs().map(output => [output.address().toBech32(), output.amount().coin()]));
  assert.equal(amounts.get(agency), 5_000_000n + issuedCbor.amount().coin());
  assert.equal(amounts.get(collaborator), 3_000_000n);
  observed.consumed_by_tx = settled.txHash;
  await assert.rejects(buildWalletTransaction("pay", request, "preprod-fixture", dependencies), /already closed/);
});


test("pinned MeshJS uses native fetch with a fixed Demeter hostname and header authentication", async () => {
  const requests = [];
  const projectId = "blockfrost-fixture";
  const protocol = {
    epoch: 330, coins_per_utxo_word: "4310", coins_per_utxo_size: "4310",
    collateral_percent: 150, decentralisation_param: 0, key_deposit: "2000000",
    max_block_ex_mem: "62000000", max_block_ex_steps: "20000000000",
    max_block_header_size: 1100, max_block_size: 90112, max_collateral_inputs: 3,
    max_tx_ex_mem: "14000000", max_tx_ex_steps: "10000000000",
    max_tx_size: 16384, max_val_size: "5000", min_fee_a: 44, min_fee_b: 155381,
    min_pool_cost: "170000000", pool_deposit: "500000000", price_mem: 0.0577, price_step: 0.0000721,
    cost_models_raw: { PlutusV1: [1], PlutusV2: [2], PlutusV3: [3] },
  };
  const hash = "ab".repeat(32);
  const provider = createPreprodMeshProvider(projectId, {
    provider: "demeter", fetcher: async (url, options) => {
      requests.push({ url, options });
      assert.equal(options.headers.project_id, projectId);
      assert.equal(options.redirect, "error");
      assert.equal(new URL(url).hostname, "cardano-preprod.blockfrost-m1.dmtr.host");
      assert.ok(!url.includes(projectId));
      const path = new URL(url).pathname;
      if (path === "/epochs/latest/parameters") return Response.json(protocol);
      if (path === "/txs/" + hash + "/utxos") return Response.json({
        hash, outputs: [{ address: agency, amount: [{unit: "lovelace", quantity: "2000000"}],
          output_index: 0, data_hash: null, inline_datum: null, reference_script_hash: null }],
      });
      if (path === "/utils/txs/evaluate/utxos") {
        assert.equal(options.method, "POST");
        assert.equal(JSON.parse(options.body).cbor, "00");
        return Response.json({result:{EvaluationResult:{"spend:0":{memory:100,steps:200}}}});
      }
      return new Response(null, {status: 404});
    },
  });
  const parameters = await provider.fetchProtocolParameters();
  assert.equal(Number(parameters.minFeeA), 44);
  assert.equal(Number(parameters.minFeeB), 155381);
  const utxos = await provider.fetchUTxOs(hash, 0);
  assert.equal(utxos[0].input.txHash, hash);
  assert.equal(utxos[0].output.address, agency);
  if (typeof provider.fetchCostModels === "function")
    assert.deepEqual(await provider.fetchCostModels(), [[1],[2],[3]]);
  const evaluation = await provider.evaluateTx("00");
  assert.equal(evaluation[0].budget.mem, 100);
  assert.equal(evaluation[0].budget.steps, 200);
  const count = requests.length;
  await assert.rejects(provider.submitTx("00"), /Only the connected wallet/);
  await assert.rejects(provider.get("https://example.com/"), /Preprod provider/);
  assert.equal(requests.length, count);
  await assert.rejects(provider.fetchUTxOs("cd".repeat(32)), /Preprod provider/);
  const unavailable = createPreprodMeshProvider(projectId, {
    provider: "demeter", fetcher: async () => { throw new Error(projectId); },
  });
  await assert.rejects(unavailable.fetchProtocolParameters(), error =>
    error.status === 502 && !error.message.includes(projectId));
});

test("hosted Blockfrost keeps the Preprod API prefix and never places its key in the URL", async () => {
  const provider = createPreprodMeshProvider("preprod-fixture", {
    provider: "blockfrost",
    fetcher: async (url, options) => {
      assert.equal(url, "https://cardano-preprod.blockfrost.io/api/v0/epochs/latest/parameters");
      assert.equal(options.headers.project_id, "preprod-fixture");
      return new Response(null, {status: 503});
    },
  });
  await assert.rejects(provider.fetchProtocolParameters(), /Preprod provider/);
});
