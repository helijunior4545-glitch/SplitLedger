import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, reconcile } from './policy.mjs';
import { verifyBundle, BUNDLE_SCHEMA } from './evidence.mjs';
const intent = {reference:'INV-001',recipient:'vendor-alpha',asset:'DEMO_USDC',amount:'4200.00',balance:'18000.00'};
const observed = {reference:intent.reference,recipient:intent.recipient,asset:intent.asset,amount:intent.amount};
const bundle = () => ({schema:BUNDLE_SCHEMA,preview:evaluate(intent),reconciliation:reconcile(intent,observed)});
test('verify matching complete bundle without chain proof',()=>{
  const result=verifyBundle(bundle());assert.equal(result.status,'consistent');assert.equal(result.chainVerified,false);assert.equal(result.reconciliationDecision,'matched');
});
test('verify preview-only scope explicitly',()=>{
  const b=bundle();b.reconciliation=null;assert.equal(verifyBundle(b).scope,'preview_only');
});
test('detect altered projected balance',()=>{
  const b=bundle();b.preview.remainingBalance='0.0000000';assert.equal(verifyBundle(b).stage,'policy_preview');
});
test('detect changed preview digest',()=>{
  const b=bundle();b.preview.evidenceDigest='0'.repeat(64);assert.equal(verifyBundle(b).stage,'policy_preview');
});
test('detect falsified rules',()=>{
  const b=bundle();b.preview.rules[0].pass=false;assert.equal(verifyBundle(b).status,'inconsistent');
});
test('detect report swapped from another payment',()=>{
  const b=bundle();b.reconciliation=reconcile({...intent,reference:'INV-002'},observed);assert.equal(verifyBundle(b).stage,'reconciliation');
});
test('detect fabricated report decision',()=>{
  const b=bundle();b.reconciliation.decision='mismatch';assert.equal(verifyBundle(b).status,'inconsistent');
});
test('mismatch record can be consistent without matching settlement',()=>{
  const b=bundle();b.reconciliation=reconcile(intent,{...observed,amount:'1'});assert.equal(verifyBundle(b).reconciliationDecision,'mismatch');
});
test('blocked record can be consistent but never authorized',()=>{
  const b=bundle();const denied={...intent,recipient:'unknown'};b.preview=evaluate(denied);b.reconciliation=reconcile(denied,observed);assert.equal(verifyBundle(b).reconciliationDecision,'not_authorized');
});
test('additional claims cannot be inserted',()=>{
  const b=bundle();b.preview.chainVerified=true;assert.equal(verifyBundle(b).status,'inconsistent');
});
test('reject unsupported bundle shape',()=>{
  for(const b of [null,[],{...bundle(),schema:'v2'},{...bundle(),extra:true},{schema:BUNDLE_SCHEMA,preview:evaluate(intent)}])assert.throws(()=>verifyBundle(b));
});
test('JSON property order does not invalidate a record',()=>{
  const b=bundle();b.preview=Object.fromEntries(Object.entries(b.preview).reverse());assert.equal(verifyBundle(b).status,'consistent');
});
