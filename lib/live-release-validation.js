import { parseInvoiceOutput,settlementDigest } from "../lib/receipt.js";
import { publicOrigin } from "../lib/enterprise-identity.js";
import { parseLedgerAuthorization } from "../lib/ledger-auth.js";

export async function validateLiveRelease(env=process.env,transport=fetch){
 const checks=[];
 const report=(name,status)=>{checks.push({name,status});};
 const requireCheck=(name,value)=>{report(name,value?"passed":"failed");if(!value)throw Error(name);};
 try{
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
  const event=audit.events.findLast(e=>e.kind==="confirmation_reached"),stored=event?.evidence;
  requireCheck("stored confirmation evidence",Boolean(stored&&stored.schema==="splitledger.settlement.v1"&&stored.confirmations>=8&&stored.paymentHash===audit.invoice.paymentHash&&stored.invoiceOutput===audit.invoice.invoiceOutput));
  parseInvoiceOutput(stored.invoiceOutput);
  requireCheck("stored evidence digest",settlementDigest(stored)===stored.evidenceDigest);
  const receipt=await read("/api/receipt?"+new URLSearchParams({invoiceOutput:stored.invoiceOutput,paymentHash:stored.paymentHash}));
  requireCheck("current Preprod settlement",receipt.network==="preprod"&&receipt.invoiceOutput===stored.invoiceOutput&&receipt.paymentHash===stored.paymentHash&&receipt.confirmations>=8&&settlementDigest(receipt)===receipt.evidenceDigest&&receipt.evidenceDigest===stored.evidenceDigest);
  requireCheck("monitor running",platform.backgroundMonitoring==="running");
  if(env.SPLITLEDGER_VALIDATE_REQUIRE_WEBHOOK==="1"){
   requireCheck("webhook configured",["running","degraded"].includes(platform.webhookDelivery));
   requireCheck("outbox delivery recorded",Array.isArray(audit.deliveries)&&audit.deliveries.some(d=>d.sequence===event.sequence&&d.state==="delivered"&&d.delivered_at));
   report("independent receiver verification","manual_required");
  }else report("webhook delivery","not_requested");
  return {schema:"splitledger.release-check.v1",mode:"read_only_live",status:"passed",checkedAt:new Date().toISOString(),checks,invoiceOutput:stored.invoiceOutput,paymentHash:stored.paymentHash,evidenceDigest:stored.evidenceDigest,confirmations:receipt.confirmations};
 }catch{
  if(!checks.some(c=>c.status==="failed"))report("request or configuration","failed");
  return {schema:"splitledger.release-check.v1",mode:"read_only_live",status:"failed",checkedAt:new Date().toISOString(),checks};
 }
}
