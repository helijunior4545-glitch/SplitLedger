import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import pg from 'pg';
import {createWorkflow,WorkflowError} from './workflow.mjs';

const migration=await readFile(new URL('./db/001-workspace.sql',import.meta.url),'utf8');
const hash=x=>createHash('sha256').update(x).digest('hex');
const error=(status,message)=>new WorkflowError(status,message);
const tokenPattern=/^slw_[a-f0-9]{64}$/;
const MIGRATION_LOCK=1785191201, CREATE_LOCK=1785191202;
const DEFAULT_TTL=30*24*60*60*1000;

export function workflowPool(connectionString){
  if(typeof connectionString!=='string'||!/^postgres(?:ql)?:\/\//.test(connectionString))throw Error('Invalid dedicated PostgreSQL connection URL.');
  const pool=new pg.Pool({connectionString,max:3,connectionTimeoutMillis:5000,idleTimeoutMillis:15000,statement_timeout:15000,lock_timeout:8000,idle_in_transaction_session_timeout:120000,application_name:'splitledger-stellar'});
  pool.on('error',()=>console.error('SplitLedger workflow database idle connection failed.'));
  return pool;
}
export async function createPersistentWorkflow({pool,chain=null,now=Date.now,ttlMs=DEFAULT_TTL,maxWorkspaces=64,maxStoredWorkspaces=256,maxRequests=50}){
  if(!pool)throw Error('PostgreSQL pool required.');
  async function transaction(run){
    let client;
    try{
      client=await pool.connect();
      await client.query('BEGIN');
      // Ensure the submission-attempt checkpoint reaches durable WAL before broadcast.
      await client.query('SET LOCAL synchronous_commit = on');
      const result=await run(client);
      await client.query('COMMIT');return result;
    }catch(e){
      if(client){try{await client.query('ROLLBACK');}catch{client.release(true);client=null;}}
      if(e instanceof WorkflowError)throw e;
      // No DB details, credentials or state in responses.
      throw error(503,'Workflow storage or operation unavailable. Refresh before retrying; never resubmit an uncertain payment.');
    }finally{client?.release();}
  }
  await transaction(async c=>{
    await c.query('SELECT pg_advisory_xact_lock($1)',[MIGRATION_LOCK]);
    await c.query(migration);
    const v=await c.query('SELECT version FROM splitledger_stellar.schema_version');
    if(v.rows.length!==1||v.rows[0].version!==1)throw Error('Unsupported storage schema.');
  });
  function engine(){return createWorkflow({chain,now,ttlMs,maxWorkspaces,maxRequests});}
  function decorate(result){return result?.schema==='splitledger.workflow.v1'?{...result,storage:'postgresql'}:result;}
  async function create(body){
    return transaction(async c=>{
      await c.query('SELECT pg_advisory_xact_lock($1)',[CREATE_LOCK]);
      const n=await c.query('SELECT count(*)::int AS total,count(*) FILTER (WHERE expires_at>$1)::int AS active FROM splitledger_stellar.workspaces',[new Date(now())]);
      if(n.rows[0].active>=maxWorkspaces||n.rows[0].total>=maxStoredWorkspaces)throw error(503,'Workspace storage capacity reached; contact administrator.');
      const e=engine(),result=e.create(body),id=result.workspace.identity.workspaceId,state=e.exportWorkspace(id);
      await c.query('INSERT INTO splitledger_stellar.workspaces(id,expires_at,state) VALUES($1,$2,$3)',[id,new Date(state.expiresAt),JSON.stringify(state)]);
      await c.query("INSERT INTO splitledger_stellar.capabilities(token_hash,workspace_id,role) VALUES($1,$3,'requester'),($2,$3,'reviewer')",[hash(result.requesterCode),hash(result.reviewerCode),id]);
      return {...result,workspace:decorate(result.workspace)};
    });
  }
  async function run(access,method,args,{readOnly=false}={}){
    if(typeof access!=='string'||!tokenPattern.test(access))throw error(401,'Workspace access code required.');
    return transaction(async c=>{
      const found=await c.query('SELECT w.id,w.state,w.expires_at,h.role FROM splitledger_stellar.capabilities h JOIN splitledger_stellar.workspaces w ON w.id=h.workspace_id WHERE h.token_hash=$1 FOR UPDATE OF w',[hash(access)]);
      if(found.rows.length!==1||found.rows[0].expires_at.getTime()<=now())throw error(401,'Invalid or expired workspace access code.');
      const row=found.rows[0],state=JSON.parse(row.state);
      if(state.id!==row.id||state.expiresAt!==row.expires_at.getTime()||state.keys[row.role==='requester'?0:1]!==hash(access))throw Error('Stored identity mismatch.');
      const e=engine();e.restoreWorkspace(state);
      const result=await e[method](access,...args);
      if(!readOnly){
        const next=JSON.stringify(e.exportWorkspace(row.id));
        if(next!==row.state)await c.query('UPDATE splitledger_stellar.workspaces SET state=$1,revision=revision+1,updated_at=clock_timestamp() WHERE id=$2',[next,row.id]);
      }
      return decorate(result);
    });
  }
  async function chainAction(access,id,action,body){
    if(action!=='submit')return run(access,'chainAction',[id,action,body]);
    // Transaction 1: record the attempt + known hash. Commit must succeed before RPC.
    const recorded=await run(access,'chainAction',[id,action,body,{deferBroadcast:true}]);
    const r=recorded.requests.find(x=>x.id===id);
    // Transaction 2: explicit original call only; never resume or replay on restart.
    // A read/refresh/reconcile can safely recover transaction 1, including a crash here.
    return run(access,'broadcastRecorded',[id,{expectedVersion:r.version,signedXdr:body.signedXdr}]);
  }
  const api={create,view:access=>run(access,'view',[],{readOnly:true}),chainAction,
    capabilitiesInfo:()=>({testnetConfigured:Boolean(chain),storage:'postgresql',workspaceTtlHours:ttlMs/3600000}),
    ready:async()=>{try{const r=await pool.query('SELECT 1 FROM splitledger_stellar.schema_version WHERE version=1');return r.rowCount===1;}catch{return false;}}};
  for(const method of ['submit','review','walletChallenge','walletVerify','signChallenge','signRequest'])api[method]=(access,...args)=>run(access,method,args);
  return api;
}
