import { z } from "zod";
const identifier = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/);
const amount = z.string().regex(/^(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,7})?$/);
const signature = z.string().regex(/^[A-Za-z0-9+/]{86}==$/);
export const uuid = z.string().regex(/^[0-9a-f-]{36}$/);
export const workspace = z.strictObject({
  mode: z.enum(["simulation", "testnet"]).optional(),
});
export const payment = z.strictObject({
  reference: identifier,
  recipient: identifier,
  asset: identifier,
  amount,
});
export const preview = payment.extend({ balance: amount });
export const reconcile = z.strictObject({
  intent: preview,
  observation: payment,
});
export const evidence = z.strictObject({
  schema: z.literal("splitledger.evidence-bundle.v1"),
  preview: z.looseObject({ intent: preview }),
  reconciliation: z.looseObject({ observed: payment }).nullable(),
});
export const walletChallenge = z.strictObject({
  address: z.string().regex(/^G[A-Z2-7]{55}$/),
});
export const walletVerify = z.strictObject({ challengeId: uuid, signature });
export const version = z.strictObject({
  expectedVersion: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
});
export const review = version.extend({
  decision: z.enum(["approve", "reject"]),
  note: z.string().max(160).optional(),
});
export const sign = version.extend({ challengeId: uuid, signature });
export const approve = version.extend({ signature });
export const submit = version.extend({
  signedXdr: z
    .string()
    .min(1)
    .max(15000)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/),
});
