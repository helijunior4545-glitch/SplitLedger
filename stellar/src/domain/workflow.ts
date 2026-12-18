import { createHash, randomBytes, randomUUID } from "node:crypto";
import { amount, evaluate, POLICY, units } from "./policy.ts";

import { isStellarAddress, verifySep53 } from "./wallet.ts";

import type {
  Role,
  RequestStatus,
  Workspace,
  StoredWorkspace,
  WorkspaceSnapshot,
  WorkspaceCreated,
  PaymentRequest,
  WorkflowOptions,
  WorkflowInputs,
  ChainAction,
  ChainInput,
} from "./workflow-types.ts";
import { decodeStoredWorkspace } from "./workspace-codec.ts";
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const token = () => "slw_" + randomBytes(32).toString("hex");
const INITIAL_BALANCE = "18000.0000000";
const RESERVED = new Set<RequestStatus>([
  "pending_review",
  "ready_for_signing",
  "signed_offchain",
  "settled_testnet",
]);
export class WorkflowError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
function fail(status: number, message: string): never {
  throw new WorkflowError(status, message);
}
function shape(body: unknown, required: string[], optional: string[] = []) {
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    required.some((k) => !Object.hasOwn(body, k)) ||
    Object.keys(body).some((k) => ![...required, ...optional].includes(k))
  )
    fail(400, "Invalid workflow request fields.");
}
const copy = <T>(value: T): T => structuredClone(value);
function appendEvent(
  request: PaymentRequest,
  role: Role,
  action: string,
  previousStatus: RequestStatus | null,
  timestamp: string,
  note = "",
  proofDigest: string | null = null,
) {
  const event = {
    sequence: request.events.length + 1,
    requestId: request.id,
    actorRole: role,
    action,
    previousStatus,
    status: request.status,
    version: request.version,
    policyDigest: request.preview.evidenceDigest,
    timestamp,
    note,
    previousDigest: request.events.at(-1)?.digest ?? null,
    ...(proofDigest ? { proofDigest } : {}),
  };
  request.events.push({ ...event, digest: hash(JSON.stringify(event)) });
}

/**
 * Bounded, ephemeral capability-scoped demo. Off-chain wallet proofs only. No mainnet, database or
 * payment execution. The roles are distinct bearer capabilities, not verified people.
 */
export function createWorkflow({
  now = Date.now,
  ttlMs = 2 * 60 * 60 * 1000,
  maxWorkspaces = 64,
  maxRequests = 50,
  chain = null,
}: WorkflowOptions = {}) {
  const workspaces = new Map<string, Workspace>(),
    capabilities = new Map<string, { workspaceId: string; role: Role }>();
  const timestamp = () => new Date(now()).toISOString();
  function prune() {
    for (const [id, w] of workspaces) {
      if (w.expiresAt <= now()) {
        for (const key of w.keys) capabilities.delete(key);
        workspaces.delete(id);
      }
    }
  }
  function authorize(access: string, role?: Role) {
    prune();
    if (typeof access !== "string" || !/^slw_[a-f0-9]{64}$/.test(access))
      fail(401, "Workspace access code required.");
    const identity = capabilities.get(hash(access));
    if (!identity) fail(401, "Invalid or expired workspace access code.");
    if (role && identity.role !== role)
      fail(403, "This operation requires the " + role + " role.");
    const w = workspaces.get(identity.workspaceId);
    if (!w) fail(401, "Invalid or expired workspace access code.");
    return { role: identity.role, w };
  }
  function available(w: Workspace) {
    return (
      units(w.initialBalance) -
      [...w.requests.values()].reduce(
        (sum, r) =>
          sum + (RESERVED.has(r.status) ? units(r.preview.intent.amount) : 0n),
        0n,
      )
    );
  }
  function chainMatches(w: Workspace) {
    return Boolean(
      chain && JSON.stringify(w.policy) === JSON.stringify(chain.policy),
    );
  }
  function snapshot(w: Workspace, role: Role): WorkspaceSnapshot {
    const requests = [...w.requests.values()].reverse();
    return copy({
      schema: "splitledger.workflow.v1",
      mode: w.mode,
      executionEnabled: w.mode === "testnet" && chainMatches(w),
      identity: { workspaceId: w.id, role },
      expiresAt: new Date(w.expiresAt).toISOString(),
      wallets: w.wallets,
      policy: w.policy,
      initialBalance: w.initialBalance,
      availableBalance: amount(available(w)),
      requests,
    });
  }
  function create(body: WorkflowInputs["create"]): WorkspaceCreated {
    shape(body, [], ["mode"]);
    const mode = body.mode ?? "simulation";
    if (!["simulation", "testnet"].includes(mode))
      fail(400, "Unknown workflow mode.");
    if (mode === "testnet" && !chain)
      fail(503, "Testnet guard not configured.");
    prune();
    if (workspaces.size >= maxWorkspaces)
      fail(
        503,
        "Demo workspace capacity reached. Try again after existing workspaces expire.",
      );
    const id = randomUUID(),
      requesterCode = token(),
      reviewerCode = token();
    const keys: [string, string] = [hash(requesterCode), hash(reviewerCode)];
    const w: Workspace = {
      id,
      mode,
      policy: mode === "testnet" && chain ? chain.policy : POLICY,
      initialBalance:
        mode === "testnet" && chain ? chain.initialBalance : INITIAL_BALANCE,
      expiresAt: now() + ttlMs,
      requests: new Map(),
      references: new Set(),
      wallets: { requester: null, reviewer: null },
      challenges: new Map(),
      keys,
    };
    workspaces.set(id, w);
    capabilities.set(keys[0], { workspaceId: id, role: "requester" });
    capabilities.set(keys[1], { workspaceId: id, role: "reviewer" });
    // Only this creation response discloses codes. Never placed in snapshots.
    return { requesterCode, reviewerCode, workspace: snapshot(w, "requester") };
  }
  function view(access: string) {
    const { w, role } = authorize(access);
    return snapshot(w, role);
  }
  function submit(access: string, body: WorkflowInputs["payment"]) {
    const { w, role } = authorize(access, "requester");
    shape(body, ["reference", "recipient", "asset", "amount"]);
    if (w.requests.size >= maxRequests)
      fail(409, "Workspace request limit reached.");
    let preview;
    try {
      preview = evaluate({ ...body, balance: amount(available(w)) }, w.policy);
    } catch (error) {
      fail(
        400,
        error instanceof Error ? error.message : "Invalid payment request.",
      );
    }
    const reference = preview.intent.reference.toUpperCase();
    if (w.references.has(reference))
      fail(409, "Payment reference already exists.");
    const status: RequestStatus = (
      {
        blocked: "blocked",
        eligible: "ready_for_signing",
        review_required: "pending_review",
      } as const
    )[preview.decision];
    const r: PaymentRequest = {
      id: randomUUID(),
      version: 1,
      status,
      preview,
      createdAt: timestamp(),
      events: [],
      requiredSigners:
        preview.decision === "review_required"
          ? ["requester", "reviewer"]
          : ["requester"],
      walletSignatures: {},
    };
    appendEvent(r, role, "submitted", null, r.createdAt);
    w.requests.set(r.id, r);
    w.references.add(reference);
    return snapshot(w, role);
  }
  function review(access: string, id: string, body: WorkflowInputs["review"]) {
    const { w, role } = authorize(access, "reviewer");
    shape(body, ["decision", "expectedVersion"], ["note"]);
    if (
      !["approve", "reject"].includes(body.decision) ||
      !Number.isSafeInteger(body.expectedVersion) ||
      body.expectedVersion < 1 ||
      (Object.hasOwn(body, "note") &&
        (typeof body.note !== "string" || body.note.length > 160))
    )
      fail(400, "Invalid decision, version or note.");
    const r = w.requests.get(id);
    if (!r) fail(404, "Request not found.");
    if (r.version !== body.expectedVersion || r.status !== "pending_review")
      fail(409, "Request changed or no longer awaits review.");
    // All immutable intent/policy data remains intact. Pending requests already
    // reserve their amount; rejecting releases it, approving retains it.
    const previous = r.status;
    r.status = body.decision === "approve" ? "ready_for_signing" : "rejected";
    r.version++;
    appendEvent(
      r,
      role,
      body.decision === "approve" ? "approved" : "rejected",
      previous,
      timestamp(),
      body.note ?? "",
    );
    return snapshot(w, role);
  }
  function issue(
    w: Workspace,
    role: Role,
    scope: string,
    address: string,
    fields: string[],
  ) {
    const challengeId = randomUUID(),
      expiresAt = new Date(Math.min(w.expiresAt, now() + 300000)).toISOString();
    const message = [
      "SplitLedger off-chain " +
        w.mode +
        " " +
        (scope.startsWith("bind:")
          ? "wallet binding"
          : "payment intent (not a transaction)"),
      "Network context: Stellar Testnet (off-chain only)",
      "Workspace: " + w.id,
      "Role: " + role,
      "Address: " + address,
      "Challenge: " + challengeId,
      "Expires: " + expiresAt,
      ...fields,
    ].join("\n");
    const challenge = { challengeId, expiresAt, address, message };
    w.challenges.set(scope, challenge);
    return copy(challenge);
  }
  function verifyChallenge(
    w: Workspace,
    scope: string,
    body: WorkflowInputs["signature"],
  ) {
    const c = w.challenges.get(scope);
    if (
      !c ||
      c.challengeId !== body.challengeId ||
      Date.parse(c.expiresAt) <= now()
    )
      fail(409, "Challenge expired or replaced.");
    if (!verifySep53(c.address, c.message, body.signature))
      fail(400, "Invalid wallet signature.");
    return { ...c, signature: body.signature, verifiedAt: timestamp() };
  }
  function checkBinding(w: Workspace, role: Role, address: string) {
    if (
      w.mode === "testnet" &&
      address !== w.policy[role === "requester" ? "treasury" : "reviewer"]
    )
      fail(403, "Wallet must match the configured Testnet guard role.");
    if (w.wallets[role]) fail(409, "Role wallet already bound.");
    if (Object.values(w.wallets).some((wallet) => wallet?.address === address))
      fail(409, "Each role requires a distinct wallet.");
  }
  function walletChallenge(access: string, body: { address: string }) {
    const { w, role } = authorize(access);
    shape(body, ["address"]);
    if (!isStellarAddress(body.address))
      fail(400, "Valid Stellar G-address required.");
    checkBinding(w, role, body.address);
    return issue(w, role, "bind:" + role, body.address, []);
  }
  function walletVerify(access: string, body: WorkflowInputs["signature"]) {
    const { w, role } = authorize(access);
    shape(body, ["challengeId", "signature"]);
    const scope = "bind:" + role,
      proof = verifyChallenge(w, scope, body);
    checkBinding(w, role, proof.address);
    w.challenges.delete(scope);
    w.wallets[role] = { address: proof.address, proof };
    return snapshot(w, role);
  }
  function signingRequest(
    w: Workspace,
    role: Role,
    id: string,
    version: number,
  ) {
    const r = w.requests.get(id);
    if (!r) fail(404, "Request not found.");
    if (r.version !== version || r.status !== "ready_for_signing")
      fail(409, "Request changed or is not ready for signing.");
    if (!r.requiredSigners.includes(role))
      fail(403, "Role not required for this request.");
    if (r.walletSignatures[role]) fail(409, "Role already signed.");
    if (!w.wallets[role]) fail(409, "Bind a wallet before signing.");
    return r;
  }
  function signChallenge(
    access: string,
    id: string,
    body: WorkflowInputs["version"],
  ) {
    const { w, role } = authorize(access);
    shape(body, ["expectedVersion"]);
    const r = signingRequest(w, role, id, body.expectedVersion),
      i = r.preview.intent;
    const scope = "sign:" + role + ":" + id;
    const challenge = issue(w, role, scope, w.wallets[role]!.address, [
      "Request: " + id,
      "Version: " + r.version,
      "Reference: " + i.reference,
      "Beneficiary: " + i.recipient,
      "Asset: " + i.asset,
      "Amount: " + i.amount,
      "Policy digest: " + r.preview.evidenceDigest,
      "Prior event digest: " + r.events.at(-1)!.digest,
      ...(w.mode === "testnet"
        ? [
            "Contract: " + w.policy.contractId,
            "WASM: " + w.policy.wasmHash,
            "Asset contract: " + w.policy.assetContract,
          ]
        : []),
      "No funds will move from this message alone.",
    ]);
    w.challenges.get(scope)!.version = r.version;
    return challenge;
  }
  function signRequest(
    access: string,
    id: string,
    body: WorkflowInputs["sign"],
  ) {
    const { w, role } = authorize(access);
    shape(body, ["expectedVersion", "challengeId", "signature"]);
    const r = signingRequest(w, role, id, body.expectedVersion),
      scope = "sign:" + role + ":" + id;
    if (w.challenges.get(scope)?.version !== r.version)
      fail(409, "Challenge does not match request version.");
    const proof = verifyChallenge(w, scope, body);
    if (proof.address !== w.wallets[role]!.address)
      fail(409, "Wallet binding changed.");
    w.challenges.delete(scope);
    r.walletSignatures[role] = proof;
    const previous = r.status;
    if (r.requiredSigners.every((signer) => r.walletSignatures[signer]))
      r.status = "signed_offchain";
    r.version++;
    appendEvent(
      r,
      role,
      "wallet_signed",
      previous,
      timestamp(),
      "",
      hash(JSON.stringify(proof)),
    );
    return snapshot(w, role);
  }
  const chainLocks = new Set<string>();
  function capabilitiesInfo() {
    return {
      testnetConfigured: Boolean(chain),
      storage: "memory",
      workspaceTtlHours: ttlMs / 3600000,
    };
  }
  async function chainAction(
    access: string,
    id: string,
    action: ChainAction,
    body: ChainInput,
    { deferBroadcast = false } = {},
  ) {
    const { w, role } = authorize(access);
    if (w.mode !== "testnet" || !chain || !chainMatches(w))
      fail(403, "Only configured XLM Testnet workspaces can execute.");
    const r = w.requests.get(id);
    if (!r) fail(404, "Request not found.");
    const field = {
      prepare: null,
      approve: "signature",
      submit: "signedXdr",
      reconcile: null,
    }[action];
    shape(body, ["expectedVersion", ...(field ? [field] : [])]);
    if (r.version !== body.expectedVersion || r.status !== "signed_offchain")
      fail(409, "Request changed or not signed off-chain.");
    if (
      action !== "reconcile" &&
      role !== (action === "approve" ? "reviewer" : "requester")
    )
      fail(403, "Wrong execution role.");
    if (chainLocks.has(id)) fail(409, "Execution operation in progress.");
    chainLocks.add(id);
    const event = (name: string) => {
      r.version++;
      appendEvent(
        r,
        role,
        name,
        "signed_offchain",
        timestamp(),
        "",
        hash(JSON.stringify(r.chain)),
      );
    };
    const current = () => {
      authorize(access);
    };
    try {
      if (action === "prepare") {
        if (r.chain)
          fail(409, "Already prepared; create a new request if expired.");
        const result = await chain.prepare(r, w.wallets);
        current();
        r.chain = result;
        event("testnet_prepared");
      } else if (action === "approve") {
        if (r.chain?.state !== "reviewer_required")
          fail(409, "Not awaiting reviewer authorization.");
        if (typeof body.signature !== "string") fail(400, "Invalid signature.");
        const result = await chain.approve(r.chain, body.signature);
        current();
        r.chain = result;
        event("testnet_reviewer_signed");
      } else if (action === "submit") {
        if (r.chain?.state !== "treasury_required")
          fail(409, "Not awaiting treasury signature.");
        if (typeof body.signedXdr !== "string") fail(400, "Invalid envelope.");
        const result = chain.verifyEnvelope(r.chain, body.signedXdr);
        current();
        // Record hash BEFORE attempting broadcast. An uncertain response must never trigger an automatic replacement.
        r.chain = {
          ...r.chain,
          state: "submission_unknown",
          transactionHash: result.hash,
          envelopeDigest: result.envelopeDigest,
        };
        event("testnet_submission_attempt");
        if (!deferBroadcast) {
          try {
            await chain.broadcast(r.chain, body.signedXdr);
            r.chain.state = "submitted";
            event("testnet_submitted");
          } catch {
            /* Reconcile the known hash, even if RPC disconnected. */
          }
        }
      } else if (action === "reconcile") {
        if (
          !r.chain ||
          !["submitted", "submission_unknown"].includes(r.chain.state)
        )
          fail(409, "No submitted transaction to reconcile.");
        const result = await chain.reconcile(r.chain);
        current();
        if (result) {
          r.chain = { ...r.chain, ...result };
          if (result.state === "confirmed") r.status = "settled_testnet";
          event("testnet_" + result.state);
        }
      } else fail(400, "Unknown execution action.");
      return snapshot(w, role);
    } finally {
      chainLocks.delete(id);
    }
  }
  // Internal persistence codec; NEVER expose to HTTP or a browser. Array ordering
  // preserves the exact event/policy JSON serialization used for digest verification.
  function exportWorkspace(id: string): StoredWorkspace {
    const w = workspaces.get(id);
    if (!w) fail(404, "Workspace missing.");
    return copy({
      schema: "splitledger.workflow-storage.v1",
      id: w.id,
      mode: w.mode,
      policy: w.policy,
      initialBalance: w.initialBalance,
      expiresAt: w.expiresAt,
      requests: [...w.requests],
      references: [...w.references],
      wallets: w.wallets,
      challenges: [...w.challenges],
      keys: w.keys,
    });
  }
  function restoreWorkspace(state: unknown) {
    if (workspaces.size) throw new Error("Restore requires a fresh engine.");
    const w = decodeStoredWorkspace(state);
    workspaces.set(w.id, w);
    capabilities.set(w.keys[0], { workspaceId: w.id, role: "requester" });
    capabilities.set(w.keys[1], { workspaceId: w.id, role: "reviewer" });
  }
  // Internal only: an organization service authorizes the member before issuing a
  // fresh, in-memory capability. It is never returned over HTTP or serialized.
  function internalRoleAccess(
    id: string,
    role: Role,
    allowTestnet = false,
  ): string {
    prune();
    const w = workspaces.get(id);
    if (!w || (w.mode !== "simulation" && !(allowTestnet && chainMatches(w))))
      fail(404, "Authorized workspace missing.");
    const access = token();
    capabilities.set(hash(access), { workspaceId: id, role });
    return access;
  }
  // Called only after the durable submission-attempt transaction has committed.
  // No HTTP route exposes this method; an interrupted attempt is reconciled, not retried.
  async function broadcastRecorded(
    access: string,
    id: string,
    {
      expectedVersion,
      signedXdr,
    }: { expectedVersion: number; signedXdr: string },
  ) {
    const { w, role } = authorize(access, "requester");
    if (w.mode !== "testnet" || !chain || !chainMatches(w))
      fail(403, "Configured guard unavailable or changed.");
    const r = w.requests.get(id);
    if (
      !r ||
      r.version !== expectedVersion ||
      r.chain?.state !== "submission_unknown"
    )
      fail(409, "Submission state changed.");
    const result = chain.verifyEnvelope(r.chain, signedXdr);
    if (
      result.hash !== r.chain.transactionHash ||
      result.envelopeDigest !== r.chain.envelopeDigest
    )
      fail(409, "Submission envelope changed.");
    try {
      await chain.broadcast(r.chain, signedXdr);
      r.chain.state = "submitted";
      r.version++;
      appendEvent(
        r,
        role,
        "testnet_submitted",
        "signed_offchain",
        timestamp(),
        "",
        hash(JSON.stringify(r.chain)),
      );
    } catch {
      /* Known transaction hash remains recoverable. */
    }
    return snapshot(w, role);
  }
  return {
    create,
    view,
    submit,
    review,
    walletChallenge,
    walletVerify,
    signChallenge,
    signRequest,
    chainAction,
    capabilitiesInfo,
    exportWorkspace,
    restoreWorkspace,
    broadcastRecorded,
    internalRoleAccess,
  };
}
