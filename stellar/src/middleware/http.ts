import { randomUUID } from "node:crypto";
import { createMiddleware } from "hono/factory";
import type { z } from "zod";
import { ApiError } from "./errors.ts";
import type { AppEnv } from "../types.ts";
const MAX_BODY = 16384;
export const DEFAULT_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; connect-src 'self'";
export const security = createMiddleware<AppEnv>(async (c, next) => {
  c.set("requestId", randomUUID());
  c.set("operation", "unmatched");
  await next();
  c.res.headers.set("X-Request-Id", c.get("requestId"));
  c.res.headers.set("X-Content-Type-Options", "nosniff");
  c.res.headers.set("Cache-Control", "no-store");
  c.res.headers.set("X-Frame-Options", "DENY");
  c.res.headers.set("Referrer-Policy", "no-referrer");
  c.res.headers.set(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=()",
  );
  if (!c.res.headers.has("Content-Security-Policy"))
    c.res.headers.set("Content-Security-Policy", DEFAULT_CSP);
});
export const bearer = createMiddleware<AppEnv>(async (c, next) => {
  const access = c.req
    .header("authorization")
    ?.match(/^Bearer (slw_[a-f0-9]{64})$/)?.[1];
  if (!access)
    throw new ApiError(401, "AUTH_REQUIRED", "Workspace access code required.");
  c.set("access", access);
  await next();
});
export const organizationBearer = createMiddleware<AppEnv>(async (c, next) => {
  const access = c.req
    .header("authorization")
    ?.match(/^Bearer (sls_[a-f0-9]{64})$/)?.[1];
  if (!access)
    throw new ApiError(401, "AUTH_REQUIRED", "Organization session required.");
  c.set("access", access);
  await next();
});
export async function readBody<T>(
  request: Request,
  schema: z.ZodType<T>,
): Promise<T> {
  if (
    request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
    "application/json"
  )
    throw new ApiError(415, "CONTENT_TYPE", "Use application/json.");
  const length = request.headers.get("content-length");
  if (length !== null && Number(length) > MAX_BODY)
    throw new ApiError(413, "BODY_LIMIT", "Request too large.");
  const reader = request.body?.getReader();
  if (!reader) throw new ApiError(400, "INVALID_JSON", "JSON body required.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY) {
        await reader.cancel().catch(() => {});
        throw new ApiError(413, "BODY_LIMIT", "Request too large.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  let data: unknown;
  try {
    data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new ApiError(400, "INVALID_JSON", "Malformed JSON.");
  }
  // Return only the validated request shape.
  const result = schema.safeParse(data);
  if (!result.success)
    throw new ApiError(400, "VALIDATION_ERROR", "Invalid request fields.");
  return result.data;
}
