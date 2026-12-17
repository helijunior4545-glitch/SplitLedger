import type { Context } from "hono";
import type { WorkflowPort, AppEnv } from "../types.ts";
import type { Registry } from "./registry.ts";
import { ApiError } from "../middleware/errors.ts";
import * as S from "./schemas.ts";
function id(c: Context<AppEnv>) {
  const result = S.uuid.safeParse(c.req.param("id"));
  if (!result.success)
    throw new ApiError(404, "NOT_FOUND", "Request not found.");
  return result.data;
}
export function workflowRoutes({ route }: Registry, w: WorkflowPort) {
  route("get", "/api/workflow/capabilities", "workflow_capabilities", () =>
    w.capabilitiesInfo(),
  );
  route(
    "get",
    "/api/workflow",
    "workspace_view",
    (c) => w.view(c.get("access")),
    { auth: true },
  );
  route(
    "post",
    "/api/workflow/workspaces",
    "workspace_create",
    (_c, b) => w.create(b),
    { schema: S.workspace, status: 201 },
  );
  route(
    "post",
    "/api/workflow/requests",
    "intent_create",
    (c, b) => w.submit(c.get("access"), b),
    { auth: true, schema: S.payment, status: 201 },
  );
  route(
    "post",
    "/api/workflow/wallet/challenge",
    "wallet_challenge",
    (c, b) => w.walletChallenge(c.get("access"), b),
    { auth: true, schema: S.walletChallenge },
  );
  route(
    "post",
    "/api/workflow/wallet/verify",
    "wallet_verify",
    (c, b) => w.walletVerify(c.get("access"), b),
    { auth: true, schema: S.walletVerify },
  );
  const p = "/api/workflow/requests/:id";
  route(
    "post",
    p + "/review",
    "intent_review",
    (c, b) => w.review(c.get("access"), id(c), b),
    { auth: true, schema: S.review },
  );
  route(
    "post",
    p + "/sign-challenge",
    "intent_challenge",
    (c, b) => w.signChallenge(c.get("access"), id(c), b),
    { auth: true, schema: S.version },
  );
  route(
    "post",
    p + "/sign",
    "intent_sign",
    (c, b) => w.signRequest(c.get("access"), id(c), b),
    { auth: true, schema: S.sign },
  );
  route(
    "post",
    p + "/testnet/prepare",
    "testnet_prepare",
    (c, b) => w.chainAction(c.get("access"), id(c), "prepare", b),
    { auth: true, schema: S.version },
  );
  route(
    "post",
    p + "/testnet/approve",
    "testnet_approve",
    (c, b) => w.chainAction(c.get("access"), id(c), "approve", b),
    { auth: true, schema: S.approve },
  );
  route(
    "post",
    p + "/testnet/submit",
    "testnet_submit",
    (c, b) => w.chainAction(c.get("access"), id(c), "submit", b),
    { auth: true, schema: S.submit },
  );
  route(
    "post",
    p + "/testnet/reconcile",
    "testnet_reconcile",
    (c, b) => w.chainAction(c.get("access"), id(c), "reconcile", b),
    { auth: true, schema: S.version },
  );
}
