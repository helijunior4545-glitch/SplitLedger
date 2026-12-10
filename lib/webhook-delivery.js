import { randomUUID,createHmac } from "node:crypto";
import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { BlockList,isIP } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const blocked=new BlockList();
for(const [address,prefix] of [["0.0.0.0",8],["10.0.0.0",8],["100.64.0.0",10],["127.0.0.0",8],["169.254.0.0",16],["172.16.0.0",12],["192.0.0.0",24],["192.0.2.0",24],["192.88.99.0",24],["192.168.0.0",16],["198.18.0.0",15],["198.51.100.0",24],["203.0.113.0",24],["224.0.0.0",3]])blocked.addSubnet(address,prefix,"ipv4");
export function publicIPv4(address){return isIP(address)===4&&!blocked.check(address,"ipv4");}
export function webhookConfig(env=process.env){
 if(!env.SPLITLEDGER_WEBHOOK_ENABLED||env.SPLITLEDGER_WEBHOOK_ENABLED==="0")return [];
 if(env.SPLITLEDGER_WEBHOOK_ENABLED!=="1")throw Error("Invalid webhook flag");
 const raw=env.SPLITLEDGER_WEBHOOK_TARGETS;
 if(typeof raw!=="string"||raw.length>100000)throw Error("Invalid webhook configuration");
 const rows=JSON.parse(raw),seen=new Set();
 if(!Array.isArray(rows)||rows.length<1||rows.length>100)throw Error("Invalid webhook configuration");
 return rows.map(row=>{
  const url=new URL(row.url);
  if(!uuid.test(row.tenantId)||seen.has(row.tenantId)||url.protocol!=="https:"||url.port&&url.port!=="443"||url.username||url.password||url.hash||url.search||isIP(url.hostname)||!url.hostname.includes(".")||url.hostname.endsWith(".")||typeof row.secret!=="string"||!/^[a-f0-9]{64}$/.test(row.secret))throw Error("Invalid webhook target");
  seen.add(row.tenantId);
  return {tenantId:row.tenantId,url:url.href,secret:row.secret};
 });
}
export function signWebhook(secret,timestamp,body){
 return "v1="+createHmac("sha256",Buffer.from(secret,"hex")).update(timestamp+".").update(body).digest("hex");
}
async function inTenant(pool,tenantId,operation){
 const client=await pool.connect();let discard=false;
 try{await client.query("BEGIN");await client.query("SELECT set_config('splitledger.tenant_id',$1,true)",[tenantId]);const result=await operation(client);await client.query("COMMIT");return result;}
 catch(error){try{await client.query("ROLLBACK");}catch{discard=true;}throw error;}
 finally{client.release(discard);}
}
export function claimWebhook(pool,tenantId){
 return inTenant(pool,tenantId,async client=>{
  await client.query("UPDATE sl_webhook_outbox SET state='dead',lease_id=NULL,lease_until=NULL WHERE tenant_id=$1 AND state='sending' AND lease_until<=now() AND attempts>=8",[tenantId]);
  const row=(await client.query(`WITH candidate AS (
    SELECT tenant_id,invoice_id,sequence FROM sl_webhook_outbox WHERE tenant_id=$1 AND attempts<8 AND
    ((state='pending' AND next_attempt_at<=now()) OR (state='sending' AND lease_until<=now()))
    ORDER BY next_attempt_at,invoice_id,sequence LIMIT 1 FOR UPDATE SKIP LOCKED
   ) UPDATE sl_webhook_outbox o SET state='sending',attempts=o.attempts+1,lease_id=$2,lease_until=now()+interval '60 seconds'
    FROM candidate c WHERE o.tenant_id=c.tenant_id AND o.invoice_id=c.invoice_id AND o.sequence=c.sequence
    RETURNING o.invoice_id,o.sequence::text,o.attempts,o.lease_id`,[tenantId,randomUUID()])).rows[0];
  if(!row)return null;
  const event=(await client.query("SELECT evidence,created_at FROM sl_payment_events WHERE tenant_id=$1 AND invoice_id=$2 AND sequence=$3",[tenantId,row.invoice_id,row.sequence])).rows[0];
  const e=event.evidence;
  return {...row,payload:{schema:"splitledger.webhook.v1",id:tenantId+":"+row.invoice_id+":"+row.sequence,type:"payment.confirmed",organizationId:tenantId,invoiceId:row.invoice_id,sequence:row.sequence,occurredAt:event.created_at,network:"preprod",invoiceOutput:e.invoiceOutput,paymentHash:e.paymentHash,evidenceDigest:e.evidenceDigest,confirmations:e.confirmations}};
 });
}
export function finishWebhook(pool,tenantId,row,success){
 const delay=Math.min(3600,30*2**(row.attempts-1));
 return inTenant(pool,tenantId,async client=>(await client.query(`UPDATE sl_webhook_outbox SET state=CASE WHEN $5 THEN 'delivered' WHEN attempts>=8 THEN 'dead' ELSE 'pending' END,
  delivered_at=CASE WHEN $5 THEN now() ELSE NULL END,next_attempt_at=now()+$6*interval '1 second',lease_id=NULL,lease_until=NULL
  WHERE tenant_id=$1 AND invoice_id=$2 AND sequence=$3 AND lease_id=$4 AND state='sending' AND lease_until>now() RETURNING state`,[tenantId,row.invoice_id,row.sequence,row.lease_id,success,delay])).rows[0]?.state??null);
}
// Only administrator-configured HTTPS destinations. Resolve IPv4 once and pin
// that address into the TLS request; no redirects, proxies, or response body.
export async function sendWebhook(target,payload,signal,{resolveHost=lookup,httpsRequest=request}={}){
 const url=new URL(target.url);
 const timeout=AbortSignal.timeout(10000),combined=signal?AbortSignal.any([signal,timeout]):timeout;
 if(combined.aborted)throw Error("Aborted");
 let onAbort,addresses;
 try{
  addresses=await Promise.race([resolveHost(url.hostname,{family:4,all:true}),new Promise((_,reject)=>{
   onAbort=()=>reject(Error("Aborted"));
   combined.addEventListener("abort",onAbort,{once:true});
   if(combined.aborted)onAbort();
  })]);
 }finally{if(onAbort)combined.removeEventListener("abort",onAbort);}
 if(!addresses.length||addresses.some(a=>!publicIPv4(a.address))||combined.aborted)throw Error("Destination unavailable");
 const address=addresses[0].address,body=JSON.stringify(payload),timestamp=String(Math.floor(Date.now()/1000));
 return new Promise((resolve,reject)=>{
  const req=httpsRequest(url,{method:"POST",agent:false,family:4,autoSelectFamily:false,rejectUnauthorized:true,servername:url.hostname,lookup:(_host,options,callback)=>options.all?callback(null,[{address,family:4}]):callback(null,address,4),signal:combined,headers:{"Content-Type":"application/json","Content-Length":Buffer.byteLength(body),"X-SplitLedger-Timestamp":timestamp,"X-SplitLedger-Signature":signWebhook(target.secret,timestamp,body),"X-SplitLedger-Event":payload.id}},res=>{
   const ok=res.statusCode>=200&&res.statusCode<300;
   resolve(ok);res.destroy();
  });
  req.on("error",reject);req.end(body);
 });
}
export function startWebhookRuntime(pool,{env=process.env,ledgerStatus=async()=>"ready",deliver=sendWebhook,log=()=>{}}={}){
 const controller=new AbortController();let state="not_enabled",targets=[];
 try{targets=webhookConfig(env);if(targets.length&&!pool)throw Error("Database required");}catch{state="misconfigured";targets=[];}
 const task=targets.length?(async()=>{
  state="starting";
  while(!controller.signal.aborted){
   let failures=0,processed=0;
   try{
    if(await ledgerStatus()!=="ready"){state="waiting_database";}
    else{
     for(const target of targets){
      if(controller.signal.aborted)break;
      try{
       const row=await claimWebhook(pool,target.tenantId);if(!row)continue;
       if(controller.signal.aborted)break;
       let ok=false;try{ok=await deliver(target,row.payload,controller.signal);}catch{}
       if(controller.signal.aborted)break;
       const outcome=await finishWebhook(pool,target.tenantId,row,ok);
       if(!ok||outcome!=="delivered")failures++;processed++;
      }catch{failures++;}
     }
     state=failures?"degraded":"running";
     log({event:"webhook_cycle",processed,failures});
    }
   }catch{state="degraded";}
   try{await sleep(5000,undefined,{signal:controller.signal});}catch{if(controller.signal.aborted)break;throw Error("Webhook timer failed");}
  }
 })().catch(()=>{state="failed";log({event:"webhook_failed"});}):Promise.resolve();
 return {status:()=>state,async stop(){controller.abort();await task;if(targets.length)state="stopped";}};
}
