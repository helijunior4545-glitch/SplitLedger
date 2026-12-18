import { z } from "zod";
const integer = (min: number, max: number, defaultValue: number) =>
  z
    .string()
    .regex(/^\d+$/)
    .transform(Number)
    .pipe(z.number().int().min(min).max(max))
    .default(defaultValue);
const flag = z
  .enum(["0", "1"])
  .default("0")
  .transform((v) => v === "1");
const schema = z
  .object({
    PORT: integer(1, 65535, 8000),
    SPLITLEDGER_WORKFLOW_DATABASE_URL: z
      .string()
      .regex(/^postgres(?:ql)?:\/\//)
      .optional(),
    SPLITLEDGER_TESTNET_GUARD: z.string().min(2).max(32768).optional(),
    SPLITLEDGER_RATE_LIMIT: integer(10, 10000, 240),
    SPLITLEDGER_METRICS_ENABLED: flag,
    SPLITLEDGER_REQUEST_LOGS: flag,
    SPLITLEDGER_IAM_ENABLED: flag,
    SPLITLEDGER_IAM_ORIGIN: z.string().url().optional(),
    SPLITLEDGER_IAM_TESTNET_ORGANIZATION: z.uuid().optional(),
    SPLITLEDGER_IAM_TESTNET_GUARD: z.string().min(2).max(32768).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.SPLITLEDGER_IAM_ENABLED) {
      if (!data.SPLITLEDGER_WORKFLOW_DATABASE_URL)
        ctx.addIssue({
          code: "custom",
          path: ["SPLITLEDGER_WORKFLOW_DATABASE_URL"],
          message: "Required for organizations",
        });
      const origin = data.SPLITLEDGER_IAM_ORIGIN;
      try {
        const url = new URL(origin ?? "");
        if (
          url.origin !== origin ||
          (url.protocol !== "https:" &&
            !(
              url.protocol === "http:" &&
              ["localhost", "127.0.0.1"].includes(url.hostname)
            ))
        )
          throw Error();
      } catch {
        ctx.addIssue({
          code: "custom",
          path: ["SPLITLEDGER_IAM_ORIGIN"],
          message:
            "Expected exact HTTPS origin (localhost HTTP for development)",
        });
      }
    }
    if (
      data.SPLITLEDGER_IAM_TESTNET_ORGANIZATION ||
      data.SPLITLEDGER_IAM_TESTNET_GUARD
    ) {
      if (
        !data.SPLITLEDGER_IAM_ENABLED ||
        !data.SPLITLEDGER_IAM_TESTNET_ORGANIZATION ||
        !data.SPLITLEDGER_IAM_TESTNET_GUARD ||
        data.SPLITLEDGER_TESTNET_GUARD
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["SPLITLEDGER_IAM_TESTNET_GUARD"],
          message:
            "Requires enabled IAM, one organization and a dedicated guard; legacy execution must be disabled",
        });
      }
    }
    if (
      data.SPLITLEDGER_TESTNET_GUARD &&
      !data.SPLITLEDGER_WORKFLOW_DATABASE_URL
    )
      ctx.addIssue({
        code: "custom",
        path: ["SPLITLEDGER_WORKFLOW_DATABASE_URL"],
        message: "Required for Testnet execution",
      });
  });
export function loadConfig(env: Record<string, string | undefined>) {
  const result = schema.safeParse(env);
  if (!result.success)
    throw Error(
      "Invalid configuration: " +
        result.error.issues.map((i) => i.path.join(".")).join(", "),
    );
  return result.data;
}
export type Config = ReturnType<typeof loadConfig>;
