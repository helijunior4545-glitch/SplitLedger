import type { z } from "zod";
import type * as schemas from "./routes/schemas.ts";
type Input<T extends z.ZodType> = z.infer<T>;
type Result = unknown | Promise<unknown>;
export type WorkflowPort = {
  create: (body: Input<typeof schemas.workspace>) => Result;
  view: (access: string) => Result;
  submit: (access: string, body: Input<typeof schemas.payment>) => Result;
  walletChallenge: (
    access: string,
    body: Input<typeof schemas.walletChallenge>,
  ) => Result;
  walletVerify: (
    access: string,
    body: Input<typeof schemas.walletVerify>,
  ) => Result;
  review: (
    access: string,
    id: string,
    body: Input<typeof schemas.review>,
  ) => Result;
  signChallenge: (
    access: string,
    id: string,
    body: Input<typeof schemas.version>,
  ) => Result;
  signRequest: (
    access: string,
    id: string,
    body: Input<typeof schemas.sign>,
  ) => Result;
  chainAction: (
    access: string,
    id: string,
    action: "prepare" | "approve" | "submit" | "reconcile",
    body:
      | Input<typeof schemas.version>
      | Input<typeof schemas.approve>
      | Input<typeof schemas.submit>,
  ) => Result;
  capabilitiesInfo: () => Record<string, unknown>;
  ready?: () => boolean | Promise<boolean>;
};
export type AppEnv = {
  Variables: { requestId: string; operation: string; access: string };
  Bindings: { incoming?: { socket?: { remoteAddress?: string } } };
};
