import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash,sign} from 'node:crypto';
import {isStellarAddress,verifySep53} from './wallet.mjs';
import {createWorkflow} from './workflow.mjs';
import {connectWallet,signWalletMessage} from './web/wallet-adapter.mjs';

const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function key(){
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const raw=Buffer.concat([Buffer.from([48]),publicKey.export({format:'der',type:'spki'}).subarray(-32),Buffer.alloc(2)]);
  let crc=0;for(const b of raw.subarray(0,33)){crc^=b<<8;for(let i=0;i<8;i++)crc=((crc<<1)^((crc&32768)?0x1021:0))&65535;}
  raw.writeUInt16LE(crc,33);
  let n=0,bits=0,address='';for(const b of raw){n=(n<<8)|b;bits+=8;while(bits>=5){bits-=5;address+=alphabet[(n>>bits)&31];}}
  return {address,sign:message=>sign(null,createHash('sha256').update('Stellar Signed Message:\n').update(message).digest(),privateKey).toString('base64')};
}
const status=n=>error=>error.status===n;
function setup(options){
  const engine=createWorkflow(options),{requesterCode:a,reviewerCode:b}=engine.create({});
  const alice=key(),bob=key();
  function bind(code,k){const c=engine.walletChallenge(code,{address:k.address});return engine.walletVerify(code,{challengeId:c.challengeId,signature:k.sign(c.message)});}
  function request(amount='5000'){return engine.submit(a,{reference:'INV-1',amount,recipient:'vendor-alpha',asset:'DEMO_USDC'}).requests[0];}
  function apply(code,k,r){const c=engine.signChallenge(code,r.id,{expectedVersion:r.version});return engine.signRequest(code,r.id,{expectedVersion:r.version,challengeId:c.challengeId,signature:k.sign(c.message)});}
  return {engine,a,b,alice,bob,bind,request,apply};
}
test('SEP-53 official vector incl Unicode; strict signature/address',()=>{
  const address='GBXFXNDLV4LSWA4VB7YIL5GBD7BVNR22SGBTDKMO2SBZZHDXSKZYCP7L';
  const sig='fO5dbYhXUhBMhe6kId/cuVq/AfEnHRHEvsP8vXh03M1uLpi5e46yO2Q8rEBzu3feXQewcQE5GArp88u6ePK6BA==';
  assert(isStellarAddress(address));assert(verifySep53(address,'Hello, World!',sig));
  assert(verifySep53(address,'こんにちは、世界！','CDU265Xs8y3OWbB/56H9jPgUss5G9A0qFuTqH2zs2YDgTm+++dIfmAEceFqB7bhfN3am59lCtDXrCtwH2k1GBA=='));
  assert(!verifySep53(address,'Hello, World?',sig));assert(!verifySep53(address,'Hello, World!',sig+'\n'));
  assert(!isStellarAddress(address.slice(0,-1)+'A'));assert(!isStellarAddress(address.toLowerCase()));
});
test('binding rejects wrong key, replay, same address and cross-workspace challenge',()=>{
  const {engine,a,b,alice,bob,bind}=setup();const c=engine.walletChallenge(a,{address:alice.address});
  const good={challengeId:c.challengeId,signature:alice.sign(c.message)};
  assert.throws(()=>engine.walletVerify(a,{...good,signature:bob.sign(c.message)}),status(400));
  assert.throws(()=>engine.walletVerify(b,good),status(409));
  assert.throws(()=>engine.walletVerify(engine.create({}).requesterCode,good),status(409));
  engine.walletVerify(a,good);assert.throws(()=>engine.walletVerify(a,good),status(409));
  assert.throws(()=>bind(b,alice),status(409));bind(b,bob);
});
test('expired or replaced challenge cannot bind',()=>{
  let now=1000;const {engine,a,alice}=setup({now:()=>now});
  const c=engine.walletChallenge(a,{address:alice.address});engine.walletChallenge(a,{address:alice.address});
  assert.throws(()=>engine.walletVerify(a,{challengeId:c.challengeId,signature:alice.sign(c.message)}),status(409));
  const next=engine.walletChallenge(a,{address:alice.address});now+=300000;
  assert.throws(()=>engine.walletVerify(a,{challengeId:next.challengeId,signature:alice.sign(next.message)}),status(409));
});
test('dual signatures require approved request, immutable version and both distinct keys',()=>{
  const {engine,a,b,alice,bob,bind,request,apply}=setup();bind(a,alice);bind(b,bob);let r=request();
  assert.throws(()=>apply(a,alice,r),status(409));
  r=engine.review(b,r.id,{decision:'approve',expectedVersion:r.version}).requests[0];
  const old=engine.signChallenge(b,r.id,{expectedVersion:r.version});
  const c=engine.signChallenge(a,r.id,{expectedVersion:r.version});
  assert.throws(()=>engine.signRequest(a,r.id,{expectedVersion:r.version,challengeId:c.challengeId,signature:alice.sign(c.message.replace('5000.0000000','1'))}),status(400));
  r=apply(a,alice,r).requests[0];assert.equal(r.status,'ready_for_signing');
  assert.throws(()=>engine.signRequest(b,r.id,{expectedVersion:r.version,challengeId:old.challengeId,signature:bob.sign(old.message)}),status(409));
  assert.throws(()=>apply(a,alice,r),status(409));
  const final=apply(b,bob,r);r=final.requests[0];assert.equal(r.status,'signed_offchain');assert.equal(final.availableBalance,'13000.0000000');assert.equal(final.executionEnabled,false);
  for(const role of ['requester','reviewer']){const proof=r.walletSignatures[role];assert(verifySep53(proof.address,proof.message,proof.signature));assert.equal(r.events.find(e=>e.action==='wallet_signed'&&e.actorRole===role).proofDigest,createHash('sha256').update(JSON.stringify(proof)).digest('hex'));}
  assert.throws(()=>apply(b,bob,r),status(409));
});
test('single signer requires binding, rejects reviewer, leaves reserve intact',()=>{
  const {engine,a,b,alice,bob,bind,request,apply}=setup();const r=request('100');
  assert.throws(()=>apply(a,alice,r),status(409));bind(a,alice);bind(b,bob);
  assert.throws(()=>apply(b,bob,r),status(403));
  const final=apply(a,alice,r);assert.equal(final.requests[0].status,'signed_offchain');assert.equal(final.availableBalance,'17900.0000000');
});
test('wallet extension adapter enforces Testnet and matching signer',async()=>{
  const k=key(),wallet={isConnected:async()=>({isConnected:true}),requestAccess:async()=>({address:k.address}),getNetworkDetails:async()=>({networkPassphrase:'Test SDF Network ; September 2015'}),signMessage:async(m)=>({signerAddress:k.address,signedMessage:k.sign(m)})};
  assert.equal(await connectWallet(wallet),k.address);assert(verifySep53(k.address,'test',await signWalletMessage(wallet,k.address,'test')));
  await assert.rejects(signWalletMessage(wallet,key().address,'test'),/Select the wallet/);
  wallet.getNetworkDetails=async()=>({networkPassphrase:'Public Global Stellar Network ; September 2015'});
  await assert.rejects(connectWallet(wallet),/Testnet/);
});
test('HTTP wallet binding and intent signing across scoped endpoints',async t=>{
  const {server}=await import('./server.mjs');
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port;
  const call=async(path,body,code,expected=200)=>{
    const resp=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{...(code?{Authorization:'Bearer '+code}:{}),...(body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)});
    assert.equal(resp.status,expected);return resp.json();
  };
  const {requesterCode:a}=await call('/api/workflow/workspaces',{},null,201),k=key();
  let c=await call('/api/workflow/wallet/challenge',{address:k.address},a);
  await call('/api/workflow/wallet/verify',{challengeId:c.challengeId,signature:k.sign(c.message)},a);
  const r=(await call('/api/workflow/requests',{reference:'HTTP-1',recipient:'vendor-alpha',amount:'10',asset:'DEMO_USDC'},a,201)).requests[0];
  const path='/api/workflow/requests/'+r.id;
  c=await call(path+'/sign-challenge',{expectedVersion:r.version},a);
  const result=await call(path+'/sign',{expectedVersion:r.version,challengeId:c.challengeId,signature:k.sign(c.message)},a);
  assert.equal(result.requests[0].status,'signed_offchain');
  assert.equal((await fetch(base+'/vendor/varial-7.0.0.js')).status,200);
  assert.equal((await fetch(base+'/wallet-adapter.mjs')).status,200);
});
