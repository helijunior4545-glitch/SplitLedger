import { createWorkflow } from "../domain/workflow.ts";
import { createChain } from "../../chain.mjs";
import { createPersistentWorkflow, workflowPool } from "./persistence.ts";
import type { Config } from "../config/env.ts";
import type { WorkflowPort } from "../types.ts";
import type { ChainPort } from "../domain/workflow-types.ts";

// The legacy JS SDK adapter remains isolated at a single typed boundary.
export async function openWorkflow(config: Config): Promise<WorkflowPort> {
  const chain = config.SPLITLEDGER_TESTNET_GUARD
    ? (createChain(config.SPLITLEDGER_TESTNET_GUARD) as ChainPort)
    : null;
  const url = config.SPLITLEDGER_WORKFLOW_DATABASE_URL;
  return url
    ? await createPersistentWorkflow({ pool: workflowPool(url), chain })
    : createWorkflow();
}
