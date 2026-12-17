import { createWorkflow } from "../../workflow.mjs";
import { createChain } from "../../chain.mjs";
import { createPersistentWorkflow, workflowPool } from "../../persistence.mjs";
import type { Config } from "../config/env.ts";
import type { WorkflowPort } from "../types.ts";
// Legacy JS engine is kept behind this typed HTTP port; migrate implementation incrementally.
export async function openWorkflow(config: Config): Promise<WorkflowPort> {
  const chain = config.SPLITLEDGER_TESTNET_GUARD
    ? createChain(config.SPLITLEDGER_TESTNET_GUARD)
    : null;
  const url = config.SPLITLEDGER_WORKFLOW_DATABASE_URL;
  const openPersistent = createPersistentWorkflow as unknown as (options: {
    pool: ReturnType<typeof workflowPool>;
    chain: ReturnType<typeof createChain> | null;
  }) => Promise<unknown>;
  const implementation: unknown = url
    ? await openPersistent({ pool: workflowPool(url), chain })
    : createWorkflow();
  if (!implementation || typeof implementation !== "object")
    throw Error("Invalid workflow service.");
  const methods = [
    "create",
    "view",
    "submit",
    "walletChallenge",
    "walletVerify",
    "review",
    "signChallenge",
    "signRequest",
    "chainAction",
    "capabilitiesInfo",
  ];
  for (const method of methods)
    if (
      typeof (implementation as Record<string, unknown>)[method] !== "function"
    )
      throw Error("Incomplete workflow service: " + method);
  return implementation as WorkflowPort;
}
