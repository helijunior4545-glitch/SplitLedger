import { preprodProviderConfig } from "./preprod.js";
import { runMonitorLoop,validateMonitorConfig } from "./monitor-loop.js";
import { monitorTenant } from "./settlement-monitor.js";

export function monitorConfig(env=process.env){
 const enabled=env.SPLITLEDGER_MONITOR_ENABLED;
 if(enabled===undefined||enabled===""||enabled==="0")return null;
 if(enabled!=="1")throw Error("Invalid monitor enable flag");
 const projectId=env.BLOCKFROST_PROJECT_ID;
 if(!preprodProviderConfig(projectId,env.BLOCKFROST_PROVIDER||"blockfrost"))throw Error("A Preprod provider is required");
 const integer=(key,fallback)=>{const value=env[key];if(value===undefined||value==="")return fallback;if(!/^\d+$/.test(value))throw Error("Invalid monitor numeric setting");return Number(value);};
 const limit=integer("SPLITLEDGER_MONITOR_BATCH_SIZE",3);
 if(!Number.isSafeInteger(limit)||limit<1||limit>5)throw Error("Monitor batch size must be 1–5");
 const raw=env.SPLITLEDGER_MONITOR_ACTORS;
 if(typeof raw!=="string"||raw.length>40000)throw Error("Configure trusted monitor actors");
 const config=validateMonitorConfig({actors:JSON.parse(raw),intervalMs:integer("SPLITLEDGER_MONITOR_INTERVAL_MS",30000),maximumBackoffMs:integer("SPLITLEDGER_MONITOR_MAX_BACKOFF_MS",300000)});
 return {...config,projectId,limit,minimumConfirmations:8};
}

// Dedicated checked-out connection holds a session-scoped PostgreSQL lease.
// Financial transactions run separately. A crashed process releases its lease.
export async function withMonitorLease(pool,actor,operation,signal){
 if(signal?.aborted)return null;
 const client=await pool.connect();
 const lost=new AbortController();
 let held=false,discard=false;
 const onError=()=>{discard=true;lost.abort();};
 client.on("error",onError);
 try{
  held=(await client.query("SELECT pg_try_advisory_lock(hashtextextended($1,34921)) AS locked",[actor.tenantId])).rows[0]?.locked===true;
  if(!held)return null;
  const combined=signal?AbortSignal.any([signal,lost.signal]):lost.signal;
  if(combined.aborted)return [];
  return await operation(combined);
 }catch(error){discard=true;throw error;}
 finally{
  if(held&&!discard){try{
   const result=await client.query("SELECT pg_advisory_unlock(hashtextextended($1,34921)) AS unlocked",[actor.tenantId]);
   if(result.rows[0]?.unlocked!==true)discard=true;
  }catch{discard=true;}}
  client.removeListener("error",onError);client.release(discard);
 }
}

export function startMonitorRuntime(pool,{env=process.env,ledgerStatus=async()=> "ready",batch=monitorTenant,lease=withMonitorLease,loop=runMonitorLoop,log=()=>{}}={}){
 const controller=new AbortController();
 let config,state="not_enabled",lastCycleAt=null;
 try{config=monitorConfig(env);if(config&&!pool)throw Error("Database required");}
 catch{state="misconfigured";config=null;}
 if(config)state="starting";
 let task=Promise.resolve();
 if(config){
  task=loop(pool,config,{
   signal:controller.signal,
   batch:async(db,actor,options)=>{
    if(await ledgerStatus()!=="ready"){state="waiting_database";throw Error("Ledger unavailable");}
    return lease(db,actor,signal=>batch(db,actor,{...options,signal}),controller.signal);
   },
   onCycle:result=>{
    lastCycleAt=Date.now();
    state=state==="waiting_database"&&result.failures?"waiting_database":result.failures?"degraded":result.busy===config.actors.length?"standby":"running";
    log({event:"monitor_cycle",state,...result});
   }
  }).catch(()=>{state="failed";log({event:"monitor_failed"});});
 }
 return {
  status(){const stale=lastCycleAt!==null&&config&&Date.now()-lastCycleAt>config.maximumBackoffMs+config.actors.length*config.limit*60000+30000;return stale&&["running","degraded","standby"].includes(state)?"stalled":state;},
  async stop(){controller.abort();await task;if(config)state="stopped";}
 };
}
