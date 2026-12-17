import type {
  WorkflowInputs,
  ChainAction,
  ChainInput,
  WorkspaceSnapshot,
  WorkspaceCreated,
  WalletChallenge,
} from "./domain/workflow-types.ts";
import type { Iam } from "./services/iam.ts";
type Awaitable<T> = T | Promise<T>;
export type WorkflowPort = {
  create: (body: WorkflowInputs["create"]) => Awaitable<WorkspaceCreated>;
  view: (access: string) => Awaitable<WorkspaceSnapshot>;
  submit: (
    access: string,
    body: WorkflowInputs["payment"],
  ) => Awaitable<WorkspaceSnapshot>;
  walletChallenge: (
    access: string,
    body: { address: string },
  ) => Awaitable<WalletChallenge>;
  walletVerify: (
    access: string,
    body: WorkflowInputs["signature"],
  ) => Awaitable<WorkspaceSnapshot>;
  review: (
    access: string,
    id: string,
    body: WorkflowInputs["review"],
  ) => Awaitable<WorkspaceSnapshot>;
  signChallenge: (
    access: string,
    id: string,
    body: WorkflowInputs["version"],
  ) => Awaitable<WalletChallenge>;
  signRequest: (
    access: string,
    id: string,
    body: WorkflowInputs["sign"],
  ) => Awaitable<WorkspaceSnapshot>;
  chainAction: (
    access: string,
    id: string,
    action: ChainAction,
    body: ChainInput,
  ) => Awaitable<WorkspaceSnapshot>;
  capabilitiesInfo: () => {
    testnetConfigured: boolean;
    storage: string;
    workspaceTtlHours: number;
  };
  ready?: () => Awaitable<boolean>;
  iam?: Iam;
};
export type AppEnv = {
  Variables: { requestId: string; operation: string; access: string };
  Bindings: { incoming?: { socket?: { remoteAddress?: string } } };
};
