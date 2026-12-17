import type { Hono, Context } from "hono";
import { z } from "zod";
import { bearer, organizationBearer, readBody } from "../middleware/http.ts";
import { json } from "../middleware/errors.ts";
import type { AppEnv } from "../types.ts";
type RouteHandler<T> = (
  c: Context<AppEnv>,
  body: T,
) => unknown | Promise<unknown>;
export function registry(app: Hono<AppEnv>) {
  const paths: Record<string, Record<string, unknown>> = {};
  function route<T = undefined>(
    method: "get" | "post",
    path: string,
    operation: string,
    handler: RouteHandler<T>,
    opts: {
      schema?: z.ZodType<T>;
      auth?: boolean | "organization";
      status?: number;
    } = {},
  ) {
    const status = opts.status ?? 200;
    const openPath = path.replace(/:([a-zA-Z]+)/g, "{$1}");
    const entry: Record<string, unknown> = {
      operationId: operation,
      summary: operation.replaceAll("_", " "),
      security:
        opts.auth === "organization"
          ? [{ organizationBearer: [] }]
          : opts.auth
            ? [{ workspaceBearer: [] }]
            : [],
      responses: {
        [status]: { description: "Successful response" },
        400: { description: "Invalid request" },
        401: { description: "Authentication required" },
        403: { description: "Forbidden" },
        404: { description: "Not found" },
        409: { description: "State conflict" },
        413: { description: "Payload too large" },
        415: { description: "Unsupported media type" },
        429: { description: "Rate limit" },
        500: { description: "Internal error" },
        503: { description: "Service unavailable" },
      },
    };
    const params = [...path.matchAll(/:([a-zA-Z]+)/g)].map((m) => ({
      name: m[1],
      in: "path",
      required: true,
      schema: { type: "string", format: "uuid" },
    }));
    if (params.length) entry.parameters = params;
    if (opts.schema)
      entry.requestBody = {
        required: true,
        content: {
          "application/json": { schema: z.toJSONSchema(opts.schema) },
        },
      };
    (paths[openPath] ??= {})[method] = entry;
    const dispatch = async (c: Context<AppEnv>) => {
      c.set("operation", operation);
      const body = opts.schema
        ? await readBody(c.req.raw, opts.schema)
        : (undefined as T);
      return json(await handler(c, body), status);
    };
    if (opts.auth === "organization")
      app[method](path, organizationBearer, dispatch);
    else if (opts.auth) app[method](path, bearer, dispatch);
    else app[method](path, dispatch);
  }
  function document() {
    return {
      openapi: "3.1.0",
      info: {
        title: "SplitLedger Stellar API",
        version: "1.0.0",
        description:
          "Simulation and optional explicitly configured Stellar Testnet execution only.",
      },
      paths,
      components: {
        securitySchemes: {
          organizationBearer: {
            type: "http",
            scheme: "bearer",
            bearerFormat: "Opaque organization session",
          },
          workspaceBearer: {
            type: "http",
            scheme: "bearer",
            bearerFormat: "Opaque workspace capability",
          },
        },
      },
    };
  }
  return { route, document };
}
export type Registry = ReturnType<typeof registry>;
