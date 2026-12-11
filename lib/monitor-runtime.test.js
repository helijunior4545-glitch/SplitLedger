import test from "node:test";
import assert from "node:assert/strict";
import { monitorConfig,startMonitorRuntime } from "./monitor-runtime.js";
import { preprodProviderConfig } from "./preprod.js";
const a={tenantId:"11111111-1111-4111-8111-111111111111",subject:"service"};
const env={SPLITLEDGER_MONITOR_ENABLED:"1",BLOCKFROST_PROJECT_ID:"preprodTest",SPLITLEDGER_MONITOR_ACTORS:JSON.stringify([a])};
test("monitor config is explicitly enabled and bounded",()=>{
 assert.equal(monitorConfig({}),null);
 assert.equal(monitorConfig(env).limit,3);
 for(const extra of [{SPLITLEDGER_MONITOR_BATCH_SIZE:"6"},{BLOCKFROST_PROJECT_ID:"mainnetFake"},{SPLITLEDGER_MONITOR_ACTORS:"[]"},{SPLITLEDGER_MONITOR_INTERVAL_MS:"1"}])assert.throws(()=>monitorConfig({...env,...extra}));
});
test("Demeter selects the fixed Preprod endpoint and validates its DNS-safe key",()=>{
 const key="blockfrost-test-key",entry={...env,BLOCKFROST_PROVIDER:"demeter",BLOCKFROST_PROJECT_ID:key};
 const host="cardano-preprod.blockfrost-m1.dmtr.host";
 assert.deepEqual(preprodProviderConfig(key,"demeter"),{endpoint:"https://"+host});
 assert.ok(!JSON.stringify(preprodProviderConfig(key,"demeter")).includes(key));
 assert.deepEqual(preprodProviderConfig("preprodTest","blockfrost"),{endpoint:"https://cardano-preprod.blockfrost.io/api/v0"});
 assert.equal(monitorConfig(entry).projectId,key);
 assert.equal(preprodProviderConfig("blockfrost.invalid.example","demeter"),null);
 assert.equal(preprodProviderConfig("mainnetTest","blockfrost"),null);
 assert.throws(()=>monitorConfig({...entry,BLOCKFROST_PROVIDER:"unknown"}));
});
test("runtime reports disabled and misconfigured without attempting work",async()=>{
 const disabled=startMonitorRuntime(null,{env:{}});
 assert.equal(disabled.status(),"not_enabled");await disabled.stop();
 const invalid=startMonitorRuntime(null,{env});
 assert.equal(invalid.status(),"misconfigured");await invalid.stop();
});
test("runtime supervises cycle, lease contention, provider failure and shutdown",async()=>{
 let callbacks;
 const runtime=startMonitorRuntime({},{
  env,ledgerStatus:async()=>"ready",
  loop:async(_,__,options)=>{callbacks=options;await new Promise(resolve=>options.signal.addEventListener("abort",resolve,{once:true}));},
  lease:async(_,__,operation,signal)=>operation(signal),
  batch:async()=>[{status:"verified"}]
 });
 assert.equal(runtime.status(),"starting");
 assert.deepEqual(await callbacks.batch({},a,{}),[{status:"verified"}]);
 callbacks.onCycle({checked:1,failures:0});assert.equal(runtime.status(),"running");
 callbacks.onCycle({checked:0,failures:0,busy:1});assert.equal(runtime.status(),"standby");
 callbacks.onCycle({checked:0,failures:1});assert.equal(runtime.status(),"degraded");
 await runtime.stop();assert.equal(runtime.status(),"stopped");
});
