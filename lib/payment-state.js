// The caller must authenticate the actor and independently verify chain observations.
// This module is deliberately not an HTTP endpoint or a substitute for on-chain validation.
const transitions = Object.freeze({
  draft: { issuance_prepared: "issuing", issuance_submitted: "issuing" },
  issuing: { issuance_observed: "issued", mismatch_observed: "mismatch" },
  issued: { settlement_observed: "confirming", cancellation_observed: "cancelled", mismatch_observed: "mismatch" },
  confirming: { confirmation_reached: "verified", rollback_observed: "rolled_back", mismatch_observed: "mismatch" },
  verified: { rollback_observed: "rolled_back" },
  rolled_back: { settlement_observed: "confirming", cancellation_observed: "cancelled", mismatch_observed: "mismatch" },
  cancelled: {},
  mismatch: {},
});
const hash = /^[a-f0-9]{64}$/;
const output = /^[a-f0-9]{64}#(?:0|[1-9][0-9]{0,4})$/;
export function advancePayment(state, kind, evidence, minimumConfirmations) {
  if (!Object.hasOwn(transitions,state) || !Object.hasOwn(transitions[state],kind)) {
    throw new Error("Invalid payment state transition");
  }
  if (!evidence || typeof evidence !== "object" || evidence.network !== "preprod" ||
      typeof evidence.invoiceOutput !== "string" || !output.test(evidence.invoiceOutput) ||
      Number(evidence.invoiceOutput.split("#")[1]) > 65535) {
    throw new Error("Valid Preprod invoice evidence required");
  }
  if (["settlement_observed","confirmation_reached","rollback_observed","cancellation_observed"].includes(kind) &&
      (typeof evidence.paymentHash !== "string" || !hash.test(evidence.paymentHash))) {
    throw new Error("Valid transaction hash required");
  }
  if (kind === "confirmation_reached" &&
      (!Number.isSafeInteger(minimumConfirmations) || minimumConfirmations < 1 ||
       !Number.isSafeInteger(evidence.confirmations) || evidence.confirmations < minimumConfirmations)) {
    throw new Error("Confirmation policy not satisfied");
  }
  return transitions[state][kind];
}
