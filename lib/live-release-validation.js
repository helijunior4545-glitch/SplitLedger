import { parseInvoiceOutput,settlementDigest } from "../lib/receipt.js";
import { publicOrigin } from "../lib/enterprise-identity.js";
import { parseLedgerAuthorization } from "../lib/ledger-auth.js";

const validWebhookFlag=value=>value===undefined||value==="0"||value==="1";
const confirmed=value=>Number.isSafeInteger(value)&&value>=8;

// Public deployment checks deliberately work without an account key or invoice.
export async function validatePreflight(env=process.env,transport=fetch){
 const checks=[],assets=new Set();
 const report=(name,status)=>checks.push({name,status});
 if(!validWebhookFlag(env.SPLITLEDGER_VALIDATE_REQUIRE_WEBHOOK)){report("webhook validation flag","failed");return {schema:"splitledger.preflight.v1",status:"failed",checks};}
 let origin;
 try{origin=publicOrigin(env.SPLITLEDGER_VALIDATE_ORIGIN);if(!origin)throw Error("Missing origin");}
 catch{report("exact HTTPS origin","failed");return {schema:"splitledger.preflight.v1",status:"failed",checks};}
 async function check(name,operation){
  try{const result=await operation();report(name,result===true?"passed":result==="blocked"?"blocked":"failed");}
  catch{report(name,"failed");}
 }
 const get=(path,headers={})=>transport(new URL(path,origin),{method:"GET",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(15000),headers});
 const json=async(path)=>{const response=await get(path);if(!response.ok)throw Error("Unavailable");return response.json();};
 let platform;
 await check("public liveness",async()=>(await json("/health/live")).status==="ok");
 await check("runtime readiness",async()=>(await json("/health/ready")).status==="ok");
 await check("platform configuration response",async()=>{platform=await json("/api/platform");return platform.network==="preprod"&&/^[a-f0-9]{24}$/.test(platform.assetRelease??"");});
 if(platform){
  await check("compiled validator identity",async()=>platform.validator==="ready"&&/^[a-f0-9]{56}$/.test(platform.validatorHash??"")&&typeof platform.validatorAddress==="string"&&platform.validatorAddress.startsWith("addr_test1"));
  for(const [name,ok] of [["database ready",platform.ledgerDatabase==="ready"],["provider configured (not connectivity)",platform.provider==="configured"],["organization access",platform.organizationAccess==="enabled"],["developer API enabled",platform.developerApi==="enabled"],["monitor reports running",platform.backgroundMonitoring==="running"]])report(name,ok?"passed":"blocked");
  if(env.SPLITLEDGER_VALIDATE_REQUIRE_WEBHOOK==="1")report("webhook worker reports running",platform.webhookDelivery==="running"?"passed":"blocked");
 }
 const expectedPages=[["/",["landing.css","landing.js"]],["/account",["landing.css","account.js","theme.css","theme.js"]],["/workspace",["style.css","app.js","theme.css","theme.js"]],["/pay",["style.css","checkout.js","theme.css","theme.js"]],["/verify",["landing.css","verify.js","theme.css","theme.js"]],["/batches",["landing.css","batches.css","batches.js","theme.css","theme.js"]]];
 for(const [path,files] of expectedPages)await check("page "+path+" release assets",async()=>{
  const response=await get(path);
  if(!response.ok||!response.headers.get("content-type")?.includes("text/html")||!response.headers.get("cache-control")?.includes("no-store"))return false;
  const html=await response.text(),release=platform?.assetRelease;
  if(!release)return false;
  for(const file of files){
   const attribute=file.endsWith(".css")?"href":"src";
   const uri="/assets/"+release+"/"+file;
   if(!html.includes(attribute+'="'+uri+'"'))return false;
   assets.add(uri);
  }
  return true;
 });
 if(platform?.assetRelease&&/^[a-f0-9]{24}$/.test(platform.assetRelease)){
  for(const file of ["wallet.js","invoice.js","ledger.js","batch-csv.js","art/settlement-atlas.svg","art/settlement-network.svg","art/settlement-panorama.webp","art/verification-glass.webp","icons/git-fork.svg","icons/wallet.svg","icons/building-bank.svg","icons/sparkles.svg","icons/receipt.svg","icons/circle-check.svg","icons/arrows-split.svg","icons/cloud-off.svg","icons/alert-triangle.svg","icons/moon.svg","icons/sun.svg"])assets.add("/assets/"+platform.assetRelease+"/"+file);
 }
 for(const path of assets)await check("immutable asset "+path.split("/").at(-1),async()=>{
  const response=await get(path),type=path.endsWith(".css")?"text/css":path.endsWith(".js")?"text/javascript":path.endsWith(".webp")?"image/webp":"image/svg+xml";
  const ok=response.ok&&response.headers.get("content-type")?.includes(type)&&response.headers.get("cache-control")?.includes("immutable")&&response.headers.get("x-content-type-options")==="nosniff";
  await response.body?.cancel();return Boolean(ok);
 });
 if(platform?.developerApi==="enabled"){
  await check("anonymous developer API denied",async()=>(await get("/api/v1/operations")).status===401);
  await check("authenticated operations",async()=>{
   if(!env.SPLITLEDGER_VALIDATE_ACCESS_KEY)return "blocked";
   const authorization="Bearer "+env.SPLITLEDGER_VALIDATE_ACCESS_KEY;
   parseLedgerAuthorization(authorization);
   const response=await get("/api/v1/operations?limit=1",{Authorization:authorization});
   if(!response.ok)return false;
   const body=await response.json();
   return Array.isArray(body.rows)&&typeof body.summary?.total_count==="string"&&body.rows.length<=1;
  });
 }
 report("funded settlement acceptance","manual_required");
 const status=checks.some(c=>c.status==="failed")?"failed":checks.some(c=>c.status==="blocked")?"blocked":"passed";
 return {schema:"splitledger.preflight.v1",status,checkedAt:new Date().toISOString(),assetRelease:/^[a-f0-9]{24}$/.test(platform?.assetRelease??"")?platform.assetRelease:null,checks};
}

export async function validateLiveRelease(env=process.env,transport=fetch,{pilot=false}={}){
 const checks=[];
 const report=(name,status)=>{checks.push({name,status});};
 const requireCheck=(name,value)=>{report(name,value?"passed":"failed");if(!value)throw Error(name);};
 try{
  requireCheck("webhook validation flag",validWebhookFlag(env.SPLITLEDGER_VALIDATE_REQUIRE_WEBHOOK));
  const origin=publicOrigin(env.SPLITLEDGER_VALIDATE_ORIGIN);
  const authorization="Bearer "+env.SPLITLEDGER_VALIDATE_ACCESS_KEY;
  const credential=parseLedgerAuthorization(authorization);
  const id=env.SPLITLEDGER_VALIDATE_INVOICE_ID;
  requireCheck("configuration",Boolean(origin&&typeof id==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)));
  const read=async(path,expected=200,authenticated=false)=>{
   const response=await transport(new URL(path,origin),{redirect:"error",cache:"no-store",signal:AbortSignal.timeout(15000),headers:authenticated?{Authorization:authorization}:{}});
   requireCheck(path.split("?")[0]+" HTTP "+expected,response.status===expected);
   if(expected!==200)return null;
   return response.json();
  };
  const ready=await read("/health/ready");
  requireCheck("runtime readiness",ready.status==="ok");
  const platform=await read("/api/platform");
  requireCheck("configured platform",platform.network==="preprod"&&platform.validator==="ready"&&platform.ledgerDatabase==="ready"&&platform.provider==="configured"&&platform.organizationAccess==="enabled"&&platform.developerApi==="enabled");
  await read("/api/v1/operations",401);
  await read("/api/v1/operations?limit=1",200,true);
  const audit=await read("/api/v1/audit?"+new URLSearchParams({id}),200,true);
  requireCheck("tenant-scoped ledger",audit.organizationId===credential.tenantId&&audit.invoice?.id===id&&audit.invoice?.state==="verified"&&audit.invoice?.network==="preprod");
  requireCheck("audit complete",audit.truncated===false&&Array.isArray(audit.events)&&BigInt(audit.eventCount)===BigInt(audit.events.length));
  requireCheck("ordered unique event sequences",audit.events.every((e,i)=>typeof e.sequence==="string"&&/^[1-9][0-9]{0,18}$/.test(e.sequence)&&(!i||BigInt(e.sequence)>BigInt(audit.events[i-1].sequence))));
  const event=audit.events.at(-1),stored=event?.evidence;
  requireCheck("latest event is confirmation",event?.kind==="confirmation_reached");
  const kinds=audit.events.map(e=>e.kind);
  const required=["issuance_prepared","issuance_observed","settlement_observed","confirmation_reached"];
  requireCheck("enterprise issuance and settlement history",required.every((kind,i)=>kinds.indexOf(kind)>=0&&(!i||kinds.indexOf(kind)>kinds.indexOf(required[i-1]))));
  const observed=audit.observation,age=Date.now()-Date.parse(observed?.checked_at);
  requireCheck("recent ledger observation",observed?.status==="verified"&&confirmed(observed.confirmations)&&Number.isFinite(age)&&age>=-30000&&age<=300000);
  requireCheck("stored confirmation evidence",Boolean(stored&&stored.schema==="splitledger.settlement.v1"&&confirmed(stored.confirmations)&&stored.paymentHash===audit.invoice.paymentHash&&stored.invoiceOutput===audit.invoice.invoiceOutput));
  parseInvoiceOutput(stored.invoiceOutput);
  requireCheck("stored evidence digest",settlementDigest(stored)===stored.evidenceDigest);
  const receipt=await read("/api/receipt?"+new URLSearchParams({invoiceOutput:stored.invoiceOutput,paymentHash:stored.paymentHash}));
  requireCheck("validator identity matches deployed runtime",/^[a-f0-9]{56}$/.test(platform.validatorHash??"")&&typeof platform.validatorAddress==="string"&&platform.validatorAddress.startsWith("addr_test1")&&receipt.validatorHash===platform.validatorHash&&receipt.validatorAddress===platform.validatorAddress);
  requireCheck("current Preprod settlement",receipt.network==="preprod"&&receipt.invoiceOutput===stored.invoiceOutput&&receipt.paymentHash===stored.paymentHash&&confirmed(receipt.confirmations)&&settlementDigest(receipt)===receipt.evidenceDigest&&receipt.evidenceDigest===stored.evidenceDigest);
  requireCheck("both ledger payouts match Preprod",["agency","collaborator"].every(role=>{
   const expected=audit.invoice.expectedPayouts?.[role], payout=receipt[role];
   return expected?.address===payout.address&&expected?.lovelace===payout.invoicedLovelace;
  }));
  requireCheck("monitor running",platform.backgroundMonitoring==="running");
  if(pilot||env.SPLITLEDGER_VALIDATE_REQUIRE_WEBHOOK==="1"){
   requireCheck("webhook configured",["running","degraded"].includes(platform.webhookDelivery));
   requireCheck("outbox delivery recorded",Array.isArray(audit.deliveries)&&audit.deliveries.some(d=>d.sequence===event.sequence&&d.state==="delivered"&&d.delivered_at));
   report("independent receiver verification","manual_required");
  }else report("webhook delivery","not_requested");
  if(pilot){
   const expectedReference=env.SPLITLEDGER_VALIDATE_POSTING_REFERENCE;
   const posting=audit.posting;
   const confirmedAt=Date.parse(event.created_at),postedAt=Date.parse(posting?.recordedAt);
   const delivered=audit.deliveries.find(d=>d.sequence===event.sequence&&d.state==="delivered");
   const deliveredAt=Date.parse(delivered.delivered_at);
   requireCheck("registered customer and order references",Boolean(audit.invoice.customerReference?.trim()&&audit.invoice.orderReference?.trim()));
   requireCheck("current accounting posting",Boolean(expectedReference&&posting?.externalReference===expectedReference&&posting.sequence===event.sequence&&posting.needsReview===false&&Number.isFinite(confirmedAt)&&postedAt>=confirmedAt));
   const recoveries=Array.isArray(audit.recoveries)?audit.recoveries.filter(r=>r.sequence===event.sequence):[];
   requireCheck("recovered confirmation delivery",Number.isSafeInteger(delivered.recoveries)&&delivered.recoveries>0&&
    recoveries.length===delivered.recoveries&&recoveries.every((r,i)=>{
     const recoveredAt=Date.parse(r.created_at);
     return r.recovery===i+1&&r.previous_attempts===8&&recoveredAt>=confirmedAt&&recoveredAt<=deliveredAt;
    }));
   report("receiver deduplication and accounting journal","manual_required");
  }
  report("funded wallet authorization and automatic monitor provenance","manual_required");
  return {schema:"splitledger.release-check.v1",mode:pilot?"read_only_pilot":"read_only_live",status:"passed",acceptance:"manual_required",checkedAt:new Date().toISOString(),checks,validatorHash:receipt.validatorHash,invoiceOutput:stored.invoiceOutput,paymentHash:stored.paymentHash,evidenceDigest:stored.evidenceDigest,confirmations:receipt.confirmations};
 }catch{
  if(!checks.some(c=>c.status==="failed"))report("request or configuration","failed");
  return {schema:"splitledger.release-check.v1",mode:pilot?"read_only_pilot":"read_only_live",status:"failed",checkedAt:new Date().toISOString(),checks};
 }
}
