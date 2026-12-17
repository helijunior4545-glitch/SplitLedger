import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { amount, evaluate, POLICY, units } from './policy.mjs';

const hash = text => createHash('sha256').update(text).digest('hex');
const token = () => 'slw_'+randomBytes(32).toString('hex');
const INITIAL_BALANCE = '18000.0000000';
const RESERVED = new Set(['pending_review','ready_for_signing']);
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
function appendEvent(request, role, action, previousStatus, timestamp, note=''){
  const event={sequence:request.events.length+1,requestId:request.id,
    actorRole:role,action,previousStatus,status:request.status,version:request.version,
    policyDigest:request.preview.evidenceDigest,timestamp,note,
    previousDigest:request.events.at(-1)?.digest??null};
  request.events.push({...event,digest:hash(JSON.stringify(event))});
}

/**
 * Bounded, ephemeral capability-scoped demo. No wallet, mainnet, database or
 * payment execution. The roles are distinct bearer capabilities, not verified people.
 */
export function createWorkflow({now=Date.now,ttlMs=2*60*60*1000,maxWorkspaces=64,maxRequests=50}={}){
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
    return units(INITIAL_BALANCE)-[...w.requests.values()].reduce((sum,r)=>sum+(RESERVED.has(r.status)?units(r.preview.intent.amount):0n),0n);
  }
  function snapshot(w,role){
    const requests=[...w.requests.values()].reverse();
    return copy({schema:'splitledger.workflow.v1',mode:'simulation',executionEnabled:false,
      identity:{workspaceId:w.id,role},expiresAt:new Date(w.expiresAt).toISOString(),
      policy:POLICY,initialBalance:INITIAL_BALANCE,availableBalance:amount(available(w)),requests});
  }
  function create(body){
    shape(body,[]);
    prune();
    if(workspaces.size>=maxWorkspaces)fail(503,'Demo workspace capacity reached. Try again after existing workspaces expire.');
    const id=randomUUID(), requesterCode=token(), reviewerCode=token();
    const keys=[hash(requesterCode),hash(reviewerCode)];
    const w={id,expiresAt:now()+ttlMs,requests:new Map(),references:new Set(),keys};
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
    try{preview=evaluate({...body,balance:amount(available(w))});}catch(error){fail(400,error.message);}
    const reference=preview.intent.reference.toUpperCase();
    if(w.references.has(reference))fail(409,'Payment reference already exists.');
    const status=({blocked:'blocked',eligible:'ready_for_signing',review_required:'pending_review'})[preview.decision];
    const r={id:randomUUID(),version:1,status,preview,createdAt:timestamp(),events:[]};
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
  return {create,view,submit,review};
}
