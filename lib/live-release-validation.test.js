import test from "node:test";
import assert from "node:assert/strict";
import { validateLiveRelease } from "./live-release-validation.js";
import { createLedgerCredential } from "./ledger-auth.js";
import { settlementDigest } from "./receipt.js";
const tenant="11111111-1111-4111-8111-111111111111",id="22222222-2222-4222-8222-222222222222";
const env={SPLITLEDGER_VALIDATE_ORIGIN:"https://splitledger.example",SPLITLEDGER_VALIDATE_ACCESS_KEY:createLedgerCredential(tenant).token,SPLITLEDGER_VALIDATE_INVOICE_ID:id,SPLITLEDGER_VALIDATE_REQUIRE_WEBHOOK:"1"};
const evidence={schema:"splitledger.settlement.v1",network:"preprod",invoiceOutput:"a".repeat(64)+"#0",paymentHash:"b".repeat(64),validatorHash:"c".repeat(56),validatorAddress:"addr_test1example",redeemerDataHash:"d".repeat(64),blockHash:"e".repeat(64),recordedAt:"2026-12-10T00:00:00Z",confirmations:8,agency:{address:"agency",invoicedLovelace:"1000000",receivedLovelace:"3000000"},collaborator:{address:"collaborator",invoicedLovelace:"1000000",receivedLovelace:"1000000"},depositLovelace:"2000000"};
evidence.evidenceDigest=settlementDigest(evidence);
const audit={organizationId:tenant,invoice:{id,state:"verified",network:"preprod",paymentHash:evidence.paymentHash,invoiceOutput:evidence.invoiceOutput},truncated:false,eventCount:"1",events:[{kind:"confirmation_reached",sequence:"4",evidence}],deliveries:[{sequence:"4",state:"delivered",delivered_at:"2026-12-10T00:01:00Z"}]};
function mock({current=evidence,stored=audit}={}){
 return async(url,options)=>{
  assert.equal(url.origin,env.SPLITLEDGER_VALIDATE_ORIGIN);assert.equal(options.redirect,"error");
  const respond=(body,status=200)=>new Response(JSON.stringify(body),{status});
  switch(url.pathname){
   case "/health/ready":return respond({status:"ok"});
   case "/api/platform":return respond({network:"preprod",validator:"ready",ledgerDatabase:"ready",provider:"configured",organizationAccess:"enabled",developerApi:"enabled",backgroundMonitoring:"running",webhookDelivery:"running"});
   case "/api/v1/operations":return respond({},options.headers.Authorization?200:401);
   case "/api/v1/audit":assert.equal(options.headers.Authorization,"Bearer "+env.SPLITLEDGER_VALIDATE_ACCESS_KEY);return respond(stored);
   case "/api/receipt":assert.equal(options.headers.Authorization,undefined);return respond(current);
   default:throw Error("unexpected endpoint");
  }
 };
}
test("live check requires fresh matching evidence and optional delivered outbox",async()=>{
 assert.equal((await validateLiveRelease(env,mock())).status,"passed");
 for(const current of [{...evidence,confirmations:7},{...evidence,blockHash:"f".repeat(64)}])assert.equal((await validateLiveRelease(env,mock({current}))).status,"failed");
 assert.equal((await validateLiveRelease(env,mock({stored:{...audit,deliveries:[]}}))).status,"failed");
 assert.equal((await validateLiveRelease(env,mock({stored:{...audit,organizationId:id}}))).status,"failed");
});
test("missing configuration fails without contacting a server or leaking secret",async()=>{
 const report=await validateLiveRelease({...env,SPLITLEDGER_VALIDATE_ORIGIN:"http://localhost"},async()=>assert.fail("network"));
 assert.equal(report.status,"failed");assert.ok(!JSON.stringify(report).includes(env.SPLITLEDGER_VALIDATE_ACCESS_KEY));
});
