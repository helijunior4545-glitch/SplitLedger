import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { StoredWorkspace, Workspace } from "./workflow-types.ts";
import { evaluate, POLICY, units } from "./policy.ts";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.uuid();
const date = z.iso.datetime();
const version = z.number().int().min(1);
const role = z.enum(["requester", "reviewer"]);
const status = z.enum([
  "blocked",
  "pending_review",
  "ready_for_signing",
  "rejected",
  "signed_offchain",
  "settled_testnet",
]);
const mode = z.enum(["simulation", "testnet"]);
const amount = z.string().regex(/^(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,7})?$/);
const signedAmount = z
  .string()
  .regex(/^-?(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,7})?$/);
const label = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/);
const address = z.string().regex(/^G[A-Z2-7]{55}$/);
const contract = z.string().regex(/^C[A-Z2-7]{55}$/);
const signature = z.string().regex(/^[A-Za-z0-9+/]{86}==$/);
const rawUnits = z.string().regex(/^(0|[1-9][0-9]{0,38})$/);
const policy = z.strictObject({
  id: label,
  version,
  network: z.literal("stellar:testnet"),
  asset: label,
  maxAmount: amount,
  minReserve: amount,
  reviewThreshold: amount,
  recipients: z.array(label).min(1).max(32),
  contractId: contract.optional(),
  wasmHash: digest.optional(),
  treasury: address.optional(),
  reviewer: address.optional(),
  assetContract: contract.optional(),
});
const preview = z.strictObject({
  schema: z.literal("splitledger.policy-preview.v1"),
  mode: z.enum(["simulation", "testnet-planning"]),
  policy,
  intent: z.strictObject({
    reference: label,
    recipient: label,
    asset: label,
    amount,
    balance: amount,
  }),
  remainingBalance: signedAmount,
  rules: z
    .array(z.strictObject({ id: label, label: z.string(), pass: z.boolean() }))
    .length(5),
  decision: z.enum(["blocked", "eligible", "review_required"]),
  evidenceDigest: digest,
});
const challenge = z.strictObject({
  challengeId: id,
  expiresAt: date,
  address,
  message: z.string().max(4096),
  version: version.optional(),
});
const proof = challenge.extend({ signature, verifiedAt: date });
const wallet = z.strictObject({ address, proof });
const event = z.strictObject({
  sequence: version,
  requestId: id,
  actorRole: role,
  action: label,
  previousStatus: status.nullable(),
  status,
  version,
  policyDigest: digest,
  timestamp: date,
  note: z.string().max(160),
  previousDigest: digest.nullable(),
  proofDigest: digest.optional(),
  digest,
});
const chain = z.strictObject({
  state: z.enum([
    "reviewer_required",
    "treasury_required",
    "submission_unknown",
    "submitted",
    "confirmed",
    "failed",
  ]),
  intent: z.strictObject({
    reference: digest,
    recipient: address,
    asset: contract,
    amount: rawUnits,
    nonce: rawUnits,
    valid_until: version,
  }),
  unsignedXdr: z.string().min(1).max(15000),
  fee: rawUnits,
  reviewerPreimage: z.string().max(15000).nullable(),
  expiresAt: date,
  transactionHash: digest.optional(),
  envelopeDigest: digest.optional(),
  ledger: version.optional(),
  receipt: z
    .strictObject({
      reference: digest,
      recipient: address,
      asset: contract,
      amount: rawUnits,
      nonce: rawUnits,
      treasury: address,
      reviewed: z.boolean(),
      ledger: version,
      treasury_after: rawUnits,
    })
    .optional(),
});
const request = z.strictObject({
  id,
  version,
  status,
  preview,
  createdAt: date,
  events: z.array(event).min(1).max(32),
  requiredSigners: z.array(role).min(1).max(2),
  walletSignatures: z.strictObject({
    requester: proof.optional(),
    reviewer: proof.optional(),
  }),
  chain: chain.optional(),
});
const schema = z.strictObject({
  schema: z.literal("splitledger.workflow-storage.v1"),
  id,
  mode,
  policy,
  initialBalance: amount,
  expiresAt: z.number().int().nonnegative(),
  requests: z.array(z.tuple([id, request])),
  references: z.array(label),
  wallets: z.strictObject({
    requester: wallet.nullable(),
    reviewer: wallet.nullable(),
  }),
  challenges: z.array(z.tuple([z.string().max(80), challenge])),
  keys: z.tuple([digest, digest]),
});
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
function invalid(): never {
  throw Error("Invalid stored workspace.");
}
export function decodeStoredWorkspace(input: unknown): Workspace {
  // Validate without replacing the original objects: their key order is part of v1 evidence.
  if (!schema.safeParse(input).success) invalid();
  const state = structuredClone(input) as StoredWorkspace;
  const { schema: _schema, ...w } = state;
  void _schema;
  if (w.keys[0] === w.keys[1]) invalid();
  if (w.mode === "simulation") {
    if (JSON.stringify(w.policy) !== JSON.stringify(POLICY)) invalid();
    w.policy = POLICY;
  } else if (
    w.policy.id !== "testnet-guard" ||
    w.policy.asset !== "XLM" ||
    !w.policy.contractId ||
    !w.policy.wasmHash ||
    !w.policy.treasury ||
    !w.policy.reviewer ||
    w.policy.treasury === w.policy.reviewer ||
    !w.policy.assetContract
  )
    invalid();
  const requests = new Map(w.requests),
    references = new Set(w.references),
    challenges = new Map(w.challenges);
  if (
    requests.size !== w.requests.length ||
    references.size !== w.references.length ||
    challenges.size !== w.challenges.length ||
    references.size !== requests.size
  )
    invalid();
  const seenReferences = new Set<string>();
  for (const [key, r] of requests) {
    const reference = r.preview.intent.reference.toUpperCase();
    if (
      key !== r.id ||
      !references.has(reference) ||
      seenReferences.has(reference) ||
      !isDeepStrictEqual(r.preview, evaluate(r.preview.intent, w.policy))
    )
      invalid();
    seenReferences.add(reference);
    let prior: null | string = null,
      previousStatus: null | typeof r.status = null;
    for (const [index, e] of r.events.entries()) {
      const { digest, ...material } = e;
      if (
        e.sequence !== index + 1 ||
        e.version !== index + 1 ||
        e.requestId !== r.id ||
        e.previousDigest !== prior ||
        e.previousStatus !== previousStatus ||
        e.policyDigest !== r.preview.evidenceDigest ||
        hash(material) !== digest
      )
        invalid();
      prior = digest;
      previousStatus = e.status;
    }
    if (r.events.length !== r.version || previousStatus !== r.status) invalid();
    if (r.chain) {
      if (
        w.mode !== "testnet" ||
        !["signed_offchain", "settled_testnet"].includes(r.status)
      )
        invalid();
      if (
        ["submission_unknown", "submitted", "confirmed", "failed"].includes(
          r.chain.state,
        ) &&
        (!r.chain.transactionHash || !r.chain.envelopeDigest)
      )
        invalid();
      if ((r.chain.state === "confirmed") !== (r.status === "settled_testnet"))
        invalid();
      if (
        r.chain.state === "confirmed" &&
        (!r.chain.receipt ||
          r.chain.receipt.reference !== r.chain.intent.reference ||
          r.chain.receipt.ledger !== r.chain.ledger)
      )
        invalid();
    } else if (r.status === "settled_testnet") invalid();
    if (
      r.requiredSigners.join(",") !==
      (r.preview.decision === "review_required"
        ? "requester,reviewer"
        : "requester")
    )
      invalid();
  }
  if (
    w.wallets.requester &&
    w.wallets.reviewer &&
    w.wallets.requester.address === w.wallets.reviewer.address
  )
    invalid();
  for (const r of ["requester", "reviewer"] as const) {
    if (w.wallets[r] && w.wallets[r].address !== w.wallets[r].proof.address)
      invalid();
  }
  for (const [scope, c] of challenges) {
    if (scope === "bind:requester" || scope === "bind:reviewer") continue;
    const match = scope.match(/^sign:(requester|reviewer):(.+)$/);
    if (!match || !requests.has(match[2]) || c.version === undefined) invalid();
  }
  // Verify the initial balance remains representable without changing historical balances.
  units(w.initialBalance);
  return { ...w, requests, references, challenges };
}
