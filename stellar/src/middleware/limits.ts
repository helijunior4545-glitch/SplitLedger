import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../types.ts";
import { ApiError } from "./errors.ts";
export function createLimiter({
  limit = 240,
  windowMs = 60000,
  now = Date.now,
  maxPeers = 2048,
} = {}) {
  const peers = new Map<string, { window: number; count: number }>();
  let globalWindow = -1,
    total = 0;
  return createMiddleware<AppEnv>(async (c, next) => {
    if (!c.req.path.startsWith("/api/")) return next();
    const window = Math.floor(now() / windowMs);
    if (window !== globalWindow) {
      globalWindow = window;
      total = 0;
      peers.clear();
    }
    // Use socket peer only; forwarding headers are attacker-controlled unless a trusted proxy is configured.
    const peer = c.env?.incoming?.socket?.remoteAddress ?? "unknown";
    const sensitive =
      c.req.path.startsWith("/api/iam/") ||
      c.req.path.includes("/wallet/") ||
      c.req.path.includes("/testnet/") ||
      c.req.path.includes("/evidence/") ||
      c.req.path.endsWith("/workspaces");
    const key = peer + (sensitive ? ":sensitive" : ":general");
    let bucket = peers.get(key);
    if (!bucket && peers.size >= maxPeers)
      throw new ApiError(429, "RATE_LIMIT", "Too many requests; retry later.");
    if (!bucket) {
      bucket = { window, count: 0 };
      peers.set(key, bucket);
    }
    const cap = sensitive ? Math.max(5, Math.floor(limit / 4)) : limit;
    if (++total > limit * 4 || ++bucket.count > cap) {
      throw new ApiError(
        429,
        "RATE_LIMIT",
        "Too many requests; retry later.",
        Math.ceil((windowMs - (now() % windowMs)) / 1000),
      );
    }
    await next();
  });
}
