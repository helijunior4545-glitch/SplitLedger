import type { Context } from "hono";
import { WorkflowError } from "../domain/workflow.ts";
import type { AppEnv } from "../types.ts";
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfter?: number;
  constructor(
    status: number,
    code: string,
    message: string,
    retryAfter?: number,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}
export const json = (body: unknown, status = 200) =>
  Response.json(body, { status });
export function handleError(error: Error, c: Context<AppEnv>) {
  const requestId = c.get("requestId");
  if (error instanceof ApiError) {
    const response = json(
      { error: error.message, code: error.code, requestId },
      error.status,
    );
    if (error.retryAfter !== undefined)
      response.headers.set("Retry-After", String(error.retryAfter));
    return response;
  }
  if (error instanceof WorkflowError) {
    const status = [400, 401, 403, 404, 409, 503].includes(error.status)
      ? error.status
      : 500;
    return json(
      {
        error: status === 500 ? "Internal workflow error." : error.message,
        code: "WORKFLOW_" + status,
        requestId,
      },
      status,
    );
  }
  // Provider errors, stack traces, raw bodies and secrets never appear in responses.
  return json(
    { error: "Internal service error.", code: "INTERNAL_ERROR", requestId },
    500,
  );
}
