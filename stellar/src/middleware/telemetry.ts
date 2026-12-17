import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../types.ts";
export function telemetry(logs = false) {
  const metrics = new Map<
    string,
    { count: number; errors: number; durationMs: number; maxMs: number }
  >();
  const middleware = createMiddleware<AppEnv>(async (c, next) => {
    const start = performance.now();
    await next();
    const operation = c.get("operation") ?? "unmatched",
      status = c.res.status,
      ms = Math.round(performance.now() - start);
    const m = metrics.get(operation) ?? {
      count: 0,
      errors: 0,
      durationMs: 0,
      maxMs: 0,
    };
    m.count++;
    if (status >= 400) m.errors++;
    m.durationMs += ms;
    m.maxMs = Math.max(m.maxMs, ms);
    metrics.set(operation, m);
    if (logs)
      console.log(
        JSON.stringify({
          level: status >= 500 ? "error" : "info",
          event: "http_request",
          requestId: c.get("requestId"),
          operation,
          status,
          durationMs: ms,
        }),
      );
  });
  return {
    middleware,
    snapshot: () =>
      Object.fromEntries([...metrics].map(([k, v]) => [k, { ...v }])),
  };
}
