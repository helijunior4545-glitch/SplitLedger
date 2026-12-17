import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { amount, evaluate, POLICY, units } from './policy.mjs';

import {isStellarAddress,verifySep53} from './wallet.mjs';

const hash = text => createHash('sha256').update(text).digest('hex');
const token = () => 'slw_'+randomBytes(32).toString('hex');
const INITIAL_BALANCE = '18000.0000000';
const RESERVED = new Set(['pending_review','ready_for_signing','signed_offchain','settled_testnet']);
export class WorkflowError extends Error {
  constructor(status, message){super(message);this.status=status;}
}
const fail = (status, message) => {throw new WorkflowError(status,message);};
function shape(body, required, optional=[]){
  if(!body || typeof body!=='object' || Array.isArray(body) ||
    required.some(k=>!Object.hasOwn(body,k)) ||
    Object.keys(body).some(k=>![...required,...optional].includes(k)))fail(400,'Invalid workflow request fields.');
}
const copy = value => structuredClone(value);
function appendEvent(request, role, action, previousStatus, timestamp, note='', proofDigest=null){
  const event={sequence:request.events.length+1,requestId:request.id,
    actorRole:role,action,previousStatus,status:request.status,version:request.version,
    policyDigest:request.preview.evidenceDigest,timestamp,note,
    previousDigest:request.events.at(-1)?.digest??null,...(proofDigest?{proofDigest}:{})};
  request.events.push({...event,digest:hash(JSON.stringify(event))});
}

/**
 * Bounded, ephemeral capability-scoped demo. Off-chain wallet proofs only. No mainnet, database or
 * payment execution. The roles are distinct bearer capabilities, not verified people.
 */
export function createWorkflow({now=Date.now,ttlMs=2*60*60*1000,maxWorkspaces=64,maxRequests=50,chain=null}={}){
  const workspaces=new Map(), capabilities=new Map();
  const timestamp=()=>new Date(now()).toISOString();
  function prune(){
    for(const [id,w] of workspaces){
      if(w.expiresAt<=now()){
        for(const key of w.keys)capabilities.delete(key);
        workspaces.delete(id);
      }
    }
  }
  function authorize(access,role){
    prune();
    if(typeof access!=='string'||!/^slw_[a-f0-9]{64}$/.test(access))fail(401,'Workspace access code required.');
    const identity=capabilities.get(hash(access));
    if(!identity)fail(401,'Invalid or expired workspace access code.');
    if(role&&identity.role!==role)fail(403,'This operation requires the '+role+' role.');
    return {role:identity.role,w:workspaces.get(identity.workspaceId)};
  }
  function available(w){
    return units(w.initialBalance)-[...w.requests.values()].reduce((sum,r)=>sum+(RESERVED.has(r.status)?units(r.preview.intent.amount):0n),0n);
  }
  function chainMatches(w){return Boolean(chain&&JSON.stringify(w.policy)===JSON.stringify(chain.policy));}
  function snapshot(w,role){
    const requests=[...w.requests.values()].reverse();
    return copy({schema:'splitledger.workflow.v1',mode:w.mode,executionEnabled:w.mode==='testnet'&&chainMatches(w),
      identity:{workspaceId:w.id,role},expiresAt:new Date(w.expiresAt).toISOString(),
      wallets:w.wallets,policy:w.policy,initialBalance:w.initialBalance,availableBalance:amount(available(w)),requests});
  }
  function create(body){
    shape(body,[],['mode']);
    const mode=body.mode??'simulation';
    if(!['simulation','testnet'].includes(mode))fail(400,'Unknown workflow mode.');
    if(mode==='testnet'&&!chain)fail(503,'Testnet guard not configured.');
    prune();
    if(workspaces.size>=maxWorkspaces)fail(503,'Demo workspace capacity reached. Try again after existing workspaces expire.');
    const id=randomUUID(), requesterCode=token(), reviewerCode=token();
    const keys=[hash(requesterCode),hash(reviewerCode)];
    const w={id,mode,policy:mode==='testnet'?chain.policy:POLICY,initialBalance:mode==='testnet'?chain.initialBalance:INITIAL_BALANCE,expiresAt:now()+ttlMs,requests:new Map(),references:new Set(),wallets:{requester:null,reviewer:null},challenges:new Map(),keys};
    workspaces.set(id,w);
    capabilities.set(keys[0],{workspaceId:id,role:'requester'});
    capabilities.set(keys[1],{workspaceId:id,role:'reviewer'});
    // Only this creation response discloses codes. Never placed in snapshots.
    return {requesterCode,reviewerCode,workspace:snapshot(w,'requester')};
  }
  function view(access){const {w,role}=authorize(access);return snapshot(w,role);}
  function submit(access,body){
    const {w,role}=authorize(access,'requester');
    shape(body,['reference','recipient','asset','amount']);
    if(w.requests.size>=maxRequests)fail(409,'Workspace request limit reached.');
    let preview;
    try{preview=evaluate({...body,balance:amount(available(w))},w.policy);}catch(error){fail(400,error.message);}
    const reference=preview.intent.reference.toUpperCase();
    if(w.references.has(reference))fail(409,'Payment reference already exists.');
    const status=({blocked:'blocked',eligible:'ready_for_signing',review_required:'pending_review'})[preview.decision];
    const r={id:randomUUID(),version:1,status,preview,createdAt:timestamp(),events:[],requiredSigners:preview.decision==='review_required'?['requester','reviewer']:['requester'],walletSignatures:{}};
    appendEvent(r,role,'submitted',null,r.createdAt);
    w.requests.set(r.id,r);w.references.add(reference);
    return snapshot(w,role);
  }
  function review(access,id,body){
    const {w,role}=authorize(access,'reviewer');
    shape(body,['decision','expectedVersion'],['note']);
    if(!['approve','reject'].includes(body.decision)||!Number.isSafeInteger(body.expectedVersion)||
      body.expectedVersion<1||(Object.hasOwn(body,'note')&&(typeof body.note!=='string'||body.note.length>160)))fail(400,'Invalid decision, version or note.');
    const r=w.requests.get(id);
    if(!r)fail(404,'Request not found.');
    if(r.version!==body.expectedVersion||r.status!=='pending_review')fail(409,'Request changed or no longer awaits review.');
    // All immutable intent/policy data remains intact. Pending requests already
    // reserve their amount; rejecting releases it, approving retains it.
    const previous=r.status;
    r.status=body.decision==='approve'?'ready_for_signing':'rejected';
    r.version++;
    appendEvent(r,role,body.decision==='approve'?'approved':'rejected',previous,timestamp(),body.note??'');
    return snapshot(w,role);
  }
  function issue(w,role,scope,address,fields){
    const challengeId=randomUUID(),expiresAt=new Date(Math.min(w.expiresAt,now()+300000)).toISOString();
    const message=['SplitLedger off-chain '+w.mode+' '+(scope.startsWith('bind:')?'wallet binding':'payment intent (not a transaction)'),
      'Network context: Stellar Testnet (off-chain only)','Workspace: '+w.id,'Role: '+role,'Address: '+address,
      'Challenge: '+challengeId,'Expires: '+expiresAt,...fields].join('\n');
    const challenge={challengeId,expiresAt,address,message};w.challenges.set(scope,challenge);return copy(challenge);
  }
  function verifyChallenge(w,scope,body){
    const c=w.challenges.get(scope);
    if(!c||c.challengeId!==body.challengeId||Date.parse(c.expiresAt)<=now())fail(409,'Challenge expired or replaced.');
    if(!verifySep53(c.address,c.message,body.signature))fail(400,'Invalid wallet signature.');
    return {...c,signature:body.signature,verifiedAt:timestamp()};
  }
  function checkBinding(w,role,address){
    if(w.mode==='testnet'&&address!==w.policy[role==='requester'?'treasury':'reviewer'])fail(403,'Wallet must match the configured Testnet guard role.');
    if(w.wallets[role])fail(409,'Role wallet already bound.');
    if(Object.values(w.wallets).some(wallet=>wallet?.address===address))fail(409,'Each role requires a distinct wallet.');
  }
  function walletChallenge(access,body){
    const {w,role}=authorize(access);shape(body,['address']);
    if(!isStellarAddress(body.address))fail(400,'Valid Stellar G-address required.');
    checkBinding(w,role,body.address);return issue(w,role,'bind:'+role,body.address,[]);
  }
  function walletVerify(access,body){
    const {w,role}=authorize(access);shape(body,['challengeId','signature']);
    const scope='bind:'+role,proof=verifyChallenge(w,scope,body);checkBinding(w,role,proof.address);
    w.challenges.delete(scope);w.wallets[role]={address:proof.address,proof};
    return snapshot(w,role);
  }
  function signingRequest(w,role,id,version){
    const r=w.requests.get(id);if(!r)fail(404,'Request not found.');
    if(r.version!==version||r.status!=='ready_for_signing')fail(409,'Request changed or is not ready for signing.');
    if(!r.requiredSigners.includes(role))fail(403,'Role not required for this request.');
    if(r.walletSignatures[role])fail(409,'Role already signed.');
    if(!w.wallets[role])fail(409,'Bind a wallet before signing.');
    return r;
  }
  function signChallenge(access,id,body){
    const {w,role}=authorize(access);shape(body,['expectedVersion']);
    const r=signingRequest(w,role,id,body.expectedVersion),i=r.preview.intent;
    const scope='sign:'+role+':'+id;
    const challenge=issue(w,role,scope,w.wallets[role].address,[
      'Request: '+id,'Version: '+r.version,'Reference: '+i.reference,'Beneficiary: '+i.recipient,
      'Asset: '+i.asset,'Amount: '+i.amount,'Policy digest: '+r.preview.evidenceDigest,
      'Prior event digest: '+r.events.at(-1).digest,...(w.mode==='testnet'?['Contract: '+w.policy.contractId,'WASM: '+w.policy.wasmHash,'Asset contract: '+w.policy.assetContract]:[]),'No funds will move from this message alone.']);
    w.challenges.get(scope).version=r.version;return challenge;
  }
  function signRequest(access,id,body){
    const {w,role}=authorize(access);shape(body,['expectedVersion','challengeId','signature']);
    const r=signingRequest(w,role,id,body.expectedVersion),scope='sign:'+role+':'+id;
    if(w.challenges.get(scope)?.version!==r.version)fail(409,'Challenge does not match request version.');
    const proof=verifyChallenge(w,scope,body);
    if(proof.address!==w.wallets[role].address)fail(409,'Wallet binding changed.');
    w.challenges.delete(scope);r.walletSignatures[role]=proof;
    const previous=r.status;if(r.requiredSigners.every(signer=>r.walletSignatures[signer]))r.status='signed_offchain';
    r.version++;appendEvent(r,role,'wallet_signed',previous,timestamp(),'',hash(JSON.stringify(proof)));
    return snapshot(w,role);
  }
  const chainLocks=new Set();
  function capabilitiesInfo(){return {testnetConfigured:Boolean(chain),storage:'memory',workspaceTtlHours:ttlMs/3600000};}
  async function chainAction(access,id,action,body,{deferBroadcast=false}={}){
    const {w,role}=authorize(access);
    if(w.mode!=='testnet'||!chainMatches(w))fail(403,'Only configured XLM Testnet workspaces can execute.');
    const r=w.requests.get(id);if(!r)fail(404,'Request not found.');
    const field=({prepare:null,approve:'signature',submit:'signedXdr',reconcile:null})[action];
    shape(body,['expectedVersion',...(field?[field]:[])]);
    if(r.version!==body.expectedVersion||r.status!=='signed_offchain')fail(409,'Request changed or not signed off-chain.');
    if(action!=='reconcile'&&role!==(action==='approve'?'reviewer':'requester'))fail(403,'Wrong execution role.');
    if(chainLocks.has(id))fail(409,'Execution operation in progress.');
    chainLocks.add(id);
    const event=(name)=>{r.version++;appendEvent(r,role,name,'signed_offchain',timestamp(),'',hash(JSON.stringify(r.chain)));};
    const current=()=>{authorize(access);};
    try{
      if(action==='prepare'){
        if(r.chain)fail(409,'Already prepared; create a new request if expired.');
        const result=await chain.prepare(r,w.wallets);current();r.chain=result;event('testnet_prepared');
      }else if(action==='approve'){
        if(r.chain?.state!=='reviewer_required')fail(409,'Not awaiting reviewer authorization.');
        const result=await chain.approve(r.chain,body.signature);current();r.chain=result;event('testnet_reviewer_signed');
      }else if(action==='submit'){
        if(r.chain?.state!=='treasury_required')fail(409,'Not awaiting treasury signature.');
        const result=chain.verifyEnvelope(r.chain,body.signedXdr);current();
        // Record hash BEFORE attempting broadcast. An uncertain response must never trigger an automatic replacement.
        r.chain={...r.chain,state:'submission_unknown',transactionHash:result.hash,envelopeDigest:result.envelopeDigest};event('testnet_submission_attempt');
        if(!deferBroadcast){try{await chain.broadcast(r.chain,body.signedXdr);r.chain.state='submitted';event('testnet_submitted');}catch{ /* Reconcile the known hash, even if RPC disconnected. */ }}
      }else if(action==='reconcile'){
        if(!['submitted','submission_unknown'].includes(r.chain?.state))fail(409,'No submitted transaction to reconcile.');
        const result=await chain.reconcile(r.chain);current();
        if(result){r.chain={...r.chain,...result};if(result.state==='confirmed')r.status='settled_testnet';event('testnet_'+result.state);}
      }else fail(400,'Unknown execution action.');
      return snapshot(w,role);
    }finally{chainLocks.delete(id);}
  }
  // Internal persistence codec; NEVER expose to HTTP or a browser. Array ordering
  // preserves the exact event/policy JSON serialization used for digest verification.
  function exportWorkspace(id){
    const w=workspaces.get(id);if(!w)fail(404,'Workspace missing.');
    return copy({schema:'splitledger.workflow-storage.v1',id:w.id,mode:w.mode,policy:w.policy,
      initialBalance:w.initialBalance,expiresAt:w.expiresAt,requests:[...w.requests],references:[...w.references],
      wallets:w.wallets,challenges:[...w.challenges],keys:w.keys});
  }
  function restoreWorkspace(state){
    if(!state||state.schema!=='splitledger.workflow-storage.v1'||!['simulation','testnet'].includes(state.mode)||
      typeof state.id!=='string'||!Number.isSafeInteger(state.expiresAt)||!Array.isArray(state.keys)||state.keys.length!==2||
      state.keys.some(k=>! /^[a-f0-9]{64}$/.test(k))||state.keys[0]===state.keys[1]||!Array.isArray(state.requests)||
      !Array.isArray(state.references)||!Array.isArray(state.challenges)||!state.wallets||!state.policy)throw new Error('Invalid stored workspace.');
    if(workspaces.size)throw new Error('Restore requires a fresh engine.');
    const w=copy(state);delete w.schema;
    if(w.mode==='simulation'){if(JSON.stringify(w.policy)!==JSON.stringify(POLICY))throw Error('Stored demo policy mismatch.');w.policy=POLICY;}w.requests=new Map(w.requests);w.references=new Set(w.references);w.challenges=new Map(w.challenges);
    workspaces.set(w.id,w);
    capabilities.set(w.keys[0],{workspaceId:w.id,role:'requester'});
    capabilities.set(w.keys[1],{workspaceId:w.id,role:'reviewer'});
  }
  // Called only after the durable submission-attempt transaction has committed.
  // No HTTP route exposes this method; an interrupted attempt is reconciled, not retried.
  async function broadcastRecorded(access,id,{expectedVersion,signedXdr}){
    const {w,role}=authorize(access,'requester');
    if(w.mode!=='testnet'||!chainMatches(w))fail(403,'Configured guard unavailable or changed.');
    const r=w.requests.get(id);
    if(!r||r.version!==expectedVersion||r.chain?.state!=='submission_unknown')fail(409,'Submission state changed.');
    const result=chain.verifyEnvelope(r.chain,signedXdr);
    if(result.hash!==r.chain.transactionHash||result.envelopeDigest!==r.chain.envelopeDigest)fail(409,'Submission envelope changed.');
    try{await chain.broadcast(r.chain,signedXdr);r.chain.state='submitted';r.version++;appendEvent(r,role,'testnet_submitted','signed_offchain',timestamp(),'',hash(JSON.stringify(r.chain)));}catch{ /* Known transaction hash remains recoverable. */ }
    return snapshot(w,role);
  }
  return {create,view,submit,review,walletChallenge,walletVerify,signChallenge,signRequest,chainAction,capabilitiesInfo,exportWorkspace,restoreWorkspace,broadcastRecorded};
}
