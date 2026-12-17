import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createWorkflow} from './workflow.mjs';
import {server} from './server.mjs';

const intent=(reference='INV-1',amount='5000',recipient='vendor-alpha',asset='DEMO_USDC')=>({reference,amount,recipient,asset});
const fixture=(options={})=>{
  const engine=createWorkflow(options), session=engine.create({});
  return {engine,...session};
};
const status=(code)=>e=>e.status===code;
const find=(workspace,ref)=>workspace.requests.find(r=>r.preview.intent.reference===ref);

test('workspace capabilities are distinct, opaque, and excluded from snapshots',()=>{
  const {engine,requesterCode,reviewerCode,workspace}=fixture();
  assert.notEqual(requesterCode,reviewerCode);assert.match(requesterCode,/^slw_[a-f0-9]{64}$/);
  assert.equal(workspace.identity.role,'requester');assert.equal(engine.view(reviewerCode).identity.role,'reviewer');
  assert.equal(workspace.executionEnabled,false);assert.equal(workspace.mode,'simulation');
  assert(!JSON.stringify(workspace).includes('slw_'));assert(!JSON.stringify(engine.view(reviewerCode)).includes('slw_'));
});
test('missing or forged capability is rejected',()=>{
  const {engine}=fixture();
  for(const code of [null,'requester','slw_'+'a'.repeat(64)])assert.throws(()=>engine.view(code),status(401));
});
test('submitting and reviewing require different roles',()=>{
  const {engine,requesterCode,reviewerCode}=fixture();
  assert.throws(()=>engine.submit(reviewerCode,intent()),status(403));
  const r=engine.submit(requesterCode,intent()).requests[0];
  assert.throws(()=>engine.review(requesterCode,r.id,{decision:'approve',expectedVersion:1}),status(403));
});
test('review threshold reserves funds and approval does not settle',()=>{
  const {engine,requesterCode,reviewerCode}=fixture();
  const s=engine.submit(requesterCode,intent()),r=s.requests[0];
  assert.equal(r.status,'pending_review');assert.equal(s.availableBalance,'13000.0000000');
  const a=engine.review(reviewerCode,r.id,{decision:'approve',expectedVersion:1});
  assert.equal(a.requests[0].status,'ready_for_signing');assert.equal(a.requests[0].version,2);
  assert.equal(a.availableBalance,s.availableBalance);assert.equal(a.executionEnabled,false);
  assert.deepEqual(a.requests[0].preview,r.preview);
});
test('below review threshold ready for demo signing immediately',()=>{
  const {engine,requesterCode,reviewerCode}=fixture();
  const s=engine.submit(requesterCode,intent('SMALL','4999.9999999'));
  assert.equal(s.requests[0].status,'ready_for_signing');assert.equal(s.availableBalance,'13000.0000001');
  assert.throws(()=>engine.review(reviewerCode,s.requests[0].id,{decision:'approve',expectedVersion:1}),status(409));
});
test('blocked policy cannot be overridden, no balance reservation',()=>{
  const {engine,requesterCode,reviewerCode}=fixture();
  const s=engine.submit(requesterCode,intent('DENIED','5000','unknown'));
  assert.equal(s.requests[0].status,'blocked');assert.equal(s.availableBalance,'18000.0000000');
  assert.throws(()=>engine.review(reviewerCode,s.requests[0].id,{decision:'approve',expectedVersion:1}),status(409));
});
test('review rejection releases reservation and is terminal',()=>{
  const {engine,requesterCode,reviewerCode}=fixture();
  const r=engine.submit(requesterCode,intent()).requests[0];
  const s=engine.review(reviewerCode,r.id,{decision:'reject',expectedVersion:1,note:'Duplicate invoice'});
  assert.equal(s.requests[0].status,'rejected');assert.equal(s.availableBalance,'18000.0000000');
  assert.equal(s.requests[0].events[1].note,'Duplicate invoice');
  assert.throws(()=>engine.review(reviewerCode,r.id,{decision:'approve',expectedVersion:2}),status(409));
});
test('reservation prevents overcommitting aggregate demo balance',()=>{
  const {engine,requesterCode}=fixture();
  engine.submit(requesterCode,intent('ONE','10000'));
  const s=engine.submit(requesterCode,intent('TWO','5500'));
  assert.equal(find(s,'TWO').status,'pending_review');assert.equal(s.availableBalance,'2500.0000000');
  const t=engine.submit(requesterCode,intent('THREE','0.0000001'));
  assert.equal(find(t,'THREE').status,'blocked');assert.equal(t.availableBalance,'2500.0000000');
});
test('duplicate references rejected case-insensitively',()=>{
  const {engine,requesterCode}=fixture();
  engine.submit(requesterCode,intent('Invoice-1'));
  assert.throws(()=>engine.submit(requesterCode,intent('INVOICE-1')),status(409));
});
test('stale or repeated review cannot modify version twice',()=>{
  const {engine,requesterCode,reviewerCode}=fixture();
  const r=engine.submit(requesterCode,intent()).requests[0];
  assert.throws(()=>engine.review(reviewerCode,r.id,{decision:'approve',expectedVersion:2}),status(409));
  engine.review(reviewerCode,r.id,{decision:'approve',expectedVersion:1});
  assert.throws(()=>engine.review(reviewerCode,r.id,{decision:'reject',expectedVersion:1}),status(409));
  assert.equal(engine.view(reviewerCode).requests[0].events.length,2);
});
test('different workspace cannot see or review another request',()=>{
  const {engine,requesterCode}=fixture(), other=engine.create({});
  const r=engine.submit(requesterCode,intent()).requests[0];
  assert.equal(engine.view(other.reviewerCode).requests.length,0);
  assert.throws(()=>engine.review(other.reviewerCode,r.id,{decision:'approve',expectedVersion:1}),status(404));
});
test('server owns balance, role, state and policy fields',()=>{
  const {engine,requesterCode,reviewerCode}=fixture();
  for(const extra of [{balance:'999999'},{role:'reviewer'},{status:'ready_for_signing'},{policy:{}}])
    assert.throws(()=>engine.submit(requesterCode,{...intent(),...extra}),status(400));
  const r=engine.submit(requesterCode,intent()).requests[0];
  assert.throws(()=>engine.review(reviewerCode,r.id,{decision:'approve',expectedVersion:1,role:'requester'}),status(400));
  assert.throws(()=>engine.review(reviewerCode,r.id,{decision:'approve',expectedVersion:1,note:'a'.repeat(161)}),status(400));
});
test('workflow rejects malformed amount and unexpected workspace fields',()=>{
  const {engine,requesterCode}=fixture();
  assert.throws(()=>engine.submit(requesterCode,intent('BAD','1e3')),status(400));
  assert.throws(()=>engine.create({role:'reviewer'}),status(400));
  assert.throws(()=>engine.create(null),status(400));
});
test('audit links preserve exact policy digest, actor role and prior status',()=>{
  const {engine,requesterCode,reviewerCode}=fixture();
  const r=engine.submit(requesterCode,intent()).requests[0];
  const updated=engine.review(reviewerCode,r.id,{decision:'approve',expectedVersion:1}).requests[0];
  assert.equal(updated.events[0].actorRole,'requester');assert.equal(updated.events[1].actorRole,'reviewer');
  assert.equal(updated.events[1].previousStatus,'pending_review');
  assert.equal(updated.events[1].previousDigest,updated.events[0].digest);
  for(const {digest,...event} of updated.events){
    assert.equal(event.policyDigest,r.preview.evidenceDigest);
    assert.equal(digest,createHash('sha256').update(JSON.stringify(event)).digest('hex'));
  }
  updated.preview.intent.amount='1';assert.equal(engine.view(requesterCode).requests[0].preview.intent.amount,'5000.0000000');
});
test('workspace expiration invalidates both roles and frees bounded capacity',()=>{
  let clock=1000;const {engine,requesterCode,reviewerCode}=fixture({now:()=>clock,ttlMs:100,maxWorkspaces:1});
  assert.throws(()=>engine.create({}),status(503));clock=1100;
  assert.throws(()=>engine.view(requesterCode),status(401));assert.throws(()=>engine.view(reviewerCode),status(401));
  assert.ok(engine.create({}).requesterCode);
});
test('request count bounded even when policy blocks',()=>{
  const {engine,requesterCode}=fixture({maxRequests:1});
  engine.submit(requesterCode,intent('DENIED','5000','unknown'));
  assert.throws(()=>engine.submit(requesterCode,intent('OTHER')),status(409));
});
test('HTTP workflow end-to-end, separation, access, and no settlement endpoint',async t=>{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port;
  const call=(path,body,code)=>fetch(base+path,{method:body===undefined?'GET':'POST',
    headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...(code?{Authorization:'Bearer '+code}:{})},
    body:body===undefined?undefined:JSON.stringify(body)});
  assert.equal((await call('/api/workflow')).status,401);
  const created=await call('/api/workflow/workspaces',{});assert.equal(created.status,201);
  assert.equal(created.headers.get('cache-control'),'no-store');
  const {requesterCode,reviewerCode}=await created.json();
  const submitted=await call('/api/workflow/requests',intent(),requesterCode);assert.equal(submitted.status,201);
  const r=(await submitted.json()).requests[0], url='/api/workflow/requests/'+r.id+'/review';
  assert.equal((await call(url,{decision:'approve',expectedVersion:1},requesterCode)).status,403);
  const approved=await call(url,{decision:'approve',expectedVersion:1},reviewerCode);assert.equal(approved.status,200);
  assert.equal((await approved.json()).requests[0].status,'ready_for_signing');
  assert.equal((await call(url,{decision:'approve',expectedVersion:1},reviewerCode)).status,409);
  const requester=await (await call('/api/workflow',undefined,requesterCode)).json();
  assert.equal(requester.requests[0].version,2);assert.equal(requester.executionEnabled,false);
  assert(!JSON.stringify(requester).includes('slw_'));
  assert.equal((await call('/api/workflow/execute',{},requesterCode)).status,404);
  assert.equal((await call('/workflow.js')).status,200);
});
