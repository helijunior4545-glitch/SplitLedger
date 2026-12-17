import {createHash} from 'node:crypto';
import {Account,Address,Asset,Contract,Keypair,Networks,Operation,StrKey,Transaction,TransactionBuilder,authorizeEntry,buildAuthorizationEntryPreimage,nativeToScVal,scValToNative,rpc} from '@stellar/stellar-sdk';
import {amount,units} from './policy.mjs';
const NETWORK=Networks.TESTNET;
const NATIVE=Asset.native().contractId(NETWORK);
const RPC='https://soroban-testnet.stellar.org';
const hash=x=>createHash('sha256').update(x).digest('hex');
const check=(ok,msg)=>{if(!ok)throw new Error(msg);};
const hex=x=>Buffer.from(x).toString('hex');
const xdr=x=>x.toXdr('base64');
const parse=raw=>new Transaction(raw,NETWORK);
const account=x=>typeof x==='string'&&StrKey.isValidEd25519PublicKey(x);
const simulation=s=>{check(rpc.Api.isSimulationSuccess(s)&&!rpc.Api.isSimulationRestore(s)&&s.result,'Testnet simulation failed or restoration required.');return s.result;};
export function chainConfig(raw){
  const c=typeof raw==='string'?JSON.parse(raw):raw;
  check(c&&typeof c==='object'&&StrKey.isValidContract(c.contract_id)&&/^[a-f0-9]{64}$/.test(c.wasm_sha256),'Invalid guard identity.');
  const p=c.policy;
  check(p&&account(p.treasury)&&account(p.reviewer)&&p.treasury!==p.reviewer&&p.asset===NATIVE,'Expected distinct Testnet accounts and native XLM SAC.');
  check(Array.isArray(p.recipients)&&p.recipients.length>0&&p.recipients.length<=32&&new Set(p.recipients).size===p.recipients.length&&p.recipients.every(a=>account(a)&&a!==p.treasury),'Invalid beneficiary list.');
  for(const k of ['max_amount','min_reserve','review_threshold'])check(typeof p[k]==='string'&&/^(0|[1-9][0-9]{0,18})$/.test(p[k]),'Invalid guard amount.');
  check(BigInt(p.max_amount)>0n&&BigInt(p.review_threshold)>0n&&BigInt(p.review_threshold)<=BigInt(p.max_amount),'Invalid guard thresholds.');
  // A local planning cap, NOT the real account balance. Contract enforces actual reserve.
  const initialBalance=amount(BigInt(p.min_reserve)+BigInt(p.max_amount));
  const policy={id:'testnet-guard',version:1,network:'stellar:testnet',asset:'XLM',
    maxAmount:amount(BigInt(p.max_amount)),minReserve:amount(BigInt(p.min_reserve)),reviewThreshold:amount(BigInt(p.review_threshold)),recipients:[...p.recipients],
    contractId:c.contract_id,wasmHash:c.wasm_sha256,treasury:p.treasury,reviewer:p.reviewer,assetContract:NATIVE};
  // Match policy parser bounds.
  for(const v of [initialBalance,policy.maxAmount,policy.minReserve,policy.reviewThreshold])units(v);
  return {policy,initialBalance,expected:{treasury:p.treasury,reviewer:p.reviewer,asset:NATIVE,recipients:[...p.recipients],max_amount:p.max_amount,min_reserve:p.min_reserve,review_threshold:p.review_threshold}};
}
function paymentValue(i){
  return nativeToScVal({reference:Buffer.from(i.reference,'hex'),recipient:i.recipient,asset:i.asset,amount:BigInt(i.amount),nonce:BigInt(i.nonce),valid_until:i.valid_until},
    {type:{reference:['symbol','bytes'],recipient:['symbol','address'],asset:['symbol','address'],amount:['symbol','i128'],nonce:['symbol','u64'],valid_until:['symbol','u32']}});
}
function split(tx,reviewer,reviewed){
  check(tx.operations.length===1&&tx.operations[0].type==='invokeHostFunction','Unexpected transaction operation.');
  const op=tx.operations[0],auth=op.auth??[];
  let source=0,review=null,reviewIndex=-1;
  for(let n=0;n<auth.length;n++){
    const e=auth[n],root=e.rootInvocation.function;
    check(root.type==='sorobanAuthorizedFunctionTypeContractFn'&&xdr(root.contractFn)===xdr(op.func.invokeContract),'Unexpected authorization root.');
    const c=e.credentials;
    if(c.type==='sorobanCredentialsSourceAccount'){source++;continue;}
    const data=c.type==='sorobanCredentialsAddress'?c.address:c.type==='sorobanCredentialsAddressV2'?c.addressV2:null;
    check(data&&Address.fromScAddress(data.address).toString()===reviewer&&!review,'Unexpected authorization signer.');
    check(e.rootInvocation.subInvocations.length===0,'Unexpected reviewer sub-invocation.');
    review=e;reviewIndex=n;
  }
  check(source===1&&Boolean(review)===reviewed,'Unexpected required signers.');
  return {review,reviewIndex};
}
function receiptCheck(r,i,p,ledger){
  check(r&&hex(r.reference)===i.reference&&r.recipient===i.recipient&&r.asset===i.asset&&String(r.amount)===i.amount&&String(r.nonce)===i.nonce&&r.treasury===p.treasury&&r.reviewed===(BigInt(i.amount)>=BigInt(p.review_threshold))&&Number(r.ledger)===ledger&&BigInt(r.treasury_after)>=BigInt(p.min_reserve),'Receipt differs from signed Testnet intent.');
  return {reference:i.reference,recipient:r.recipient,asset:r.asset,amount:String(r.amount),nonce:String(r.nonce),treasury:r.treasury,reviewed:r.reviewed,ledger,treasury_after:String(r.treasury_after)};
}
export function createChain(raw,{server=new rpc.Server(RPC,{timeout:12000})}={}){
  const {policy,initialBalance,expected}=chainConfig(raw);
  const contract=new Contract(policy.contractId);
  async function network(){check((await server.getNetwork()).passphrase===NETWORK,'Wrong RPC network.');}
  async function read(fn,...args){
    const tx=new TransactionBuilder(await server.getAccount(expected.treasury),{fee:'1000',networkPassphrase:NETWORK}).addOperation(contract.call(fn,...args)).setTimeout(60).build();
    return scValToNative(simulation(await server.simulateTransaction(tx)).retval);
  }
  async function verifyPolicy(){
    await network();
    check(hash(await server.getContractWasmByContractId(policy.contractId))===policy.wasmHash,'Guard WASM identity mismatch.');
    const p=await read('get_policy');
    for(const k of Object.keys(expected))check(k==='recipients'?JSON.stringify(p[k])===JSON.stringify(expected[k]):String(p[k])===expected[k],'Guard policy changed: '+k);
  }
  async function prepare(r,wallets){
    check(r.preview.intent.asset==='XLM'&&r.preview.policy.contractId===policy.contractId&&r.preview.policy.wasmHash===policy.wasmHash,'Not an approved XLM Testnet intent.');
    const i=r.preview.intent,reviewed=units(i.amount)>=BigInt(expected.review_threshold);
    check(wallets.requester?.address===expected.treasury&&(!reviewed||wallets.reviewer?.address===expected.reviewer),'Bound wallets do not match guard policy.');
    check(expected.recipients.includes(i.recipient)&&units(i.amount)>0n&&units(i.amount)<=BigInt(expected.max_amount),'Invalid guard amount or recipient.');
    await verifyPolicy();
    const nonce=await read('next_nonce'),ledger=(await server.getLatestLedger()).sequence;
    const intent={reference:hash('SplitLedger:testnet:v1:'+policy.contractId+':'+r.id+':'+r.preview.evidenceDigest),recipient:i.recipient,asset:NATIVE,amount:String(units(i.amount)),nonce:String(nonce),valid_until:ledger+60};
    const tx=new TransactionBuilder(await server.getAccount(expected.treasury),{fee:'1000',networkPassphrase:NETWORK}).addOperation(contract.call('execute',paymentValue(intent))).setTimeout(240).build();
    const sim=await server.simulateTransaction(tx,undefined,'record');simulation(sim);
    const prepared=rpc.assembleTransaction(tx,sim).build();
    check(BigInt(prepared.fee)>0n&&BigInt(prepared.fee)<=50_000_000n,'Fee exceeds 5 Testnet XLM cap.');
    const {review}=split(prepared,expected.reviewer,reviewed);
    return {state:reviewed?'reviewer_required':'treasury_required',intent,unsignedXdr:prepared.toXDR(),fee:prepared.fee,
      reviewerPreimage:review?xdr(buildAuthorizationEntryPreimage(review,intent.valid_until,NETWORK)):null,expiresAt:new Date(Number(prepared.timeBounds.maxTime)*1000).toISOString()};
  }
  async function approve(c,signature){
    check(typeof signature==='string'&&/^[A-Za-z0-9+/]{86}==$/.test(signature),'Invalid reviewer signature.');
    const bytes=Buffer.from(signature,'base64');check(bytes.toString('base64')===signature,'Noncanonical signature.');
    const tx=parse(c.unsignedXdr),{review,reviewIndex}=split(tx,expected.reviewer,true);
    const op=tx.operations[0], auth=[...op.auth];
    auth[reviewIndex]=await authorizeEntry(review,async()=>({signature:bytes,publicKey:expected.reviewer}),c.intent.valid_until,NETWORK);
    const data=tx.toEnvelope().value.tx.ext.value;
    const rebuilt=TransactionBuilder.cloneFrom(tx,{sorobanData:data}).clearOperations().addOperation(Operation.invokeHostFunction({func:op.func,auth})).build();
    check(rebuilt.fee===tx.fee&&rebuilt.sequence===tx.sequence,'Transaction changed while installing authorization.');
    const signed=rebuilt.toXDR();
    check(signed!==c.unsignedXdr,'Reviewer authorization was not installed.');
    const result=simulation(await server.simulateTransaction(parse(signed),undefined,'enforce'));check(result,'Signed authorization simulation failed.');
    return {...c,state:'treasury_required',unsignedXdr:signed,reviewerPreimage:null};
  }
  function verifyEnvelope(c,signed){
    check(typeof signed==='string'&&signed.length<=15000,'Invalid signed envelope.');
    const tx=parse(signed),original=parse(c.unsignedXdr);
    check(tx.source===expected.treasury&&hex(tx.hash())===hex(original.hash())&&tx.signatures.length===1&&Keypair.fromPublicKey(expected.treasury).verify(tx.hash(),tx.signatures[0].signature),'Treasury signature or transaction mismatch.');
    return {tx,hash:hex(tx.hash()),envelopeDigest:hash(tx.toXDR())};
  }
  async function broadcast(c,signed){
    await verifyPolicy();
    check((await server.getLatestLedger()).sequence<=c.intent.valid_until,'Authorization expired.');
    const {tx,hash:txHash}=verifyEnvelope(c,signed);
    simulation(await server.simulateTransaction(tx,undefined,'enforce'));
    const answer=await server.sendTransaction(tx);
    check(answer.hash===txHash&&['PENDING','DUPLICATE'].includes(answer.status),'RPC did not confirm submission; check transaction status.');
  }
  async function reconcile(c){
    await network();
    const tx=await server.getTransaction(c.transactionHash);
    if(tx.status==='NOT_FOUND')return null;
    check(tx.txHash===c.transactionHash,'RPC returned a different transaction.');
    if(tx.status==='FAILED')return {state:'failed',ledger:tx.ledger};
    check(tx.status==='SUCCESS'&&tx.ledger<=c.intent.valid_until&&hash(xdr(tx.envelopeXdr))===c.envelopeDigest,'Transaction envelope or ledger mismatch.');
    const result=receiptCheck(scValToNative(tx.returnValue),c.intent,expected,tx.ledger);
    const receipt=receiptCheck(await read('get_receipt',nativeToScVal(Buffer.from(c.intent.reference,'hex'),{type:'bytes'})),c.intent,expected,tx.ledger);
    check(JSON.stringify(receipt)===JSON.stringify(result),'Persisted receipt differs from transaction result.');
    return {state:'confirmed',ledger:tx.ledger,receipt};
  }
  return {policy,initialBalance,prepare,approve,verifyEnvelope,broadcast,reconcile};
}
