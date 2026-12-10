import { bech32 } from "bech32";
import { AccessDenied } from "./ledger-auth.js";
import { withBrowserSession } from "./enterprise-identity.js";
import { paymentAddress } from "./wallet-ownership.js";
import { validateDraft } from "./ledger-store.js";
import { appendPaymentEvent } from "./payment-repository.js";
import { activePaymentStates,observePayment,persistObservation } from "./settlement-monitor.js";
import { parseInvoiceOutput } from "./receipt.js";
import { buildWalletTransaction,inspectInvoice } from "./wallet-flow.js";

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
const columns="i.id,i.reference,i.customer_reference,i.order_reference,i.network,i.state,i.agency_lovelace::text,i.collaborator_lovelace::text,i.agency_address,i.collaborator_address,i.invoice_output,i.payment_hash,i.version::text,i.created_at,i.updated_at";
async function getInvoice(client,actor,id,lock=false){
 const row=(await client.query("SELECT "+columns+",(SELECT e.evidence->>'evidenceDigest' FROM sl_payment_events e WHERE e.tenant_id=i.tenant_id AND e.invoice_id=i.id AND e.kind IN ('settlement_observed','confirmation_reached') ORDER BY sequence DESC LIMIT 1) AS last_digest,(SELECT m.checked_at::text FROM sl_monitor_observations m WHERE m.tenant_id=i.tenant_id AND m.invoice_id=i.id) AS observation_marker FROM sl_invoices i WHERE i.tenant_id=$1 AND i.id=$2"+(lock?" FOR UPDATE OF i":""),[actor.tenantId,id])).rows[0];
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
function commercialReference(value) {
 if(value===undefined||value===null||value==="")return null;
 if(typeof value!=="string"||value.length>120||/[\x00-\x1f\x7f]/.test(value))throw new PaymentError("Invalid commercial reference.");
 return value.trim()||null;
}
export function organizationDraftTerms(input){
 const id=identifier(input?.id);
 let draft;try{draft=validateDraft(input);}catch{throw new PaymentError("Invalid reference or payout amounts in lovelace.");}
 if(BigInt(draft.agencyLovelace)<1000000n||BigInt(draft.collaboratorLovelace)<1000000n)throw new PaymentError("Each payout must be at least 1 ADA.");
 const agency=canonicalAddress(input.agencyAddress),collaborator=canonicalAddress(input.collaboratorAddress);
 const customer=commercialReference(input.customerReference),order=commercialReference(input.orderReference);
 if(agency===collaborator)throw new PaymentError("Use distinct payout addresses.");
 return {...draft,id,agency,collaborator,customer,order};
}
export async function storeOrganizationDraft(client,actor,terms){
 const {id,agency,collaborator,customer,order}=terms;
 writer(actor);
 await requireBinding(client,actor,agency);
  await client.query("INSERT INTO sl_invoices(tenant_id,id,network,reference,agency_lovelace,collaborator_lovelace,agency_address,collaborator_address,customer_reference,order_reference) VALUES($1,$2,'preprod',$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(tenant_id,id) DO NOTHING",[actor.tenantId,id,terms.reference,terms.agencyLovelace,terms.collaboratorLovelace,agency,collaborator,customer,order]);
  const row=await getInvoice(client,actor,id);
  if(row.reference!==terms.reference||row.agency_lovelace!==terms.agencyLovelace||row.collaborator_lovelace!==terms.collaboratorLovelace||row.agency_address!==agency||row.collaborator_address!==collaborator||(row.customer_reference??null)!==customer||(row.order_reference??null)!==order)throw new PaymentError("Draft request conflicts with an existing invoice.",409);
 return row;
}
export function createOrganizationDraft(pool,token,input){
 const terms=organizationDraftTerms(input);
 return withBrowserSession(pool,token,(client,actor)=>storeOrganizationDraft(client,actor,terms));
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
 if(!initial.invoice_output||!activePaymentStates.includes(initial.state))throw new PaymentError("Invoice is not eligible for reconciliation.",409);
 const observation=await observePayment(initial,inspect,policy);
 return withBrowserSession(pool,token,async(client,actor)=>{
  writer(actor);
  const saved=await persistObservation(client,actor,initial,observation,policy);
  if(!saved)throw new PaymentError("Invoice or observation changed; retry.",409);
  return {...await getInvoice(client,actor,id),observation:saved.status,confirmations:saved.confirmations};
 });
}

// The server builds from persisted terms. Reserve the exact unsigned transaction
// before returning it to the wallet; a prepared output is not proof of submission.
export async function prepareOrganizationIssue(pool,token,input,build=(data,address)=>buildWalletTransaction("issue",data,process.env.BLOCKFROST_PROJECT_ID,{requiredAgencyAddress:address})){
 const id=identifier(input?.id);
 const inspect=async(client,actor)=>{
  writer(actor);
  const row=await getInvoice(client,actor,id,true);
  if(!["draft","issuing"].includes(row.state))throw new PaymentError("Invoice has already advanced; reconcile instead.",409);
  await requireBinding(client,actor,row.agency_address);
  if(row.state==="issuing"){
   const prior=(await client.query("SELECT evidence FROM sl_payment_events WHERE tenant_id=$1 AND invoice_id=$2 AND kind='issuance_prepared'",[actor.tenantId,id])).rows[0]?.evidence;
   if(!prior||prior.invoiceOutput!==row.invoice_output)throw new PaymentError("An existing issuance is pending. Reconcile its output.",409);
   return {row,prepared:{tx:prior.unsignedTx,txHash:prior.txHash,invoiceReference:prior.invoiceOutput,feeLovelace:prior.feeLovelace,resumed:true}};
  }
  return {row};
 };
 const first=await withBrowserSession(pool,token,inspect);
 if(first.prepared)return first.prepared;
 const row=first.row;
 const result=await build({agencyAmount:row.agency_lovelace,collaboratorAmount:row.collaborator_lovelace,collaboratorAddress:row.collaborator_address,wallet:input.wallet},row.agency_address);
 if(typeof result?.tx!=="string"||!/^(?:[a-f0-9]{2}){1,16384}$/.test(result.tx)||typeof result.txHash!=="string"||!/^[a-f0-9]{64}$/.test(result.txHash)||canonicalOutput(result.invoiceReference)!==result.invoiceReference||!result.invoiceReference.startsWith(result.txHash+"#")||typeof result.feeLovelace!=="string"||!/^\d{1,17}$/.test(result.feeLovelace))throw new PaymentError("Invalid prepared transaction.",502);
 return withBrowserSession(pool,token,async(client,actor)=>{
  const current=await inspect(client,actor);
  if(current.prepared)return current.prepared;
  if(current.row.version!==row.version||current.row.agency_address!==row.agency_address||current.row.collaborator_address!==row.collaborator_address||current.row.agency_lovelace!==row.agency_lovelace||current.row.collaborator_lovelace!==row.collaborator_lovelace)throw new PaymentError("Invoice changed; retry.",409);
  const evidence={network:"preprod",invoiceOutput:result.invoiceReference,txHash:result.txHash,feeLovelace:result.feeLovelace,unsignedTx:result.tx};
  try{await appendPaymentEvent(client,actor,{invoiceId:id,expectedVersion:row.version,idempotencyKey:"issue:prepare",kind:"issuance_prepared",evidence},policy);}
  catch(error){if(error.code==="23505")throw new PaymentError("Invoice output is already reserved.",409);throw error;}
  return {...result,resumed:false};
 });
}
