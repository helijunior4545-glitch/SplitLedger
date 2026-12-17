import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Keypair,Networks,Asset,StrKey} from '@stellar/stellar-sdk';
import {createWorkflow} from './workflow.mjs';
import {workflowPool,createPersistentWorkflow} from './persistence.mjs';
import {chainConfig} from './chain.mjs';
import {createHttpServer} from './server.mjs';

const url=process.env.SPLITLEDGER_TEST_POSTGRES_URL;
const skip=!url?'Requires disposable PostgreSQL (SPLITLEDGER_TEST_POSTGRES_URL)':false;
const digest=s=>createHash('sha256').update(s).digest('hex');
const messageSign=(k,m)=>Buffer.from(k.sign(createHash('sha256').update('Stellar Signed Message:\n').update(m).digest())).toString('base64');
const status=n=>e=>e.status===n;
const request=(reference='INV-1',amount='5000')=>({reference,amount,recipient:'vendor-alpha',asset:'DEMO_USDC'});
async function bind(e,code,key){
 const c=await e.walletChallenge(code,{address:key.publicKey()});
 return e.walletVerify(code,{challengeId:c.challengeId,signature:messageSign(key,c.message)});
}
async function sign(e,code,key,r){
 const c=await e.signChallenge(code,r.id,{expectedVersion:r.version});
 return (await e.signRequest(code,r.id,{expectedVersion:r.version,challengeId:c.challengeId,signature:messageSign(key,c.message)})).requests[0];
}
function verifyEvents(r){
 let prior=null;for(const {digest:hash,...event} of r.events){assert.equal(event.previousDigest,prior);assert.equal(digest(JSON.stringify(event)),hash);prior=hash;}
}
async function stores(t,opts={}){
 const p=workflowPool(url),q=workflowPool(url);
 t.after(async()=>{await Promise.all([p.end(),q.end()]);});
 return {p,q,a:await createPersistentWorkflow({pool:p,maxStoredWorkspaces:1000,...opts}),b:await createPersistentWorkflow({pool:q,maxStoredWorkspaces:1000,...opts})};
}
test('internal workspace codec preserves ordering, policy mode, capabilities and wallet proofs',async()=>{
 const e=createWorkflow(),w=e.create({}),key=Keypair.random();
 const c=e.walletChallenge(w.requesterCode,{address:key.publicKey()});
 const state=JSON.parse(JSON.stringify(e.exportWorkspace(w.workspace.identity.workspaceId)));
 assert(!JSON.stringify(state).includes(w.requesterCode));
 const next=createWorkflow();next.restoreWorkspace(state);
 next.walletVerify(w.requesterCode,{challengeId:c.challengeId,signature:messageSign(key,c.message)});
 const s=next.submit(w.requesterCode,request('A','10'));
 assert.equal(s.requests[0].preview.mode,'simulation');verifyEvents(s.requests[0]);
 assert.throws(()=>next.view('slw_'+'9'.repeat(64)),status(401));
});
test('PostgreSQL restart, exact history and wallet challenge survive; no plaintext access code',{skip},async t=>{
 const {p,b,a}=await stores(t),w=await a.create({}),id=w.workspace.identity.workspaceId,key=Keypair.random();
 assert.equal(w.workspace.storage,'postgresql');assert.equal(await a.ready(),true);
 const c=await a.walletChallenge(w.requesterCode,{address:key.publicKey()});
 await b.walletVerify(w.requesterCode,{challengeId:c.challengeId,signature:messageSign(key,c.message)});
 let r=(await a.submit(w.requesterCode,request())).requests[0];
 r=(await b.review(w.reviewerCode,r.id,{decision:'approve',expectedVersion:r.version})).requests[0];
 r=await sign(a,w.requesterCode,key,r);
 const reviewer=Keypair.random();await bind(b,w.reviewerCode,reviewer);r=await sign(b,w.reviewerCode,reviewer,r);
 const restarted=await createPersistentWorkflow({pool:p,maxStoredWorkspaces:1000});
 const recovered=await restarted.view(w.requesterCode);
 assert.equal(recovered.requests[0].status,'signed_offchain');assert.deepEqual(recovered.requests[0],r);verifyEvents(r);
 assert.equal(recovered.requests[0].preview.mode,'simulation');
 const row=(await p.query('SELECT state,revision FROM splitledger_stellar.workspaces WHERE id=$1',[id])).rows[0];
 assert(!row.state.includes(w.requesterCode));assert(!row.state.includes(w.reviewerCode));assert(Number(row.revision)>0);
 const caps=(await p.query('SELECT token_hash FROM splitledger_stellar.capabilities WHERE workspace_id=$1',[id])).rows.map(x=>x.token_hash);
 assert.deepEqual(new Set(caps),new Set([digest(w.requesterCode),digest(w.reviewerCode)]));
});
test('concurrent database replicas serialize duplicate references and conflicting review; tenant isolation',{skip},async t=>{
 const {a,b}=await stores(t),w=await a.create({}),other=await b.create({});
 const duplicates=await Promise.allSettled([a.submit(w.requesterCode,request('Race')),b.submit(w.requesterCode,request('RACE'))]);
 assert.equal(duplicates.filter(x=>x.status==='fulfilled').length,1);assert.equal(duplicates.find(x=>x.status==='rejected').reason.status,409);
 const r=(await b.view(w.requesterCode)).requests[0];
 const race=await Promise.allSettled([a.review(w.reviewerCode,r.id,{decision:'approve',expectedVersion:r.version}),b.review(w.reviewerCode,r.id,{decision:'reject',expectedVersion:r.version})]);
 assert.equal(race.filter(x=>x.status==='fulfilled').length,1);assert.equal(race.find(x=>x.status==='rejected').reason.status,409);
 assert.equal((await a.view(other.requesterCode)).requests.length,0);
 await assert.rejects(b.review(other.reviewerCode,r.id,{decision:'approve',expectedVersion:1}),status(404));
 await assert.rejects(a.review(w.requesterCode,r.id,{decision:'approve',expectedVersion:1}),status(403));
 verifyEvents((await b.view(w.requesterCode)).requests[0]);
});
test('expired capability cannot read or mutate, stored history is retained',{skip},async t=>{
 let clock=Date.now();const {a,p}=await stores(t,{now:()=>clock,ttlMs:1000});
 const w=await a.create({});await a.submit(w.requesterCode,request('expired','10'));clock+=1001;
 await assert.rejects(a.view(w.requesterCode),status(401));
 await assert.rejects(a.submit(w.requesterCode,request('expired-2')),status(401));
 assert.equal((await p.query('SELECT id FROM splitledger_stellar.workspaces WHERE id=$1',[w.workspace.identity.workspaceId])).rowCount,1);
});
test('PostgreSQL commits unknown submission before RPC, then reconciles after restart without duplicate broadcast',{skip},async t=>{
 const treasury=Keypair.random(),reviewer=Keypair.random(),recipient=Keypair.random().publicKey();
 const config={contract_id:StrKey.encodeContract(Buffer.alloc(32,7)),wasm_sha256:'a'.repeat(64),policy:{treasury:treasury.publicKey(),reviewer:reviewer.publicKey(),asset:Asset.native().contractId(Networks.TESTNET),recipients:[recipient],max_amount:'1000000000',min_reserve:'100000000',review_threshold:'500000000'}};
 const {policy,initialBalance}=chainConfig(config);
 let sends=0,workspaceId,inspect,persistedBeforeSend=false;
 const mockIntent={reference:'b'.repeat(64),recipient,asset:config.policy.asset,amount:'10000000',nonce:'0',valid_until:200};
 const chain={policy,initialBalance,prepare:async()=>({state:'treasury_required',intent:mockIntent,fee:'1000',unsignedXdr:'mock',reviewerPreimage:null,expiresAt:new Date(Date.now()+60000).toISOString()}),
  verifyEnvelope:()=>({hash:'c'.repeat(64),envelopeDigest:'d'.repeat(64)}),
  broadcast:async()=>{sends++;const row=(await inspect.query('SELECT state FROM splitledger_stellar.workspaces WHERE id=$1',[workspaceId])).rows[0];const r=JSON.parse(row.state).requests[0][1];persistedBeforeSend=r.chain.state==='submission_unknown'&&r.chain.transactionHash==='c'.repeat(64);throw Error('RPC timeout after possible send');},
  reconcile:async()=>({state:'confirmed',ledger:123,receipt:{reference:mockIntent.reference,recipient,asset:mockIntent.asset,amount:mockIntent.amount,nonce:mockIntent.nonce,treasury:treasury.publicKey(),reviewed:false,ledger:123,treasury_after:'100000000'}})};
 const {a,b,p,q}=await stores(t,{chain});inspect=q;
 const w=await a.create({mode:'testnet'});workspaceId=w.workspace.identity.workspaceId;
 await bind(a,w.requesterCode,treasury);
 let r=(await a.submit(w.requesterCode,{reference:'PERSIST-1',recipient,asset:'XLM',amount:'1'})).requests[0];
 r=await sign(b,w.requesterCode,treasury,r);
 r=(await a.chainAction(w.requesterCode,r.id,'prepare',{expectedVersion:r.version})).requests[0];
 r=(await b.chainAction(w.requesterCode,r.id,'submit',{expectedVersion:r.version,signedXdr:'mock'})).requests[0];
 assert.equal(sends,1);assert.equal(persistedBeforeSend,true);assert.equal(r.chain.state,'submission_unknown');
 const restarted=await createPersistentWorkflow({pool:p,chain,maxStoredWorkspaces:1000});
 await assert.rejects(restarted.chainAction(w.requesterCode,r.id,'submit',{expectedVersion:r.version,signedXdr:'mock'}),status(409));
 const oldConfig=await createPersistentWorkflow({pool:p,maxStoredWorkspaces:1000});assert.equal((await oldConfig.view(w.requesterCode)).executionEnabled,false);
 r=(await restarted.chainAction(w.requesterCode,r.id,'reconcile',{expectedVersion:r.version})).requests[0];assert.equal(r.status,'settled_testnet');assert.equal(sends,1);verifyEvents(r);
});
test('HTTP persistent workflow awaits writes and health fails closed',{skip},async t=>{
 const {a}=await stores(t);const server=createHttpServer(a);
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
 const base='http://127.0.0.1:'+server.address().port;
 const post=async(path,body,code)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',...(code?{Authorization:'Bearer '+code}:{})},body:JSON.stringify(body)});
 const health=await fetch(base+'/health/ready');assert.equal(health.status,200);assert.equal((await health.json()).storage,'postgresql');
 const w=await (await post('/api/workflow/workspaces',{})).json();assert.equal(w.workspace.storage,'postgresql');
 const s=await post('/api/workflow/requests',request('HTTP','10'),w.requesterCode);assert.equal(s.status,201);assert.equal((await s.json()).requests.length,1);
 const bad=await fetch(base+'/api/workflow',{headers:{Authorization:'Bearer slw_'+'0'.repeat(64)}});assert.equal(bad.status,401);
 const unavailable={...a,ready:async()=>false};const failed=createHttpServer(unavailable);
 await new Promise(resolve=>failed.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>failed.close(resolve)));
 assert.equal((await fetch('http://127.0.0.1:'+failed.address().port+'/health/ready')).status,503);
});

test('v1 codec rejects malformed records, duplicate keys, and broken evidence without partial restore',()=>{
 const engine=createWorkflow(),created=engine.create({});
 engine.submit(created.requesterCode,request('CODEC-1','10'));
 const original=engine.exportWorkspace(created.workspace.identity.workspaceId);
 const variants=[
  s=>{s.requests.push(s.requests[0]);},
  s=>{s.references[0]='WRONG';},
  s=>{s.keys[1]=s.keys[0];},
  s=>{s.requests[0][1].preview.intent.amount='999';},
  s=>{s.requests[0][1].events[0].note='altered';},
  s=>{s.requests[0][1].version=2;},
  s=>{s.challenges.push(['sign:reviewer:'+crypto.randomUUID(),{challengeId:crypto.randomUUID(),expiresAt:new Date().toISOString(),address:Keypair.random().publicKey(),message:'wrong',version:1}]);}
 ];
 for(const alter of variants){
  const state=structuredClone(original);alter(state);
  const restored=createWorkflow();
  assert.throws(()=>restored.restoreWorkspace(state),/Invalid stored workspace/);
  restored.restoreWorkspace(original);
  assert.deepEqual(restored.exportWorkspace(original.id),original);
 }
});
test('PostgreSQL corrupt history fails closed and leaves stored bytes untouched',{skip},async t=>{
 const {a,p}=await stores(t),w=await a.create({});
 const id=w.workspace.identity.workspaceId;
 await a.submit(w.requesterCode,request('CORRUPT','10'));
 const row=(await p.query('SELECT state,revision FROM splitledger_stellar.workspaces WHERE id=$1',[id])).rows[0];
 const s=JSON.parse(row.state);s.requests[0][1].events[0].digest='0'.repeat(64);
 const altered=JSON.stringify(s);
 await p.query('UPDATE splitledger_stellar.workspaces SET state=$1 WHERE id=$2',[altered,id]);
 await assert.rejects(a.view(w.requesterCode),status(503));
 await assert.rejects(a.submit(w.requesterCode,request('SHOULD-NOT-WRITE','10')),status(503));
 const latest=(await p.query('SELECT state,revision FROM splitledger_stellar.workspaces WHERE id=$1',[id])).rows[0];
 assert.equal(latest.state,altered);assert.equal(latest.revision,row.revision);
});
