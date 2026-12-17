import { Hono } from "hono";
import { security } from "./middleware/http.ts";
import { handleError, json } from "./middleware/errors.ts";
import { createLimiter } from "./middleware/limits.ts";
import { telemetry } from "./middleware/telemetry.ts";
import { registry } from "./routes/registry.ts";
import { workflowRoutes } from "./routes/workflow.ts";
import { policyRoutes } from "./routes/policy.ts";
import { systemRoutes } from "./routes/system.ts";
import { iamRoutes } from "./routes/iam.ts";
import { assetRoutes } from "./routes/assets.ts";
import type { AppEnv, WorkflowPort } from "./types.ts";
export function createApp(
  workflow: WorkflowPort,
  options: { rateLimit?: number; metrics?: boolean; logs?: boolean } = {},
) {
  const app = new Hono<AppEnv>();
  const stats = telemetry(options.logs);
  app.use(
    "*",
    security,
    stats.middleware,
    createLimiter({ limit: options.rateLimit }),
  );
  app.onError(handleError);
  app.notFound((c) =>
    json(
      { error: "Not found", code: "NOT_FOUND", requestId: c.get("requestId") },
      404,
    ),
  );
  const routes = registry(app);
  systemRoutes(routes, workflow, options.metrics ? stats.snapshot : undefined);
  workflowRoutes(routes, workflow);
  policyRoutes(routes);
  iamRoutes(routes, workflow.iam);
  app.get("/openapi.json", (c) => {
    c.set("operation", "openapi");
    return json(routes.document());
  });
  assetRoutes(app);
  return app;
}
