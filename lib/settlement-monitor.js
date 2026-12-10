import { createHash } from "node:crypto";
import { ReceiptError } from "./receipt.js";
import { appendPaymentEvent } from "./payment-repository.js";
import { inspectInvoice } from "./wallet-flow.js";

export const activePaymentStates = ["issuing","issued","confirming","verified","rolled_back"];
const hash = /^[a-f0-9]{64}$/;
const review = () => ({status:"review_required"});
export function planObservation(invoice, observed, minimumConfirmations) {
  if (!Number.isSafeInteger(minimumConfirmations) || minimumConfirmations < 1) throw Error("Invalid confirmation policy");
  if (!activePaymentStates.includes(invoice.state)) return review();
  if (!observed || observed.reference !== invoice.invoice_output ||
      observed.agencyAddress !== invoice.agency_address || observed.collaboratorAddress !== invoice.collaborator_address ||
      observed.agencyAmount !== String(invoice.agency_lovelace) || observed.collaboratorAmount !== String(invoice.collaborator_lovelace)) return review();
  const base = {network:"preprod",invoiceOutput:invoice.invoice_output};
  const event = (status,kind,evidence) => ({status,kind,evidence});
  if (observed.state === "closed") return review(); // Not necessarily cancellation.
  if (observed.state === "issued") {
    if (observed.consumedBy || observed.evidence) return review();
    if (invoice.state === "issuing") return event("issued","issuance_observed",base);
    if (["confirming","verified"].includes(invoice.state)) return review(); // Suspected rollback; requires corroboration.
    return {status:"waiting"};
  }
  const e=observed.evidence;
  if (observed.state !== "verified" || !e || e.network !== "preprod" || e.invoiceOutput !== invoice.invoice_output ||
      typeof e.paymentHash !== "string" || !hash.test(e.paymentHash) || e.paymentHash !== observed.consumedBy ||
      typeof e.blockHash !== "string" || !hash.test(e.blockHash) ||
      typeof e.evidenceDigest !== "string" || !hash.test(e.evidenceDigest) ||
      !Number.isSafeInteger(e.confirmations) || e.confirmations < 0 || e.confirmations > 2147483647 ||
      e.agency?.address !== invoice.agency_address || e.collaborator?.address !== invoice.collaborator_address ||
      e.agency?.invoicedLovelace !== String(invoice.agency_lovelace) ||
      e.collaborator?.invoicedLovelace !== String(invoice.collaborator_lovelace)) return review();
  if (invoice.state === "issuing") return event("issued","issuance_observed",base);
  if (["issued","rolled_back"].includes(invoice.state)) return {...event("confirming","settlement_observed",e),confirmations:e.confirmations};
  // A changed block or digest requires canonical chain reconciliation before advancing.
  if (invoice.payment_hash !== e.paymentHash || invoice.last_digest !== e.evidenceDigest) return review();
  if (invoice.state === "verified") return e.confirmations >= minimumConfirmations ? {status:"verified",confirmations:e.confirmations} : review();
  return e.confirmations >= minimumConfirmations
    ? {...event("verified","confirmation_reached",e),confirmations:e.confirmations}
    : {status:"confirming",confirmations:e.confirmations};
}
export async function observePayment(invoice, inspect, minimumConfirmations) {
  let observed;
  try { observed=await inspect(invoice.invoice_output); }
  catch(error) {
    if(error instanceof ReceiptError && error.status===404) return {status:"not_found"};
    if(error instanceof ReceiptError && error.status===422) return review();
    return {status:"provider_unavailable"};
  }
  return planObservation(invoice,observed,minimumConfirmations);
}
async function inTenant(pool,actor,operation) {
  const client=await pool.connect();let discard=false;
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('splitledger.tenant_id',$1,true)",[actor.tenantId]);
    const member=await client.query("SELECT role FROM sl_memberships WHERE tenant_id=$1 AND subject=$2",[actor.tenantId,actor.subject]);
    if(!["owner","operator"].includes(member.rows[0]?.role))throw Error("Monitor access denied");
    const result=await operation(client);
    await client.query("COMMIT");return result;
  } catch(error) {
    try{await client.query("ROLLBACK");}catch{discard=true;}
    throw error;
  } finally{client.release(discard);}
}
// Both manual reconciliation and the worker use this transaction helper.
export async function persistObservation(client,actor,invoice,observation,minimumConfirmations=8) {
  const locked=(await client.query("SELECT version FROM sl_invoices WHERE tenant_id=$1 AND id=$2 FOR UPDATE",[actor.tenantId,invoice.id])).rows[0];
  if(!locked||String(locked.version)!==String(invoice.version))return null;
  // Also reject stale observations when the financial version did not change.
  const marker=(await client.query("SELECT checked_at::text AS marker FROM sl_monitor_observations WHERE tenant_id=$1 AND invoice_id=$2",[actor.tenantId,invoice.id])).rows[0]?.marker??null;
  if(marker!==(invoice.observation_marker??null))return null;
  let version=String(locked.version);
  if(observation.kind){
    const key=createHash("sha256").update(JSON.stringify([invoice.id,version,observation.kind,observation.evidence])).digest("hex");
    const result=await appendPaymentEvent(client,actor,{invoiceId:invoice.id,idempotencyKey:key,expectedVersion:version,kind:observation.kind,evidence:observation.evidence},minimumConfirmations);
    if(result.replayed)return null;
    version=result.version;
  }
  await client.query("INSERT INTO sl_monitor_observations(tenant_id,invoice_id,invoice_version,status,confirmations,checked_at) VALUES($1,$2,$3,$4,$5,clock_timestamp()) ON CONFLICT(tenant_id,invoice_id) DO UPDATE SET invoice_version=EXCLUDED.invoice_version,status=EXCLUDED.status,confirmations=EXCLUDED.confirmations,checked_at=EXCLUDED.checked_at",[actor.tenantId,invoice.id,version,observation.status,observation.confirmations??null]);
  return {version,status:observation.status,confirmations:observation.confirmations??null};
}

// Internal batch: provider requests occur outside financial transactions.
export async function monitorTenant(pool,actor,{projectId,signal,inspect=ref=>inspectInvoice(ref,projectId,{signal}),minimumConfirmations=8,limit=10}={}) {
  if(!Number.isSafeInteger(limit)||limit<1||limit>20)throw Error("Invalid monitor batch size");
  if(!Number.isSafeInteger(minimumConfirmations)||minimumConfirmations<1)throw Error("Invalid confirmation policy");
  if(signal?.aborted)return [];
  const rows=await inTenant(pool,actor,async client=>(await client.query(
    "SELECT i.*,m.checked_at::text AS observation_marker,(SELECT e.evidence->>'evidenceDigest' FROM sl_payment_events e WHERE e.tenant_id=i.tenant_id AND e.invoice_id=i.id AND e.kind IN ('settlement_observed','confirmation_reached') ORDER BY e.sequence DESC LIMIT 1) AS last_digest FROM sl_invoices i LEFT JOIN sl_monitor_observations m ON m.tenant_id=i.tenant_id AND m.invoice_id=i.id WHERE i.tenant_id=$1 AND i.state=ANY($2::text[]) AND i.invoice_output IS NOT NULL AND i.agency_address IS NOT NULL AND i.collaborator_address IS NOT NULL ORDER BY m.checked_at NULLS FIRST,i.id LIMIT $3",
    [actor.tenantId,activePaymentStates,limit])).rows);
  const results=[];
  for(const invoice of rows){
    if(signal?.aborted)break;
    const observation=await observePayment(invoice,inspect,minimumConfirmations);
    if(signal?.aborted)break;
    const saved=await inTenant(pool,actor,client=>persistObservation(client,actor,invoice,observation,minimumConfirmations));
    results.push({id:invoice.id,status:saved?observation.status:"concurrent_update"});
  }
  return results;
}
