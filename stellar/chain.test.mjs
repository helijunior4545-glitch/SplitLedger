import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Account,Asset,Address,Keypair,Networks,StrKey,Transaction,SorobanDataBuilder,nativeToScVal,xdr} from '@stellar/stellar-sdk';
import {createChain,chainConfig} from './chain.mjs';
import {createWorkflow} from './workflow.mjs';
const network=Networks.TESTNET, treasury=Keypair.random(),reviewer=Keypair.random(),recipient=Keypair.random().publicKey(),asset=Asset.native().contractId(network);
const wasm=Buffer.from('mock wasm'),sha=x=>createHash('sha256').update(x).digest('hex');
const config={contract_id:StrKey.encodeContract(Buffer.alloc(32,7)),wasm_sha256:sha(wasm),policy:{treasury:treasury.publicKey(),reviewer:reviewer.publicKey(),asset,recipients:[recipient],max_amount:'1000000000',min_reserve:'100000000',review_threshold:'500000000'}};
const value=(o,types)=>nativeToScVal(o,{type:Object.fromEntries(Object.entries(types).map(([k,v])=>[k,['symbol',v]]))});
const nativePolicy=value({...config.policy,max_amount:1000000000n,min_reserve:100000000n,review_threshold:500000000n},{treasury:'address',reviewer:'address',asset:'address',recipients:['address'],max_amount:'i128',min_reserve:'i128',review_threshold:'i128'});
// Explicit mock RPC, real SDK XDR/Ed25519. No actual network or funds.
function setup(){
 let sent=null,observed=null;const p=chainConfig(config).policy;
 const rpc={
  getNetwork:async()=>({passphrase:network}),getContractWasmByContractId:async()=>wasm,getAccount:async()=>new Account(treasury.publicKey(),'3'),getLatestLedger:async()=>({sequence:100}),
  simulateTransaction:async(tx,_,mode)=>{
   const op=tx.operations[0],fn=op.func.invokeContract.functionName.toString();
   let retval=nativeToScVal(1n,{type:'u64'}),auth=[];
   if(fn==='get_policy')retval=nativePolicy;
   if(fn==='get_receipt')retval=observed;
   if(fn==='execute'){
    if(mode==='record'){
     const rootInvocation=new xdr.SorobanAuthorizedInvocation({function:xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(op.func.invokeContract),subInvocations:[]});
     auth=[new xdr.SorobanAuthorizationEntry({credentials:xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),rootInvocation})];
     const payment=op.func.invokeContract.args[0];
     const amt=payment.value.find(e=>e.key.value.toString()==='amount');
     // Tests use 50 XLM: exact threshold.
     if(amt)auth.push(new xdr.SorobanAuthorizationEntry({credentials:xdr.SorobanCredentials.sorobanCredentialsAddressV2(new xdr.SorobanAddressCredentials({address:Address.fromString(reviewer.publicKey()).toScAddress(),nonce:9n,signatureExpirationLedger:0,signature:xdr.ScVal.scvVoid()})),rootInvocation}));
    }
   }
   return {_parsed:true,latestLedger:100,events:[],transactionData:new SorobanDataBuilder(),minResourceFee:'0',result:{retval,auth}};
  },
  sendTransaction:async tx=>{sent=tx;return {status:'PENDING',hash:Buffer.from(tx.hash()).toString('hex')};},
  getTransaction:async hash=>sent?{status:'SUCCESS',txHash:hash,ledger:101,envelopeXdr:sent.toEnvelope(),returnValue:observed}:{status:'NOT_FOUND'}
 };
 const chain=createChain(config,{server:rpc});
 const r={id:'test',preview:{intent:{asset:'XLM',amount:'50.0000000',recipient},policy:p,evidenceDigest:'a'.repeat(64)}};
 const wallets={requester:{address:treasury.publicKey()},reviewer:{address:reviewer.publicKey()}};
 const receipt=i=>value({reference:Buffer.from(i.reference,'hex'),recipient:i.recipient,asset:i.asset,amount:BigInt(i.amount),nonce:BigInt(i.nonce),treasury:treasury.publicKey(),reviewed:true,ledger:101,treasury_after:1000000000n},{reference:'bytes',recipient:'address',asset:'address',amount:'i128',nonce:'u64',treasury:'address',reviewed:'bool',ledger:'u32',treasury_after:'i128'});
 return {chain,r,wallets,rpc,setReceipt:i=>{observed=receipt(i);}};
}
test('guard config rejects non-native assets and wrong role identities',()=>{
 assert.throws(()=>chainConfig({...config,policy:{...config.policy,asset:config.contract_id}}));
 assert.throws(()=>chainConfig({...config,policy:{...config.policy,reviewer:treasury.publicKey()}}));
 assert.equal(chainConfig(config).policy.asset,'XLM');
});
test('real SDK XDR authorization and envelope, tampering and receipt reconciliation',async()=>{
 const {chain,r,wallets,setReceipt}=setup();
 const c=await chain.prepare(r,wallets);assert.equal(c.state,'reviewer_required');
 const signature=reviewer.sign(Buffer.from(sha(Buffer.from(c.reviewerPreimage,'base64')),'hex'));
 await assert.rejects(chain.approve(c,Buffer.alloc(64).toString('base64')));
 const approved=await chain.approve(c,Buffer.from(signature).toString('base64'));
 assert.equal(approved.state,'treasury_required');
 const tx=new Transaction(approved.unsignedXdr,network);tx.sign(treasury);
 const signed=tx.toXDR(),result=chain.verifyEnvelope(approved,signed);
 assert.throws(()=>chain.verifyEnvelope(c,signed));
 const wrong=new Transaction(approved.unsignedXdr,network);wrong.sign(reviewer);assert.throws(()=>chain.verifyEnvelope(approved,wrong.toXDR()));
 await chain.broadcast(approved,signed);
 setReceipt(c.intent);
 const confirmed=await chain.reconcile({...approved,transactionHash:result.hash,envelopeDigest:result.envelopeDigest});
 assert.equal(confirmed.state,'confirmed');assert.equal(confirmed.receipt.amount,'500000000');
 setReceipt({...c.intent,amount:'1'});
 await assert.rejects(chain.reconcile({...approved,transactionHash:result.hash,envelopeDigest:result.envelopeDigest}),/Receipt differs/);
});
test('network, code and wallet mismatch prevent preparation',async()=>{
 const {chain,r,wallets,rpc}=setup();
 await assert.rejects(chain.prepare(r,{...wallets,reviewer:{address:recipient}}),/Bound wallets/);
 rpc.getNetwork=async()=>({passphrase:Networks.PUBLIC});await assert.rejects(chain.prepare(r,wallets),/Wrong RPC/);
 rpc.getNetwork=async()=>({passphrase:network});rpc.getContractWasmByContractId=async()=>Buffer.from('wrong');await assert.rejects(chain.prepare(r,wallets),/WASM/);
});
test('testnet cannot be enabled by request without trusted configuration',()=>{
 const engine=createWorkflow();assert.throws(()=>engine.create({mode:'testnet'}),e=>e.status===503);
 const a=engine.create({});assert.equal(a.workspace.executionEnabled,false);
 assert.rejects(engine.chainAction(a.requesterCode,'x','prepare',{expectedVersion:1}),e=>e.status===403);
});
test('workspace requires configured roles, approves XLM, prevents double submission and confirms receipt',async()=>{
 const {chain,setReceipt}=setup(),engine=createWorkflow({chain});
 const {requesterCode:a,reviewerCode:b}=engine.create({mode:'testnet'});
 function signMessage(k,m){return Buffer.from(k.sign(createHash('sha256').update('Stellar Signed Message:\n').update(m).digest())).toString('base64');}
 assert.throws(()=>engine.walletChallenge(a,{address:reviewer.publicKey()}),e=>e.status===403);
 for(const [role,k] of [[a,treasury],[b,reviewer]]){
  const c=engine.walletChallenge(role,{address:k.publicKey()});
  engine.walletVerify(role,{challengeId:c.challengeId,signature:signMessage(k,c.message)});
 }
 let r=engine.submit(a,{reference:'CI-TEST',recipient,amount:'50',asset:'XLM'}).requests[0];
 await assert.rejects(engine.chainAction(a,r.id,'prepare',{expectedVersion:r.version}),e=>e.status===409);
 r=engine.review(b,r.id,{expectedVersion:r.version,decision:'approve'}).requests[0];
 for(const [role,k] of [[a,treasury],[b,reviewer]]){
  const c=engine.signChallenge(role,r.id,{expectedVersion:r.version});
  r=engine.signRequest(role,r.id,{expectedVersion:r.version,challengeId:c.challengeId,signature:signMessage(k,c.message)}).requests[0];
 }
 const action=async(role,name,body={})=>{r=(await engine.chainAction(role,r.id,name,{...body,expectedVersion:r.version})).requests[0];};
 await action(a,'prepare');
 const signature=Buffer.from(reviewer.sign(Buffer.from(sha(Buffer.from(r.chain.reviewerPreimage,'base64')),'hex'))).toString('base64');
 await assert.rejects(engine.chainAction(a,r.id,'approve',{expectedVersion:r.version,signature}),e=>e.status===403);
 await action(b,'approve',{signature});
 const tx=new Transaction(r.chain.unsignedXdr,network);tx.sign(treasury);
 await action(a,'submit',{signedXdr:tx.toXDR()});
 assert.equal(r.chain.state,'submitted');
 await assert.rejects(engine.chainAction(a,r.id,'submit',{expectedVersion:r.version,signedXdr:tx.toXDR()}),e=>e.status===409);
 setReceipt(r.chain.intent);await action(a,'reconcile');
 assert.equal(r.status,'settled_testnet');assert.equal(r.chain.state,'confirmed');
});
