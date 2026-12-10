import { setTimeout as sleep } from "node:timers/promises";
import { monitorTenant } from "./settlement-monitor.js";

export function validateMonitorConfig(config) {
  if (!Array.isArray(config.actors) || config.actors.length<1 || config.actors.length>100) throw Error("Configure 1–100 trusted monitor actors");
  const ids=new Set();
  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  for(const actor of config.actors){
    if(!actor || typeof actor.tenantId!=="string" || !uuid.test(actor.tenantId) ||
       typeof actor.subject!=="string" || !actor.subject.trim() || actor.subject.length>255 || ids.has(actor.tenantId)) throw Error("Invalid or duplicate monitor actor");
    ids.add(actor.tenantId);
  }
  const intervalMs=config.intervalMs??30000,maximumBackoffMs=config.maximumBackoffMs??300000;
  if(!Number.isSafeInteger(intervalMs)||intervalMs<5000||intervalMs>300000||
     !Number.isSafeInteger(maximumBackoffMs)||maximumBackoffMs<intervalMs||maximumBackoffMs>3600000) throw Error("Invalid monitor timing");
  return {actors:config.actors.map(({tenantId,subject})=>({tenantId,subject})),intervalMs,maximumBackoffMs};
}

// Internal supervised process loop. Trusted actors come from server configuration.
// One batch at a time; a failed tenant does not prevent checking the others.
export async function runMonitorLoop(pool, config, { signal, batch=monitorTenant, pause=sleep, onCycle=()=>{} }={}) {
  const {actors,intervalMs,maximumBackoffMs}=validateMonitorConfig(config);
  if (!signal || typeof signal.aborted!=="boolean") throw Error("An abort signal is required");
  let delay=intervalMs;
  while(!signal.aborted){
    let failures=0,checked=0,busy=0;
    for(const actor of actors){
      if(signal.aborted)break;
      try {
        const rows=await batch(pool,actor,{projectId:config.projectId,minimumConfirmations:config.minimumConfirmations??8,limit:config.limit??10,signal});
        if(rows===null){busy++;continue;}
        checked+=rows.length;
        if(rows.some(row=>row.status==="provider_unavailable"))failures++;
      }catch{failures++;}
    }
    if(signal.aborted)break;
    // Structured counters only; never emit credentials, tenant data or raw provider errors.
    onCycle({checked,failures,...(busy?{busy}:{})});
    delay=failures?Math.min(maximumBackoffMs,delay*2):intervalMs;
    try{await pause(delay,undefined,{signal});}catch(error){if(signal.aborted)return;throw error;}
  }
}
