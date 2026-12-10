import test from "node:test";
import assert from "node:assert/strict";
import { advancePayment } from "./payment-state.js";
const evidence = { network:"preprod", invoiceOutput:"a".repeat(64)+"#0", paymentHash:"b".repeat(64), confirmations:8 };
test("normal issuance, settlement and verification", () => {
  let state = "draft";
  for (const kind of ["issuance_submitted","issuance_observed","settlement_observed","confirmation_reached"]) {
    state = advancePayment(state,kind,evidence,8);
  }
  assert.equal(state,"verified");
});
test("cannot skip verification lifecycle", () => assert.throws(() => advancePayment("draft","confirmation_reached",evidence,8)));
test("confirmation threshold is enforced", () => assert.throws(() => advancePayment("confirming","confirmation_reached",evidence,9)));
test("zero confirmations policy rejected", () => assert.throws(() => advancePayment("confirming","confirmation_reached",evidence,0)));
test("wrong network rejected", () => assert.throws(() => advancePayment("issued","settlement_observed",{...evidence,network:"preview"},8)));
test("invalid invoice output rejected", () => assert.throws(() => advancePayment("issued","settlement_observed",{...evidence,invoiceOutput:"a".repeat(64)+"#99999"},8)));
test("missing transaction rejected", () => assert.throws(() => advancePayment("issued","settlement_observed",{...evidence,paymentHash:""},8)));
test("rollback removes verified state", () => assert.equal(advancePayment("verified","rollback_observed",evidence,8),"rolled_back"));
test("rolled back payment must be observed again", () => {
  assert.throws(() => advancePayment("rolled_back","confirmation_reached",evidence,8));
  assert.equal(advancePayment("rolled_back","settlement_observed",evidence,8),"confirming");
});
test("cancellation is not verification", () => {
  assert.equal(advancePayment("issued","cancellation_observed",evidence,8),"cancelled");
  assert.throws(() => advancePayment("cancelled","confirmation_reached",evidence,8));
});
test("unknown states and prototype keys rejected", () => {
  assert.throws(() => advancePayment("toString","settlement_observed",evidence,8));
  assert.throws(() => advancePayment("issued","toString",evidence,8));
});

test("prepared issuance is pending, not proof of submission",()=>{
 assert.equal(advancePayment("draft","issuance_prepared",evidence,8),"issuing");
 assert.throws(()=>advancePayment("issuing","issuance_prepared",evidence,8));
});
