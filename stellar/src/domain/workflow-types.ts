import type { PaymentPolicy, PolicyPreview, Observation } from "./policy.ts";

export type Role = "requester" | "reviewer";
export type Mode = "simulation" | "testnet";
export type RequestStatus =
  | "blocked"
  | "pending_review"
  | "ready_for_signing"
  | "rejected"
  | "signed_offchain"
  | "settled_testnet";
export type WalletChallenge = {
  challengeId: string;
  expiresAt: string;
  address: string;
  message: string;
  version?: number;
};
export type WalletProof = WalletChallenge & {
  signature: string;
  verifiedAt: string;
};
export type Wallets = Record<
  Role,
  { address: string; proof: WalletProof } | null
>;
export type ChainAction = "prepare" | "approve" | "submit" | "reconcile";
export type ChainState =
  | "reviewer_required"
  | "treasury_required"
  | "submission_unknown"
  | "submitted"
  | "confirmed"
  | "failed";
export type ChainRecord = {
  state: ChainState;
  intent: {
    reference: string;
    recipient: string;
    asset: string;
    amount: string;
    nonce: string;
    valid_until: number;
  };
  unsignedXdr: string;
  fee: string;
  reviewerPreimage: string | null;
  expiresAt: string;
  transactionHash?: string;
  envelopeDigest?: string;
  ledger?: number;
  receipt?: {
    reference: string;
    recipient: string;
    asset: string;
    amount: string;
    nonce: string;
    treasury: string;
    reviewed: boolean;
    ledger: number;
    treasury_after: string;
  };
};
export type ChainResult = Pick<ChainRecord, "ledger" | "receipt"> & {
  state: "confirmed" | "failed";
};
export type AuditEvent = {
  sequence: number;
  requestId: string;
  actorRole: Role;
  action: string;
  previousStatus: RequestStatus | null;
  status: RequestStatus;
  version: number;
  policyDigest: string;
  timestamp: string;
  note: string;
  previousDigest: string | null;
  proofDigest?: string;
  digest: string;
};
export type PaymentRequest = {
  id: string;
  version: number;
  status: RequestStatus;
  preview: PolicyPreview;
  createdAt: string;
  events: AuditEvent[];
  requiredSigners: Role[];
  walletSignatures: Partial<Record<Role, WalletProof>>;
  chain?: ChainRecord;
};
export type Workspace = {
  id: string;
  mode: Mode;
  policy: PaymentPolicy;
  initialBalance: string;
  expiresAt: number;
  requests: Map<string, PaymentRequest>;
  references: Set<string>;
  wallets: Wallets;
  challenges: Map<string, WalletChallenge>;
  keys: [string, string];
};
export type StoredWorkspace = Omit<
  Workspace,
  "requests" | "references" | "challenges"
> & {
  schema: "splitledger.workflow-storage.v1";
  requests: [string, PaymentRequest][];
  references: string[];
  challenges: [string, WalletChallenge][];
};
export type WorkspaceSnapshot = {
  schema: "splitledger.workflow.v1";
  mode: Mode;
  executionEnabled: boolean;
  identity: { workspaceId: string; role: Role };
  expiresAt: string;
  wallets: Wallets;
  policy: PaymentPolicy;
  initialBalance: string;
  availableBalance: string;
  requests: PaymentRequest[];
  storage?: "postgresql";
};
export type WorkspaceCreated = {
  requesterCode: string;
  reviewerCode: string;
  workspace: WorkspaceSnapshot;
};
export type VersionInput = { expectedVersion: number };
export type SignatureInput = { challengeId: string; signature: string };
export type ChainInput = VersionInput & {
  signature?: string;
  signedXdr?: string;
};
export type ReviewInput = VersionInput & {
  decision: "approve" | "reject";
  note?: string;
};
export type ChainPort = {
  policy: PaymentPolicy;
  initialBalance: string;
  prepare(r: PaymentRequest, wallets: Wallets): Promise<ChainRecord>;
  approve(c: ChainRecord, signature: string): Promise<ChainRecord>;
  verifyEnvelope(
    c: ChainRecord,
    signed: string,
  ): { hash: string; envelopeDigest: string };
  broadcast(c: ChainRecord, signed: string): Promise<void>;
  reconcile(c: ChainRecord): Promise<ChainResult | null>;
};
export type WorkflowOptions = {
  now?: () => number;
  ttlMs?: number;
  maxWorkspaces?: number;
  maxRequests?: number;
  chain?: ChainPort | null;
};
export type WorkflowInputs = {
  create: { mode?: Mode };
  payment: Observation;
  review: ReviewInput;
  signature: SignatureInput;
  version: VersionInput;
  sign: VersionInput & SignatureInput;
  chain: ChainInput;
};
