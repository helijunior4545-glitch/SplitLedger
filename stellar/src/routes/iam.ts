import { z } from "zod";
import type { Context } from "hono";
import type { Iam } from "../services/iam.ts";
import type { Registry } from "./registry.ts";
import type { AppEnv } from "../types.ts";
import { ApiError } from "../middleware/errors.ts";
import * as S from "./schemas.ts";
const address = z.string().regex(/^G[A-Z2-7]{55}$/);
const uuid = z.uuid();
const auth = "organization" as const;
function param(c: Context<AppEnv>, name: string) {
  const result = uuid.safeParse(c.req.param(name));
  if (!result.success)
    throw new ApiError(404, "NOT_FOUND", "Resource not found.");
  return result.data;
}
export function iamRoutes({ route }: Registry, iam?: Iam) {
  const root = "/api/iam";
  route("get", root + "/status", "iam_status", () => ({
    enabled: Boolean(iam),
    mode: "simulation",
    authentication: "stellar_wallet_sep53",
  }));
  if (!iam) return;
  const a = (c: Context<AppEnv>) => c.get("access");
  const org = (c: Context<AppEnv>) => param(c, "org");
  const work = (c: Context<AppEnv>) => param(c, "workspace");
  route(
    "post",
    root + "/challenge",
    "iam_challenge",
    (_c, b) => iam.challenge(b.address),
    { schema: z.strictObject({ address }) },
  );
  route(
    "post",
    root + "/login",
    "iam_login",
    (_c, b) => iam.login(b.challengeId, b.signature),
    {
      schema: z.strictObject({
        challengeId: uuid,
        signature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/),
      }),
    },
  );
  route("post", root + "/logout", "iam_logout", (c) => iam.logout(a(c)), {
    auth,
  });
  route("get", root + "/me", "iam_me", (c) => iam.me(a(c)), { auth });
  route(
    "post",
    root + "/organizations",
    "iam_create_org",
    (c, b) => iam.createOrganization(a(c), b.name.trim()),
    {
      auth,
      status: 201,
      schema: z.strictObject({ name: z.string().min(1).max(100).regex(/\S/) }),
    },
  );
  route(
    "post",
    root + "/invitations/accept",
    "iam_accept",
    (c, b) => iam.accept(a(c), b.code),
    {
      auth,
      schema: z.strictObject({ code: z.string().regex(/^sli_[a-f0-9]{64}$/) }),
    },
  );
  const p = root + "/organizations/:org";
  route(
    "get",
    p + "/members",
    "iam_members",
    (c) => iam.members(a(c), org(c)),
    { auth },
  );
  route(
    "post",
    p + "/invitations",
    "iam_invite",
    (c, b) => iam.invite(a(c), org(c), b.wallet, b.role),
    {
      auth,
      status: 201,
      schema: z.strictObject({
        wallet: address,
        role: z.enum(["requester", "reviewer", "viewer"]),
      }),
    },
  );
  route(
    "post",
    p + "/members/:account/revoke",
    "iam_revoke",
    (c) => iam.revoke(a(c), org(c), param(c, "account")),
    { auth },
  );
  route("get", p + "/audit", "iam_audit", (c) => iam.auditLog(a(c), org(c)), {
    auth,
  });
  route(
    "post",
    p + "/workspaces",
    "iam_create_workspace",
    (c, b) => iam.createWorkspace(a(c), org(c), b.mode),
    { auth, status: 201, schema: S.workspace },
  );
  route(
    "get",
    p + "/workspaces",
    "iam_list_workspaces",
    (c) => iam.listWorkspaces(a(c), org(c)),
    { auth },
  );
  const w = p + "/workspaces/:workspace";
  route(
    "get",
    p + "/testnet/status",
    "iam_testnet_status",
    async (c) => {
      await iam.listWorkspaces(a(c), org(c));
      return {
        enabled: iam.pilotAvailable(org(c)),
        network: "stellar:testnet",
        dualReviewRequired: true,
      };
    },
    { auth },
  );
  route(
    "get",
    w,
    "iam_view_workspace",
    (c) => iam.view(a(c), org(c), work(c)),
    { auth },
  );
  route(
    "post",
    w + "/requests",
    "iam_submit",
    (c, b) => iam.submit(a(c), org(c), work(c), b),
    { auth, status: 201, schema: S.payment },
  );
  route(
    "post",
    w + "/requests/:id/review",
    "iam_review",
    (c, b) => iam.review(a(c), org(c), work(c), param(c, "id"), b),
    { auth, schema: S.review },
  );
  route(
    "post",
    w + "/wallet/challenge",
    "iam_wallet_challenge",
    (c) => iam.walletChallenge(a(c), org(c), work(c)),
    { auth, schema: z.strictObject({}) },
  );
  route(
    "post",
    w + "/wallet/verify",
    "iam_wallet_verify",
    (c, b) => iam.walletVerify(a(c), org(c), work(c), b),
    { auth, schema: S.walletVerify },
  );
  const r = w + "/requests/:id";
  route(
    "post",
    r + "/sign-challenge",
    "iam_sign_challenge",
    (c, b) => iam.signChallenge(a(c), org(c), work(c), param(c, "id"), b),
    { auth, schema: S.version },
  );
  route(
    "post",
    r + "/sign",
    "iam_sign",
    (c, b) => iam.signRequest(a(c), org(c), work(c), param(c, "id"), b),
    { auth, schema: S.sign },
  );
  route(
    "post",
    r + "/testnet/prepare",
    "iam_testnet_prepare",
    (c, b) =>
      iam.chainAction(a(c), org(c), work(c), param(c, "id"), "prepare", b),
    { auth, schema: S.version },
  );
  route(
    "post",
    r + "/testnet/approve",
    "iam_testnet_approve",
    (c, b) =>
      iam.chainAction(a(c), org(c), work(c), param(c, "id"), "approve", b),
    { auth, schema: S.approve },
  );
  route(
    "post",
    r + "/testnet/submit",
    "iam_testnet_submit",
    (c, b) =>
      iam.chainAction(a(c), org(c), work(c), param(c, "id"), "submit", b),
    { auth, schema: S.submit },
  );
  route(
    "post",
    r + "/testnet/reconcile",
    "iam_testnet_reconcile",
    (c, b) =>
      iam.chainAction(a(c), org(c), work(c), param(c, "id"), "reconcile", b),
    { auth, schema: S.version },
  );
}
