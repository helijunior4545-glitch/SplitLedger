import test from "node:test";
import assert from "node:assert/strict";
import { validateMonitorConfig,runMonitorLoop } from "./monitor-loop.js";
const a={tenantId:"11111111-1111-4111-8111-111111111111",subject:"service-a"};
const b={tenantId:"22222222-2222-4222-8222-222222222222",subject:"service-b"};
test("monitor rejects duplicate tenants and unsafe intervals",()=>{
 assert.throws(()=>validateMonitorConfig({actors:[a,a]}));
 assert.throws(()=>validateMonitorConfig({actors:[a],intervalMs:100}));
 assert.throws(()=>validateMonitorConfig({actors:[{...a,subject:""}]}));
});
test("monitor isolates tenant failures and applies bounded backoff",async()=>{
 const control=new AbortController(),calls=[],delays=[],cycles=[];
 await runMonitorLoop(null,{actors:[a,b],intervalMs:5000,maximumBackoffMs:10000},{
  signal:control.signal,batch:async(_,actor)=>{calls.push(actor.tenantId);if(actor===a||actor.tenantId===a.tenantId)throw Error("outage");return [{status:"verified"}];},
  pause:async ms=>{delays.push(ms);if(delays.length===2)control.abort();},
  onCycle:value=>cycles.push(value)
 });
 assert.deepEqual(calls,[a.tenantId,b.tenantId,a.tenantId,b.tenantId]);
 assert.deepEqual(delays,[10000,10000]);assert.deepEqual(cycles,[{checked:1,failures:1},{checked:1,failures:1}]);
});
test("monitor returns to normal cadence after recovery",async()=>{
 const control=new AbortController(),delays=[];let first=true;
 await runMonitorLoop(null,{actors:[a],intervalMs:5000},{
  signal:control.signal,batch:async()=>{const status=first?"provider_unavailable":"verified";first=false;return [{status}];},
  pause:async ms=>{delays.push(ms);if(delays.length===2)control.abort();}
 });
 assert.deepEqual(delays,[10000,5000]);
});
test("monitor stops before another tenant after abort",async()=>{
 const control=new AbortController();let n=0;
 await runMonitorLoop(null,{actors:[a,b]},{signal:control.signal,batch:async()=>{n++;control.abort();return [];}});
 assert.equal(n,1);
});
