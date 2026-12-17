import { archives } from "../services/archive.ts";
import { ApiError } from "../middleware/errors.ts";
import type { Registry } from "./registry.ts";
import type { WorkflowPort } from "../types.ts";
export function systemRoutes(
  { route }: Registry,
  workflow: WorkflowPort,
  metrics?: () => unknown,
) {
  route("get", "/health/live", "health_live", () => ({ status: "ok" }));
  // Readiness fails closed when persistent storage is unavailable.
  route("get", "/health/ready", "health_ready", async () => {
    if (workflow.ready && !(await workflow.ready()))
      throw new ApiError(
        503,
        "STORAGE_UNAVAILABLE",
        "Workflow storage unavailable.",
      );
    return {
      status: "ok",
      ...workflow.capabilitiesInfo(),
      chainConnected: false,
    };
  });
  route("get", "/api/testnet/evidence", "historical_receipt", () => {
    if (!archives.historical)
      throw new ApiError(
        503,
        "EVIDENCE_UNAVAILABLE",
        "Historical evidence unavailable",
      );
    return archives.historical;
  });
  route(
    "get",
    "/api/testnet/dual-evidence",
    "historical_reviewed_receipt",
    () => {
      if (!archives.dual)
        throw new ApiError(
          503,
          "EVIDENCE_UNAVAILABLE",
          "Historical evidence unavailable",
        );
      return archives.dual;
    },
  );
  if (metrics)
    route("get", "/api/metrics", "metrics_read", () => ({
      scope: "process",
      operations: metrics(),
    }));
}
