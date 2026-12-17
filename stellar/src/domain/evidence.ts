import { isDeepStrictEqual } from "node:util";
import { evaluate, reconcile } from "./policy.ts";
import type { Decision, Reconciliation } from "./policy.ts";

export const BUNDLE_SCHEMA = "splitledger.evidence-bundle.v1";
type EvidenceResult =
  | {
      status: "inconsistent";
      stage: "policy_preview" | "reconciliation";
      mode: "simulation";
      chainVerified: false;
    }
  | {
      status: "consistent";
      mode: "simulation";
      chainVerified: false;
      scope: "preview_only" | "preview_and_reconciliation";
      policyDecision: Decision;
      reconciliationDecision: Reconciliation["decision"] | null;
      evidenceDigest: string;
    };
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
// Recompute the supported simulation, never trust a portable record as proof of settlement.
export function verifyBundle(bundle: unknown): EvidenceResult {
  if (
    !record(bundle) ||
    bundle.schema !== BUNDLE_SCHEMA ||
    !record(bundle.preview) ||
    !Object.hasOwn(bundle, "reconciliation") ||
    Object.keys(bundle).length !== 3
  )
    throw Error("Invalid or unsupported evidence bundle.");
  const expectedPreview = evaluate(bundle.preview.intent);
  if (!isDeepStrictEqual(bundle.preview, expectedPreview))
    return {
      status: "inconsistent",
      stage: "policy_preview",
      mode: "simulation",
      chainVerified: false,
    };
  let report: Reconciliation | null = null;
  if (bundle.reconciliation !== null) {
    if (!record(bundle.reconciliation))
      throw Error("Invalid reconciliation record.");
    report = reconcile(expectedPreview.intent, bundle.reconciliation.observed);
    if (!isDeepStrictEqual(bundle.reconciliation, report))
      return {
        status: "inconsistent",
        stage: "reconciliation",
        mode: "simulation",
        chainVerified: false,
      };
  }
  return {
    status: "consistent",
    mode: "simulation",
    chainVerified: false,
    scope: report === null ? "preview_only" : "preview_and_reconciliation",
    policyDecision: expectedPreview.decision,
    reconciliationDecision: report?.decision ?? null,
    evidenceDigest: report?.evidenceDigest ?? expectedPreview.evidenceDigest,
  };
}
