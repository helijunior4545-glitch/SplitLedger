import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {loadDualArchive, verifyDualArchive} from './testnet.mjs';

const read = name => readFile(new URL('./testnet/dual/'+name,import.meta.url));
const [sourceBytes,d,s,dual] = await Promise.all([read('source.json'),read('testnet-deployment.json'),
  read('testnet-settlement.json'),read('testnet-dual-settlement.json')]);
const source=JSON.parse(sourceBytes);
const altered = change => {
  const record=JSON.parse(dual);change(record);
  const bytes=Buffer.from(JSON.stringify(record));
  return ()=>verifyDualArchive({...source,dual_settlement_sha256:createHash('sha256').update(bytes).digest('hex')},d,s,bytes);
};
test('archived dual settlement has real CI identity and exact reviewed payment',async()=>{
  const a=await loadDualArchive();
  assert.equal(a.liveVerified,false);
  assert.equal(a.source.run_id,50003099179);
  assert.equal(a.settlement.transaction_hash,'a4913c1ee29cf30ad9a8c405dde080e942e89ddca13f5f0c86dc97508bb6fa1a');
  assert.equal(a.settlement.receipt.amount,'500000000');
  assert.equal(a.settlement.receipt.reviewed,true);
  assert.equal(a.settlement.next_nonce,2);
});
test('dual archive byte integrity',()=>assert.throws(()=>verifyDualArchive(source,d,s,Buffer.concat([dual,Buffer.from(' ')])),/digest mismatch/));
test('reject incorrect independent signer identities',()=>{
  assert.throws(altered(x=>x.reviewer=x.treasury),/signer/);
  assert.throws(altered(x=>x.treasury=x.reviewer),/signer/);
});
test('reject missing authorization and negative verification',()=>{
  for(const flag of ['treasury_envelope_signed','reviewer_authorization_signed','signed_envelope_readback_verified','missing_reviewer_enforce_rejected','negative_state_unchanged','signed_enforce_simulation_passed','receipt_readback_verified'])assert.throws(altered(x=>x[flag]=false),/missing verification/);
});
test('reject discontinuous receipt or nonce',()=>{
  assert.throws(altered(x=>x.recipient_balance_before='100010000001'),/balance/);
  assert.throws(altered(x=>x.next_nonce=3),/sequence/);
});
test('reject insufficient proof of reviewed receipt and expiry',()=>{
  assert.throws(altered(x=>x.receipt.reviewed=false),/receipt policy/);
  assert.throws(altered(x=>x.authorization_expiry_ledger=x.ledger-1),/expiry/);
});
test('reject failed transaction or repeated first transaction',()=>{
  assert.throws(altered(x=>x.transaction_status='FAILED'),/transaction identity/);
  assert.throws(altered(x=>x.transaction_hash=JSON.parse(s).transaction_hash),/transaction identity/);
});
