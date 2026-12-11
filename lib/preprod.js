import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { ReceiptError } from "./receipt.js";

export const requireMesh = createRequire(new URL("../off-chain/package.json", import.meta.url));
const blockfrostEndpoint = "https://cardano-preprod.blockfrost.io/api/v0";
const demeterHost = "cardano-preprod.blockfrost-m1.dmtr.host";

export function preprodProviderConfig(projectId, provider = process.env.BLOCKFROST_PROVIDER || "blockfrost") {
  if (typeof projectId !== "string") return null;
  if (provider === "demeter" && /^blockfrost[a-z0-9-]{1,53}$/i.test(projectId) && !projectId.endsWith("-")) {
    return { endpoint: `https://${demeterHost}`, meshArgument: `https://${projectId}.${demeterHost}` };
  }
  if (provider === "blockfrost" && /^preprod[A-Za-z0-9-]+$/.test(projectId)) {
    return { endpoint: blockfrostEndpoint, meshArgument: projectId };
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
