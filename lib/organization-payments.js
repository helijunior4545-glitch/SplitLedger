import { bech32 } from "bech32";
import { AccessDenied } from "./ledger-auth.js";
import { withBrowserSession } from "./enterprise-identity.js";
import { paymentAddress } from "./wallet-ownership.js";
import { validateDraft } from "./ledger-store.js";
import { appendPaymentEvent } from "./payment-repository.js";
import { observePayment } from "./settlement-monitor.js";
import { parseInvoiceOutput } from "./receipt.js";
import { inspectInvoice } from "./wallet-flow.js";
import { createHash } from "node:crypto";

const policy=8;
export class PaymentError extends Error {
 constructor(message,status=400){super(message);this.status=status;}
}
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function identifier(value){if(typeof value!=="string"||!uuid.test(value))throw new PaymentError("Invalid identifier.");return value;}
function writer(actor){if(!["owner","operator"].includes(actor.role))throw new AccessDenied();}
export function toPaymentAddress(hex){return bech32.encode("addr_test",bech32.toWords(paymentAddress(hex)),120);}
export function canonicalAddress(value){
 try{
  if(typeof value!=="string"||value!==value.toLowerCase()||value.length>120)throw Error();
  const decoded=bech32.decode(value,120);
  if(decoded.prefix!=="addr_test")throw Error();
  const address=toPaymentAddress(Buffer.from(bech32.fromWords(decoded.words)).toString("hex"));
  if(address!==value)throw Error();
  return address;
 }catch{throw new PaymentError("Use a key-controlled Cardano testnet payment address.");}
}
const columns="i.id,i.reference,i.network,i.state,i.agency_lovelace::text,i.collaborator_lovelace::text,i.agency_address,i.collaborator_address,i.invoice_output,i.payment_hash,i.version::text,i.created_at,i.updated_at";
async function getInvoice(client,actor,id,lock=false){
 const row=(await client.query("SELECT "+columns+",(SELECT e.evidence->>'evidenceDigest' FROM sl_payment_events e WHERE e.tenant_id=i.tenant_id AND e.invoice_id=i.id AND e.kind IN ('settlement_observed','confirmation_reached') ORDER BY sequence DESC LIMIT 1) AS last_digest FROM sl_invoices i WHERE i.tenant_id=$1 AND i.id=$2"+(lock?" FOR UPDATE OF i":""),[actor.tenantId,id])).rows[0];
 if(!row)throw new PaymentError("Invoice not found.",404);return row;
}
async function requireBinding(client,actor,address){
 const decoded=bech32.decode(address,120);
 const hex=Buffer.from(bech32.fromWords(decoded.words)).toString("hex");
 const found=await client.query("SELECT id FROM sl_verified_wallets WHERE tenant_id=$1 AND address_hex=$2 AND revoked_at IS NULL FOR UPDATE",[actor.tenantId,hex]);
 if(!found.rowCount)throw new PaymentError("An active verified agency wallet is required.",409);
}
export function listOrganizationPayments(pool,token){
 return withBrowserSession(pool,token,async(client,actor)=>(await client.query("SELECT "+columns+",m.status AS observation,m.confirmations,m.checked_at FROM sl_invoices i LEFT JOIN sl_monitor_observations m ON m.tenant_id=i.tenant_id AND m.invoice_id=i.id AND m.invoice_version=i.version WHERE i.tenant_id=$1 ORDER BY i.created_at DESC,i.id DESC LIMIT 100",[actor.tenantId])).rows);
}
export function createOrganizationDraft(pool,token,input){
 const id=identifier(input?.id);
 let draft;try{draft=validateDraft(input);}catch{throw new PaymentError("Invalid reference or payout amounts in lovelace.");}
 if(BigInt(draft.agencyLovelace)<1000000n||BigInt(draft.collaboratorLovelace)<1000000n)throw new PaymentError("Each payout must be at least 1 ADA.");
 const agency=canonicalAddress(input.agencyAddress),collaborator=canonicalAddress(input.collaboratorAddress);
 if(agency===collaborator)throw new PaymentError("Use distinct payout addresses.");
 return withBrowserSession(pool,token,async(client,actor)=>{
  writer(actor);
  await requireBinding(client,actor,agency);
  await client.query("INSERT INTO sl_invoices(tenant_id,id,network,reference,agency_lovelace,collaborator_lovelace,agency_address,collaborator_address) VALUES($1,$2,'preprod',$3,$4,$5,$6,$7) ON CONFLICT(tenant_id,id) DO NOTHING",[actor.tenantId,id,draft.reference,draft.agencyLovelace,draft.collaboratorLovelace,agency,collaborator]);
  const row=await getInvoice(client,actor,id);
  if(row.reference!==draft.reference||row.agency_lovelace!==draft.agencyLovelace||row.collaborator_lovelace!==draft.collaboratorLovelace||row.agency_address!==agency||row.collaborator_address!==collaborator)throw new PaymentError("Draft request conflicts with an existing invoice.",409);
  return row;
 });
}
function canonicalOutput(value){const {invoiceHash,invoiceIndex}=parseInvoiceOutput(value);return invoiceHash+"#"+invoiceIndex;}
function matches(row,observed,reference){
 return observed?.reference===reference&&observed.agencyAddress===row.agency_address&&observed.collaboratorAddress===row.collaborator_address&&observed.agencyAmount===row.agency_lovelace&&observed.collaboratorAmount===row.collaborator_lovelace;
}
export async function attachOrganizationInvoice(pool,token,input,inspect=ref=>inspectInvoice(ref,process.env.BLOCKFROST_PROJECT_ID)){
 const id=identifier(input?.id),reference=canonicalOutput(input?.invoiceOutput);
 const initial=await withBrowserSession(pool,token,async(client,actor)=>{writer(actor);return getInvoice(client,actor,id);});
 if(initial.state!=="draft"&&initial.invoice_output===reference)return initial;
 if(initial.state!=="draft")throw new PaymentError("Invoice already has a different output.",409);
 const observed=await inspect(reference);
 if(!matches(initial,observed,reference)||!["issued","verified"].includes(observed.state))throw new PaymentError("On-chain invoice does not match the registered payout terms.",422);
 return withBrowserSession(pool,token,async(client,actor)=>{
  writer(actor);const row=await getInvoice(client,actor,id,true);
  if(row.invoice_output===reference)return row;
  if(row.state!=="draft"||row.version!==initial.version||!matches(row,observed,reference))throw new PaymentError("Invoice changed; retry.",409);
  await requireBinding(client,actor,row.agency_address);
  const evidence={network:"preprod",invoiceOutput:reference};
  try{
   await appendPaymentEvent(client,actor,{invoiceId:id,idempotencyKey:"attach:submitted",kind:"issuance_submitted",evidence},policy);
   await appendPaymentEvent(client,actor,{invoiceId:id,idempotencyKey:"attach:observed",kind:"issuance_observed",evidence},policy);
  }catch(error){if(error.code==="23505")throw new PaymentError("Invoice output is already registered.",409);throw error;}
  return getInvoice(client,actor,id);
 });
}
export async function refreshOrganizationPayment(pool,token,input,inspect=ref=>inspectInvoice(ref,process.env.BLOCKFROST_PROJECT_ID)){
 const id=identifier(input?.id);
 const initial=await withBrowserSession(pool,token,async(client,actor)=>{writer(actor);return getInvoice(client,actor,id);});
 if(!initial.invoice_output||!["issuing","issued","confirming","verified","rolled_back"].includes(initial.state))throw new PaymentError("Invoice is not eligible for reconciliation.",409);
 const observation=await observePayment(initial,inspect,policy);
 return withBrowserSession(pool,token,async(client,actor)=>{
  writer(actor);const row=await getInvoice(client,actor,id,true);
  if(row.version!==initial.version)throw new PaymentError("Invoice changed; retry.",409);
  let version=row.version;
  if(observation.kind){
   const key=createHash("sha256").update(JSON.stringify([id,version,observation.kind,observation.evidence])).digest("hex");
   version=(await appendPaymentEvent(client,actor,{invoiceId:id,expectedVersion:version,idempotencyKey:key,kind:observation.kind,evidence:observation.evidence},policy)).version;
  }
  await client.query("INSERT INTO sl_monitor_observations(tenant_id,invoice_id,invoice_version,status,confirmations) VALUES($1,$2,$3,$4,$5) ON CONFLICT(tenant_id,invoice_id) DO UPDATE SET invoice_version=EXCLUDED.invoice_version,status=EXCLUDED.status,confirmations=EXCLUDED.confirmations,checked_at=now()",[actor.tenantId,id,version,observation.status,observation.confirmations??null]);
  return {...await getInvoice(client,actor,id),observation:observation.status,confirmations:observation.confirmations??null};
 });
}
