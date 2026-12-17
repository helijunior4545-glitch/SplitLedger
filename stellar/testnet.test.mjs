import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { loadArchive, verifyArchive } from './testnet.mjs';

const read = name => readFile(new URL('./testnet/'+name,import.meta.url));
const [sourceBytes,d,s] = await Promise.all([read('source.json'),read('testnet-deployment.json'),read('testnet-settlement.json')]);
const source = JSON.parse(sourceBytes);
const digest = b => createHash('sha256').update(b).digest('hex');
const changed = (mutate,kind='settlement') => {
  const original=kind==='settlement'?s:d;
  const record=JSON.parse(original);mutate(record);
  const bytes=Buffer.from(JSON.stringify(record));
  const metadata={...source,[kind+'_sha256']:digest(bytes)};
  return () => verifyArchive(metadata,kind==='deployment'?bytes:d,kind==='settlement'?bytes:s);
};

test('archive pins real historical Testnet identity without asserting live verification',async()=>{
  const a=await loadArchive();
  assert.equal(a.mode,'historical_testnet');assert.equal(a.liveVerified,false);
  assert.equal(a.settlement.transaction_hash,'46011ae02aae4891c10264351341232c5347c9b407a7c700f3b91f1d6efdad4c');
  assert.equal(a.settlement.receipt.amount,'10000000');
  assert.equal(a.source.run_id,49965613499);
});
test('byte changes invalidate the independently recorded digest',()=>{
  assert.throws(()=>verifyArchive(source,d,Buffer.concat([s,Buffer.from(' ')])),/digest mismatch/);
});
test('matching updated digest cannot hide a wrong network or contract',()=>{
  assert.throws(changed(x=>x.network='mainnet'),/network/);
  assert.throws(changed(x=>x.contract_id=x.receipt.asset),/identity/);
});
test('wrong receipt is rejected even with recomputed digest',()=>{
  assert.throws(changed(x=>x.receipt.amount='10000001'),/receipt mismatch/);
  assert.throws(changed(x=>x.receipt.ledger++),/receipt policy mismatch/);
});
test('incorrect beneficiary delta or nonce is rejected',()=>{
  assert.throws(changed(x=>x.recipient_balance_after='100010000001'),/balance mismatch/);
  assert.throws(changed(x=>x.next_nonce=2),/missing verification/);
});
test('a false review claim and failed replay check are rejected',()=>{
  assert.throws(changed(x=>x.receipt.reviewed=true),/policy mismatch/);
  assert.throws(changed(x=>x.replay_simulation_rejected=false),/missing verification/);
});
test('an altered deployment policy is rejected when inconsistent with payment',()=>{
  assert.throws(changed(x=>x.policy.review_threshold='10000000','deployment'),/policy mismatch/);
});
test('failed chain transaction or invalid archive source is rejected',()=>{
  assert.throws(changed(x=>x.transaction_status='FAILED'),/identity/);
  assert.throws(()=>verifyArchive({...source,run_id:0},d,s),/invalid source/);
});
