import test from "node:test";
import assert from "node:assert/strict";
import { planObservation,observePayment } from "./settlement-monitor.js";
import { ReceiptError } from "./receipt.js";
const ref="a".repeat(64)+"#0",payment="b".repeat(64),digest="c".repeat(64);
const invoice={state:"issued",invoice_output:ref,agency_address:"agency",collaborator_address:"collaborator",agency_lovelace:"100",collaborator_lovelace:"200"};
const issued={reference:ref,state:"issued",consumedBy:null,agencyAddress:"agency",collaboratorAddress:"collaborator",agencyAmount:"100",collaboratorAmount:"200"};
const evidence={network:"preprod",invoiceOutput:ref,paymentHash:payment,blockHash:"d".repeat(64),evidenceDigest:digest,confirmations:3,agency:{address:"agency",invoicedLovelace:"100"},collaborator:{address:"collaborator",invoicedLovelace:"200"}};
const settled={...issued,state:"verified",consumedBy:payment,evidence};
const confirming={...invoice,state:"confirming",payment_hash:payment,last_digest:digest};
test("issuing invoice transitions to issued",()=>assert.equal(planObservation({...invoice,state:"issuing"},issued,8).kind,"issuance_observed"));
test("unspent issued invoice waits",()=>assert.equal(planObservation(invoice,issued,8).status,"waiting"));
test("settlement detection creates observation before confirmation",()=>assert.equal(planObservation(invoice,{...settled,evidence:{...evidence,confirmations:20}},8).kind,"settlement_observed"));
test("insufficient confirmations do not verify",()=>assert.deepEqual(planObservation(confirming,settled,8),{status:"confirming",confirmations:3}));
test("confirmation policy transitions only matching settlement",()=>assert.equal(planObservation(confirming,{...settled,evidence:{...evidence,confirmations:8}},8).kind,"confirmation_reached"));
test("changed digest, transaction, terms and missing evidence require review",()=>{
 for(const observation of [{...settled,evidence:{...evidence,evidenceDigest:"e".repeat(64)}},{...settled,consumedBy:"e".repeat(64)},{...settled,agencyAmount:"101"},{...settled,evidence:null}]){
  assert.equal(planObservation(confirming,observation,8).status,"review_required");
 }
});
test("unspent after verification is suspected rollback, not automatic invalidation",()=>assert.equal(planObservation({...confirming,state:"verified"},issued,8).status,"review_required"));
test("closed invoice is not silently assumed cancelled",()=>assert.equal(planObservation(invoice,{...issued,state:"closed",consumedBy:payment},8).status,"review_required"));
test("404 and provider outage do not mutate financial state",async()=>{
 for(const [status,expected] of [[404,"not_found"],[502,"provider_unavailable"],[422,"review_required"]]){
  assert.deepEqual(await observePayment(confirming,async()=>{throw new ReceiptError(status,"error")},8),{status:expected});
 }
});
test("verified payment with decreasing confirmation depth requires review",()=>assert.equal(planObservation({...confirming,state:"verified"},settled,8).status,"review_required"));
test("reobserved rolled-back settlement must pass confirmation stage",()=>assert.equal(planObservation({...confirming,state:"rolled_back"},settled,8).kind,"settlement_observed"));
