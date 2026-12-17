import { evaluate, reconcile, POLICY } from "../domain/policy.ts";
import { verifyBundle } from "../domain/evidence.ts";
import type { Registry } from "./registry.ts";
import { ApiError } from "../middleware/errors.ts";
import * as S from "./schemas.ts";
export function policyRoutes({ route }: Registry) {
  route("get", "/api/policy", "policy_get", () => POLICY);
  route("post", "/api/evaluate", "policy_evaluate", (_c, b) => evaluate(b), {
    schema: S.preview,
  });
  route(
    "post",
    "/api/reconcile",
    "policy_reconcile",
    (_c, b) => reconcile(b.intent, b.observation),
    { schema: S.reconcile },
  );
  route(
    "post",
    "/api/evidence/verify",
    "evidence_verify",
    (_c, b) => {
      try {
        return verifyBundle(b);
      } catch {
        throw new ApiError(
          400,
          "INVALID_EVIDENCE",
          "Invalid or unsupported evidence bundle.",
        );
      }
    },
    { schema: S.evidence },
  );
}
