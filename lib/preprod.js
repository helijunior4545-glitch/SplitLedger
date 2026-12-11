import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { ReceiptError } from "./receipt.js";

export const requireMesh = createRequire(new URL("../off-chain/package.json", import.meta.url));
const blockfrostEndpoint = "https://cardano-preprod.blockfrost.io/api/v0";
const demeterHost = "cardano-preprod.blockfrost-m1.dmtr.host";

export function preprodProviderConfig(projectId, provider = process.env.BLOCKFROST_PROVIDER || "blockfrost") {
  if (typeof projectId !== "string") return null;
  if (provider === "demeter" && /^blockfrost[a-z0-9-]{1,53}$/i.test(projectId) && !projectId.endsWith("-")) {
    return { endpoint: `https://${demeterHost}` };
  }
  if (provider === "blockfrost" && /^preprod[A-Za-z0-9-]+$/.test(projectId)) {
    return { endpoint: blockfrostEndpoint };
  }
  return null;
}
const blueprintFile = new URL("../blueprint/plutus.json", import.meta.url);

export function createPreprodReader(projectId,{signal}={}) {
  const config = preprodProviderConfig(projectId);
  if (!config) {
    throw new ReceiptError(503, "Preprod verification is not configured on this server.");
  }
  return {
    async get(path) {
      let response;
      try {
        response = await fetch(config.endpoint + path, {
          headers: { project_id: projectId },
          signal: signal ? AbortSignal.any([signal,AbortSignal.timeout(8_000)]) : AbortSignal.timeout(8_000),
          redirect: "error",
        });
      } catch {
        throw new ReceiptError(502, "Could not reach the Preprod provider.");
      }
      if (response.status === 404) {
        throw new ReceiptError(404, "The required transaction or script data was not found on Preprod.");
      }
      if (!response.ok) {
        throw new ReceiptError(502, "The Preprod provider could not verify this payment.");
      }
      return response.json();
    },
  };
}

// Keep Mesh's pinned Blockfrost conversions, but use the same native Node
// transport as the verified reader. Never install a global XMLHttpRequest
// shim or put a provider credential in a URL or Axios configuration.
export function createPreprodMeshProvider(projectId, {
  provider: providerName = process.env.BLOCKFROST_PROVIDER || "blockfrost",
  fetcher = globalThis.fetch,
} = {}) {
  const config = preprodProviderConfig(projectId, providerName);
  if (!config) throw new ReceiptError(503, "A Preprod provider credential is required for wallet transactions.");
  const mesh = requireMesh("@meshsdk/core");
  const provider = new mesh.BlockfrostProvider(config.endpoint);
  const client = provider._axiosInstance;
  // This internal seam belongs to the pinned provider package. The OCI
  // integration test exercises the actual instance on both architectures.
  if (!client || !client.defaults || typeof client.get !== "function" || typeof client.post !== "function")
    throw new ReceiptError(503, "The installed MeshJS transport is incompatible.");

  client.defaults.adapter = async request => {
    const method = String(request.method || "get").toUpperCase();
    const path = typeof request.url === "string" ? request.url.replace(/^\//, "") : "";
    // Reject absolute URLs, traversal, encoded paths, fragments and any
    // request that could submit a transaction. Wallets alone submit.
    if (!/^[A-Za-z0-9_/-]+(?:\?[A-Za-z0-9_=&%-]+)?$/.test(path)
        || path.startsWith("/") || path.split("?")[0].split("/").some(part => !part)
        || request.params != null
        || (method !== "GET" && !(method === "POST" && path === "utils/txs/evaluate/utxos")))
      throw new ReceiptError(502, "Unsupported Preprod provider request.");
    const headers = { project_id: projectId, Accept: "application/json" };
    const options = { method, headers, redirect: "error", signal: AbortSignal.timeout(20_000) };
    if (method === "POST") {
      if (typeof request.data !== "string" || request.data.length > 2_000_000)
        throw new ReceiptError(502, "Invalid Preprod evaluation request.");
      headers["Content-Type"] = "application/json";
      options.body = request.data;
    }
    let response, data;
    try {
      response = await fetcher(config.endpoint + "/" + path, options);
      // Do not forward arbitrary provider error bodies into SDK exceptions.
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error("provider_http");
      }
      data = await response.json();
    } catch {
      throw new ReceiptError(502, "The Preprod provider could not complete the wallet request.");
    }
    return { data, status: response.status, statusText: "", headers: {}, config: request };
  };

  // The pinned SDK's error parser can itself throw (e.g. XMLHttpRequest on
  // Node). Keep all provider errors bounded and free of request credentials.
  for (const method of ["fetchProtocolParameters", "fetchCostModels", "fetchUTxOs",
    "fetchAddressUTxOs", "fetchTxInfo", "fetchBlockInfo", "fetchLatestBlock",
    "fetchAssetMetadata", "evaluateTx", "get"]) {
    if (typeof provider[method] !== "function") continue;
    const original = provider[method].bind(provider);
    provider[method] = async (...args) => {
      try { return await original(...args); }
      catch { throw new ReceiptError(502, "The Preprod provider could not complete the wallet request."); }
    };
  }
  // Prevent accidental server-side submission even if future callers try.
  provider.submitTx = async () => {
    throw new ReceiptError(403, "Only the connected wallet may submit transactions.");
  };
  return provider;
}

export async function loadSettlementValidator() {
  let mesh;
  let script;
  try {
    mesh = requireMesh("@meshsdk/core");
    const blueprint = JSON.parse(await readFile(blueprintFile, "utf8"));
    script = blueprint.validators.find(validator => validator.title === "settlement.settlement.spend");
  } catch {
    throw new ReceiptError(503, "Build the settlement blueprint and MeshJS dependencies before verifying receipts.");
  }
  if (!script) {
    throw new ReceiptError(503, "The build does not contain the SplitLedger settlement validator.");
  }
  const code = mesh.applyCborEncoding(script.compiledCode);
  if (mesh.resolveScriptHash(code, "V3") !== script.hash) {
    throw new ReceiptError(503, "The settlement blueprint could not be verified.");
  }
  return {
    hash: script.hash,
    code,
    address: mesh.serializePlutusScript({ code, version: "V3" }).address,
    isSettlement(cbor) {
      const action = mesh.deserializeDatum(cbor);
      return action.constructor === 0n && action.fields?.length === 0;
    },
    decodeInvoice(cbor) {
      const datum = mesh.deserializeDatum(cbor);
      if (datum.constructor !== 0n || datum.fields?.length !== 4) {
        throw new ReceiptError(422, "The invoice datum does not match the settlement schema.");
      }
      const [agency, collaborator, agencyAmount, collaboratorAmount] = datum.fields;
      return {
        agencyAddress: mesh.serializeAddressObj(agency, 0),
        collaboratorAddress: mesh.serializeAddressObj(collaborator, 0),
        agencyPayout: BigInt(agencyAmount.int),
        collaboratorPayout: BigInt(collaboratorAmount.int),
      };
    },
  };
}
