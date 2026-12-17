import { createHash } from "node:crypto";

export interface PaymentPolicy {
  id: string;
  version: number;
  network: string;
  asset: string;
  maxAmount: string;
  minReserve: string;
  reviewThreshold: string;
  recipients: readonly string[];
  contractId?: string;
  wasmHash?: string;
  treasury?: string;
  reviewer?: string;
  assetContract?: string;
}
export interface PaymentInput {
  reference: string;
  recipient: string;
  asset: string;
  amount: string;
  balance: string;
}
export type Observation = Omit<PaymentInput, "balance">;
export type Decision = "blocked" | "eligible" | "review_required";
export interface PolicyRule {
  id: string;
  label: string;
  pass: boolean;
}
export interface PolicyPreview {
  schema: "splitledger.policy-preview.v1";
  mode: "simulation" | "testnet-planning";
  policy: PaymentPolicy;
  intent: PaymentInput;
  remainingBalance: string;
  rules: PolicyRule[];
  decision: Decision;
  evidenceDigest: string;
}
export interface Reconciliation {
  schema: "splitledger.reconciliation-preview.v1";
  mode: "simulation";
  policyDigest: string;
  observed: Observation;
  mismatches: (keyof Observation)[];
  decision: "not_authorized" | "mismatch" | "matched";
  evidenceDigest: string;
}
export const POLICY: Readonly<PaymentPolicy> = Object.freeze({
  id: "treasury-default",
  version: 1,
  network: "stellar:testnet",
  asset: "DEMO_USDC",
  maxAmount: "10000.0000000",
  minReserve: "2500.0000000",
  reviewThreshold: "5000.0000000",
  recipients: Object.freeze(["vendor-alpha", "vendor-beta"]),
});
const decimal = /^(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,7})?$/;
const identifier = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
export function units(value: unknown): bigint {
  if (typeof value !== "string" || !decimal.test(value))
    throw new Error(
      "Use a non-negative decimal with at most 7 decimal places.",
    );
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole) * 10000000n + BigInt(fraction.padEnd(7, "0"));
}
export function amount(value: bigint): string {
  const negative = value < 0n;
  const v = negative ? -value : value;
  return (
    (negative ? "-" : "") +
    String(v / 10000000n) +
    "." +
    String(v % 10000000n).padStart(7, "0")
  );
}
const digest = (x: unknown) =>
  createHash("sha256").update(JSON.stringify(x)).digest("hex");
function id(value: unknown): string {
  if (typeof value !== "string" || !identifier.test(value))
    throw new Error("Invalid reference or recipient.");
  return value;
}
export function evaluate(
  input: unknown,
  policy: PaymentPolicy = POLICY,
): PolicyPreview {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("Invalid payment request.");
  const data = input as Record<string, unknown>;
  const intent: PaymentInput = {
    reference: id(data.reference),
    recipient: id(data.recipient),
    asset: id(data.asset),
    amount: amount(units(data.amount)),
    balance: amount(units(data.balance)),
  };
  const n = units(intent.amount),
    b = units(intent.balance);
  const rules = [
    {
      id: "asset",
      label: "Approved asset",
      pass: intent.asset === policy.asset,
    },
    {
      id: "recipient",
      label: "Approved beneficiary",
      pass: policy.recipients.includes(intent.recipient),
    },
    {
      id: "amount",
      label: "Positive amount within limit",
      pass: n > 0n && n <= units(policy.maxAmount),
    },
    {
      id: "reserve",
      label: "Minimum treasury reserve",
      pass: b - n >= units(policy.minReserve),
    },
    {
      id: "review",
      label: "Additional authorization required",
      pass: n < units(policy.reviewThreshold),
    },
  ];
  const blocked = rules.slice(0, 4).some((r) => !r.pass);
  const decision = blocked
    ? "blocked"
    : rules[4].pass
      ? "eligible"
      : "review_required";
  const material: Omit<PolicyPreview, "evidenceDigest"> = {
    schema: "splitledger.policy-preview.v1",
    mode: policy === POLICY ? "simulation" : "testnet-planning",
    policy,
    intent,
    remainingBalance: amount(b - n),
    rules,
    decision,
  };
  return { ...material, evidenceDigest: digest(material) };
}
export function reconcile(
  input: unknown,
  observation: unknown,
): Reconciliation {
  const preview = evaluate(input);
  if (
    !observation ||
    typeof observation !== "object" ||
    Array.isArray(observation)
  )
    throw new Error("Invalid observation.");
  const data = observation as Record<string, unknown>;
  const observed: Observation = {
    reference: id(data.reference),
    recipient: id(data.recipient),
    asset: id(data.asset),
    amount: amount(units(data.amount)),
  };
  const mismatches = (
    ["reference", "recipient", "asset", "amount"] as const
  ).filter((key) => preview.intent[key] !== observed[key]);
  const report: Omit<Reconciliation, "evidenceDigest"> = {
    schema: "splitledger.reconciliation-preview.v1",
    mode: "simulation",
    policyDigest: preview.evidenceDigest,
    observed,
    mismatches,
    decision:
      preview.decision !== "eligible"
        ? "not_authorized"
        : mismatches.length
          ? "mismatch"
          : "matched",
  };
  return { ...report, evidenceDigest: digest(report) };
}
