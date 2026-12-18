import { createWorkflow } from "../domain/workflow.ts";
import { createChain } from "../../chain.mjs";
import { createPersistentWorkflow, workflowPool } from "./persistence.ts";
import type { Config } from "../config/env.ts";
import type { WorkflowPort } from "../types.ts";
import { createIam } from "./iam.ts";
import type { ChainPort } from "../domain/workflow-types.ts";

// The legacy JS SDK adapter remains isolated at a single typed boundary.
export async function openWorkflow(config: Config): Promise<WorkflowPort> {
  const chain = config.SPLITLEDGER_TESTNET_GUARD
    ? (createChain(config.SPLITLEDGER_TESTNET_GUARD) as ChainPort)
    : null;
  const url = config.SPLITLEDGER_WORKFLOW_DATABASE_URL;
  if (!url) return createWorkflow();
  const pool = workflowPool(url);
  const workflow = await createPersistentWorkflow({ pool, chain });
  if (!config.SPLITLEDGER_IAM_ENABLED) return workflow;
  if (!config.SPLITLEDGER_IAM_ORIGIN) throw Error("IAM origin required.");
  const pilot =
    config.SPLITLEDGER_IAM_TESTNET_GUARD &&
    config.SPLITLEDGER_IAM_TESTNET_ORGANIZATION
      ? {
          organizationId: config.SPLITLEDGER_IAM_TESTNET_ORGANIZATION,
          chain: createChain(config.SPLITLEDGER_IAM_TESTNET_GUARD) as ChainPort,
        }
      : undefined;
  const iam = await createIam({
    pool,
    origin: config.SPLITLEDGER_IAM_ORIGIN,
    pilot,
  });
  return { ...workflow, iam };
}
