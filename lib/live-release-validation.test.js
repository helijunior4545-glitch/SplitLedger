import test from "node:test";
import assert from "node:assert/strict";
import { validateLiveRelease,validatePreflight } from "./live-release-validation.js";
import { createLedgerCredential } from "./ledger-auth.js";
import { settlementDigest } from "./receipt.js";
const tenant="11111111-1111-4111-8111-111111111111",id="22222222-2222-4222-8222-222222222222";
const env={SPLITLEDGER_VALIDATE_ORIGIN:"https://splitledger.example",SPLITLEDGER_VALIDATE_ACCESS_KEY:createLedgerCredential(tenant).token,SPLITLEDGER_VALIDATE_INVOICE_ID:id,SPLITLEDGER_VALIDATE_REQUIRE_WEBHOOK:"1"};
const evidence={schema:"splitledger.settlement.v1",network:"preprod",invoiceOutput:"a".repeat(64)+"#0",paymentHash:"b".repeat(64),validatorHash:"c".repeat(56),validatorAddress:"addr_test1example",redeemerDataHash:"d".repeat(64),blockHash:"e".repeat(64),recordedAt:"2026-12-10T00:00:00Z",confirmations:8,agency:{address:"agency",invoicedLovelace:"1000000",receivedLovelace:"3000000"},collaborator:{address:"collaborator",invoicedLovelace:"1000000",receivedLovelace:"1000000"},depositLovelace:"2000000"};
evidence.evidenceDigest=settlementDigest(evidence);
const audit={organizationId:tenant,invoice:{id,state:"verified",network:"preprod",paymentHash:evidence.paymentHash,invoiceOutput:evidence.invoiceOutput,expectedPayouts:{agency:{address:"agency",lovelace:"1000000"},collaborator:{address:"collaborator",lovelace:"1000000"}}},truncated:false,observation:{status:"verified",confirmations:8,checked_at:new Date().toISOString()},eventCount:"4",events:[{kind:"issuance_prepared",sequence:"1"},{kind:"issuance_observed",sequence:"2"},{kind:"settlement_observed",sequence:"3"},{kind:"confirmation_reached",sequence:"4",evidence}],deliveries:[{sequence:"4",state:"delivered",delivered_at:"2026-12-10T00:01:00Z"}]};
function mock({current=evidence,stored=audit,validatorHash=evidence.validatorHash}={}){
 return async(url,options)=>{
  assert.equal(url.origin,env.SPLITLEDGER_VALIDATE_ORIGIN);assert.equal(options.redirect,"error");
  const respond=(body,status=200)=>new Response(JSON.stringify(body),{status});
  switch(url.pathname){
   case "/health/ready":return respond({status:"ok"});
   case "/api/platform":return respond({network:"preprod",validator:"ready",validatorHash,validatorAddress:evidence.validatorAddress,ledgerDatabase:"ready",provider:"configured",organizationAccess:"enabled",developerApi:"enabled",backgroundMonitoring:"running",webhookDelivery:"running"});
   case "/api/v1/operations":return respond({},options.headers.Authorization?200:401);
   case "/api/v1/audit":assert.equal(options.headers.Authorization,"Bearer "+env.SPLITLEDGER_VALIDATE_ACCESS_KEY);return respond(stored);
   case "/api/receipt":assert.equal(options.headers.Authorization,undefined);return respond(current);
   default:throw Error("unexpected endpoint");
  }
 };
}
test("live check requires fresh matching evidence and optional delivered outbox",async()=>{
 const accepted=await validateLiveRelease(env,mock());assert.equal(accepted.status,"passed");assert.equal(accepted.acceptance,"manual_required");
 assert.equal(accepted.validatorHash,evidence.validatorHash);
 assert.equal((await validateLiveRelease(env,mock({validatorHash:"f".repeat(56)}))).status,"failed");
 assert.equal((await validateLiveRelease(env,mock({stored:{...audit,invoice:{...audit.invoice,expectedPayouts:null}}}))).status,"failed");
 assert.equal((await validateLiveRelease(env,mock({stored:{...audit,observation:{...audit.observation,checked_at:"2020-01-01T00:00:00Z"}}}))).status,"failed");
 const incompleteAudit={...audit,events:audit.events.slice(1),eventCount:"3"};
 const incompleteResult=await validateLiveRelease(env,mock({stored:incompleteAudit}));
 assert.equal(incompleteResult.status,"failed");
 for(const current of [{...evidence,confirmations:7},{...evidence,blockHash:"f".repeat(64)}])assert.equal((await validateLiveRelease(env,mock({current}))).status,"failed");
 assert.equal((await validateLiveRelease(env,mock({stored:{...audit,deliveries:[]}}))).status,"failed");
 assert.equal((await validateLiveRelease(env,mock({stored:{...audit,organizationId:id}}))).status,"failed");
});
test("missing configuration fails without contacting a server or leaking secret",async()=>{
 const report=await validateLiveRelease({...env,SPLITLEDGER_VALIDATE_ORIGIN:"http://localhost"},async()=>assert.fail("network"));
 assert.equal(report.status,"failed");assert.ok(!JSON.stringify(report).includes(env.SPLITLEDGER_VALIDATE_ACCESS_KEY));
});

test("preflight distinguishes public readiness, missing authentication and broken release assets",async()=>{
 const release="a".repeat(24);
 const platform={network:"preprod",validator:"ready",validatorHash:"b".repeat(56),validatorAddress:"addr_test1example",assetRelease:release,ledgerDatabase:"ready",provider:"configured",organizationAccess:"enabled",developerApi:"enabled",backgroundMonitoring:"running",webhookDelivery:"running"};
 const pages=Object.fromEntries([["/",["landing.css","landing.js"]],["/account",["landing.css","account.js","theme.css","theme.js"]],["/workspace",["style.css","app.js","theme.css","theme.js"]],["/pay",["style.css","checkout.js","theme.css","theme.js"]],["/verify",["landing.css","verify.js","theme.css","theme.js"]],["/batches",["landing.css","batches.css","batches.js","theme.css","theme.js"]]]);
 const transport=({broken=false,missingAsset=null}={})=>async(url,options)=>{
  assert.equal(options.redirect,"error");assert.equal(options.method,"GET");
  if(url.pathname==="/api/v1/operations")return new Response(JSON.stringify({rows:[],summary:{total_count:"0"}}),{status:options.headers.Authorization?200:401});
  assert.equal(options.headers.Authorization,undefined);
  if(url.pathname.startsWith("/health/"))return Response.json({status:"ok"});
  if(url.pathname==="/api/platform")return Response.json(platform);
  if(pages[url.pathname]){
   const prefix="/assets/"+(broken&&url.pathname==="/batches"?"c".repeat(24):release)+"/";
   return new Response(pages[url.pathname].map(file=>file.endsWith(".css")?'<link href="'+prefix+file+'">':'<script src="'+prefix+file+'"></script>').join(""),{headers:{"content-type":"text/html","cache-control":"no-store"}});
  }
  if(url.pathname.startsWith("/assets/"))return new Response("asset",{status:missingAsset&&url.pathname.endsWith("/"+missingAsset)?404:200,headers:{"content-type":url.pathname.endsWith(".css")?"text/css":url.pathname.endsWith(".js")?"text/javascript":url.pathname.endsWith(".webp")?"image/webp":"image/svg+xml","cache-control":"immutable","x-content-type-options":"nosniff"}});
  throw Error("Unexpected URL");
 };
 assert.equal((await validatePreflight(env,transport())).status,"passed");
 assert.equal((await validatePreflight({...env,SPLITLEDGER_VALIDATE_ACCESS_KEY:""},transport())).status,"blocked");
 assert.equal((await validatePreflight(env,transport({broken:true}))).status,"failed");
 for(const missingAsset of ["batch-csv.js","theme.js","verification-glass.webp","settlement-network.svg","settlement-atlas.svg"])assert.equal((await validatePreflight(env,transport({missingAsset}))).status,"failed");
});

test("pilot requires matching payouts, confirmed accounting and recovered delivery",async()=>{
 const confirmedAt="2026-12-10T00:00:00Z",recoveredAt="2026-12-10T00:00:30Z";
 const stored={
  ...audit,
  invoice:{...audit.invoice,customerReference:"customer-42",orderReference:"order-1",
   expectedPayouts:{agency:{address:"agency",lovelace:"1000000"},collaborator:{address:"collaborator",lovelace:"1000000"}}},
  events:[...audit.events.slice(0,-1),{...audit.events.at(-1),created_at:confirmedAt}],
  deliveries:[{...audit.deliveries[0],recoveries:1}],
  recoveries:[{sequence:"4",recovery:1,previous_attempts:8,created_at:recoveredAt}],
  posting:{sequence:"4",externalReference:"ERP-42",recordedAt:"2026-12-10T00:00:55Z",needsReview:false},
 };
 const pilotEnv={...env,SPLITLEDGER_VALIDATE_REQUIRE_WEBHOOK:"0",SPLITLEDGER_VALIDATE_POSTING_REFERENCE:"ERP-42"};
 const run=(record,config=pilotEnv)=>validateLiveRelease(config,mock({stored:record}),{pilot:true});
 const accepted=await run(stored);
 assert.equal(accepted.status,"passed");
 assert.equal(accepted.mode,"read_only_pilot");
 assert.equal(accepted.acceptance,"manual_required");
 assert.ok(!JSON.stringify(accepted).includes("ERP-42"));
 for(const record of [
  {...stored,posting:null},
  {...stored,posting:{...stored.posting,sequence:"3"}},
  {...stored,posting:{...stored.posting,needsReview:true}},
  {...stored,posting:{...stored.posting,recordedAt:"2026-12-09T00:00:00Z"}},
  {...stored,deliveries:[]},
  {...stored,recoveries:[]},
  {...stored,recoveries:[{...stored.recoveries[0],created_at:"2026-12-11T00:00:00Z"}]},
  {...stored,invoice:{...stored.invoice,orderReference:null}},
  {...stored,invoice:{...stored.invoice,expectedPayouts:{...stored.invoice.expectedPayouts,agency:{address:"other",lovelace:"1000000"}}}},
 ])assert.equal((await run(record)).status,"failed");
 assert.equal((await run(stored,{...pilotEnv,SPLITLEDGER_VALIDATE_POSTING_REFERENCE:"ERP-duplicate"})).status,"failed");
});

test("release evidence rejects coercion, ambiguous sequence and invalid webhook configuration",async()=>{
 for(const value of ["8",8.5,null]){
  assert.equal((await validateLiveRelease(env,mock({current:{...evidence,confirmations:value}}))).status,"failed");
  assert.equal((await validateLiveRelease(env,mock({stored:{...audit,observation:{...audit.observation,confirmations:value}}}))).status,"failed");
  const events=audit.events.map(e=>e.kind==="confirmation_reached"?{...e,evidence:{...e.evidence,confirmations:value}}:e);
  assert.equal((await validateLiveRelease(env,mock({stored:{...audit,events}}))).status,"failed");
 }
 for(const events of [
  [audit.events[1],audit.events[0],...audit.events.slice(2)],
  audit.events.map((e,i)=>i===1?{...e,sequence:"1"}:e),
  [...audit.events,{kind:"rollback_observed",sequence:"5"}]
 ])assert.equal((await validateLiveRelease(env,mock({stored:{...audit,events,eventCount:String(events.length)}}))).status,"failed");
 const invalid={...env,SPLITLEDGER_VALIDATE_REQUIRE_WEBHOOK:"yes"};
 const noNetwork=()=>assert.fail("Invalid config must fail before network");
 assert.equal((await validateLiveRelease(invalid,noNetwork)).status,"failed");
 assert.equal((await validatePreflight(invalid,noNetwork)).status,"failed");
});
