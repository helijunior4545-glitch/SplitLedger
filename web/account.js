import { transactWallet } from "./wallet.js";
const form=document.querySelector("#account-form");
const submit=form.querySelector("button");
const status=document.querySelector("#account-status");
const fields=document.querySelector("#identity-fields");
const empty=document.querySelector("#identity-empty");
const logout=document.querySelector("#sign-out");
let available=false, submitting=false, accessMode="signin";
const accessPanel=document.querySelector("#account-access");
const accessButtons=[...accessPanel.querySelectorAll("[data-access-mode]")];
const accessModes={
  signin:{title:"Sign in to your organization",button:"Sign in",fields:["email","password"]},
  register:{title:"Create your organization",button:"Create account",fields:["organization","email","password"]},
  key:{title:"Sign in with an access key",button:"Sign in",fields:["accessKey"]},
};

function setAccessMode(mode) {
  accessMode=mode;
  const view=accessModes[mode];
  for(const name of ["organization","email","password","accessKey"]){
    const input=form.elements[name], visible=view.fields.includes(name);
    input.disabled=!visible;
    input.required=visible;
    input.closest("label").hidden=!visible;
  }
  form.elements.password.value="";
  form.elements.accessKey.value="";
  form.elements.password.autocomplete=mode==="register"?"new-password":"current-password";
  document.querySelector("#account-form-title").textContent=view.title;
  submit.textContent=view.button+" →";
  for(const button of accessButtons)button.setAttribute("aria-pressed",String(button.dataset.accessMode===mode));
  if(available)status.textContent=mode==="register"?"Use at least 12 characters for your password.":"";
}
for(const button of accessButtons)button.addEventListener("click",()=>setAccessMode(button.dataset.accessMode));
const orgPanel=document.querySelector("#organization-payments"),orgForm=document.querySelector("#org-draft"),orgStatus=document.querySelector("#org-payment-status"),orgList=document.querySelector("#org-payment-list");
const agencySelect=orgForm.elements.agencyAddress,orgSubmit=orgForm.querySelector("button");
let draftRequestId=null,issuing=false;
const issueProgress=document.querySelector("#issue-progress"),issueMessage=document.querySelector("#issue-progress-message");
function issueStage(stage,message){
 const phases=["prepare","authorize","submit","submitted"],index=phases.indexOf(stage);
 issueProgress.hidden=false;issueProgress.querySelectorAll("li").forEach((li,i)=>{li.dataset.progress=i<index?"done":i===index?"active":"waiting";if(i===index)li.setAttribute("aria-current","step");else li.removeAttribute("aria-current");});issueMessage.textContent=message;
}
function issueControl(row,run){
 const wrapper=document.createElement("div"),label=document.createElement("label"),select=document.createElement("select");wrapper.className="verifier-form";label.textContent="Funding wallet";label.append(select);wrapper.append(label);
 for(const [key,provider] of wallets)select.add(new Option(provider.name||key,key));
 const button=actionButton(row.state==="draft"?"Prepare & authorize issuance":"Resume same prepared transaction",async()=>{
  if(issuing||run!==generation||!canWrite())return;
  issuing=true;button.disabled=true;select.disabled=true;
  try{
   const wallet=await wallets.get(select.value).enable();
   if(run!==generation)return;
   await transactWallet(wallet,"/api/organization/prepare-issue",{id:row.id},{stillActive:()=>run===generation&&canWrite(),onStage(stage){
    if(run!==generation)return;
    const messages={prepare:"Building from registered invoice terms.",authorize:"Review the exact transaction in your wallet. Output reserved, not yet submitted.",submit:"Submitting the authorized transaction.",submitted:"Wallet reported submission. Waiting for independent Preprod observation."};
    issueStage(stage,messages[stage]);
   }});
  }catch(error){if(run===generation){issueProgress.hidden=false;for(const step of issueProgress.querySelectorAll('li[data-progress="active"]')){step.dataset.progress="interrupted";step.removeAttribute("aria-current");}issueMessage.textContent=(error.message||"Issuance interrupted.")+" Check the ledger before retrying; any prepared output is retained.";}}
  finally{issuing=false;button.disabled=!select.options.length;select.disabled=false;if(run===generation)await showPayments(run);}
 });
 button.disabled=!select.options.length;wrapper.append(button);
 if(!select.options.length){const note=document.createElement("small");note.textContent="No CIP-30 browser wallet detected. Refresh after connecting a wallet.";wrapper.append(note);}
 return wrapper;
}
function canWrite(){return ["owner","operator"].includes(identityState?.role);}
function updateAgencyOptions(rows){
 const previous=agencySelect.value;agencySelect.replaceChildren();
 for(const wallet of rows.filter(w=>!w.revoked_at&&w.address))agencySelect.add(new Option(wallet.address,wallet.address));
 if([...agencySelect.options].some(o=>o.value===previous))agencySelect.value=previous;
 orgSubmit.disabled=!canWrite()||!agencySelect.options.length;
}
const metrics=document.querySelector("#operations-metrics"),asOf=document.querySelector("#operations-as-of"),filter=document.querySelector("#operation-filter"),previous=document.querySelector("#previous-payments"),next=document.querySelector("#next-payments"),draftDetails=document.querySelector("#draft-details");
const exceptionQueue = document.querySelector("#reconciliation-queue");
const exceptionSummary = document.querySelector("#reconciliation-summary");
const exceptionFilters = document.querySelector("#reconciliation-filters");
const exceptionReasons = {
  invoice_mismatch: { label: "Invoice mismatch", icon: "attention", detail: "On-chain data did not match the registered invoice. Review the recorded evidence." },
  chain_rollback: { label: "Chain rollback", icon: "attention", detail: "A previously observed settlement was rolled back. Check for a replacement transaction." },
  review_required: { label: "Evidence needs review", icon: "attention", detail: "The latest chain evidence needs review before the recorded financial state can change." },
  provider_unavailable: { label: "Provider unavailable", icon: "offline", detail: "The provider did not return a reliable observation. Retry once it is reachable." },
  not_found: { label: "Output not found", icon: "split", detail: "The latest check did not find the invoice output. It may still be pending or unindexed." },
  stale_observation: { label: "Observation overdue", icon: "receipt", detail: "No current check is available for this invoice. Refresh the Preprod observation." },
  confirmation_unverified: { label: "Confirmation not reverified", icon: "receipt", detail: "The stored verification remains in the audit trail. The latest observation does not confirm the policy." },
};
const recheckableStates = ["issuing", "issued", "confirming", "verified", "rolled_back"];
const navigationParams=new URLSearchParams(location.search);
const validId=value=>typeof value==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)?value.toLowerCase():null;
let focusedInvoice=validId(navigationParams.get("invoice"));
const sourceBatch=validId(navigationParams.get("batch"));
const contextBar=document.querySelector("#invoice-context"),contextLabel=document.querySelector("#invoice-context-label"),returnBatch=document.querySelector("#return-batch");
const clearInvoice=actionButton("Show all invoices",()=>{
 leaveInvoiceFocus();
 filter.value="all";exceptionReason=null;resetPage();void showPayments();
});
document.querySelector("#invoice-context-actions").append(clearInvoice);
function paintInvoiceContext(){
 contextBar.hidden=!focusedInvoice&&!sourceBatch;
 contextLabel.textContent=focusedInvoice?"Viewing a single invoice":"Batch navigation";
 clearInvoice.hidden=!focusedInvoice;
 returnBatch.hidden=!sourceBatch;
 if(sourceBatch)returnBatch.href="/batches?"+new URLSearchParams({batch:sourceBatch});
}
function leaveInvoiceFocus(){
 if(!focusedInvoice)return;
 focusedInvoice=null;
 const params=new URLSearchParams();
 if(sourceBatch)params.set("batch",sourceBatch);
 history.replaceState(null,"","/account"+(params.size?"?"+params:"")+"#organization-payments");
 paintInvoiceContext();
}
paintInvoiceContext();
let cursors=[null],nextCursor=null,paymentRequest=0,exceptionReason=null;

function renderExceptionQueue(data) {
  exceptionQueue.hidden = false;
  const counts = data.exceptions;
  const count = data.summary.attention_count;
  exceptionSummary.textContent = count === "0"
    ? "No invoice exceptions in this snapshot."
    : `${count} ${count === "1" ? "invoice needs" : "invoices need"} attention in this snapshot.`;
  const restoreFocus = exceptionFilters.contains(document.activeElement);
  exceptionFilters.replaceChildren();
  if (!counts || count === "0" && !exceptionReason) return;
  const options = [[null, "All exceptions", count]];
  for (const [reason, { label }] of Object.entries(exceptionReasons)) {
    if (counts[reason] || reason === exceptionReason) options.push([reason, label, counts[reason] ?? "0"]);
  }
  for (const [reason, label, total] of options) {
    const button = actionButton(`${label} · ${total}`, () => {
      leaveInvoiceFocus();
      exceptionReason = reason;
      filter.value = "attention";
      resetPage();
      void showPayments();
    });
    const selected = filter.value === "attention" && exceptionReason === reason;
    button.setAttribute("aria-pressed", String(selected));
    exceptionFilters.append(button);
    if (restoreFocus && selected) button.focus({ preventScroll: true });
  }
}

function exceptionCard(row, details, audit) {
  const reason = exceptionReasons[row.exception_reason] ?? {
    label: "Needs attention", icon: "attention", detail: "Inspect the latest chain observation and stored audit trail.",
  };
  const card = document.createElement("aside");
  card.className = "operation-exception";
  const symbol = document.createElement("span");
  symbol.className = `symbol symbol-${reason.icon}`;
  symbol.setAttribute("aria-hidden", "true");
  const copy = document.createElement("div");
  const title = document.createElement("strong");
  const text = document.createElement("p");
  text.className = "operation-warning";
  title.textContent = reason.label;
  text.textContent = row.state === "verified"
    ? `${reason.detail} Historical verification is retained.` : reason.detail;
  copy.append(title, text);
  const canRecheck = canWrite() && recheckableStates.includes(row.state);
  const target = canRecheck ? details : audit;
  const action = actionButton(canRecheck ? "Review & recheck" : "Inspect audit evidence", () => {
    details.open = true;
    target.open = true;
    target.querySelector("summary").focus();
  });
  card.append(symbol, copy, action);
  return card;
}

function formatADA(value){
 const amount=BigInt(value),whole=amount/1000000n,fraction=(amount%1000000n).toString().padStart(6,"0").replace(/0+$/,"");
 return whole.toLocaleString("en-US")+(fraction?"."+fraction:"")+" ADA";
}
function renderMetrics(summary){
 metrics.replaceChildren();
 for(const [label,value,state,explanation] of [
  ["Historically verified",formatADA(summary.verified_lovelace),"verified",summary.verified_count+" invoices"],
  ["Recently observed",formatADA(summary.recent_lovelace),"recent",summary.recent_count+" verified within 5 minutes"],
  ["Awaiting settlement",summary.pending_count,"pending","Issuing, issued or confirming"],
  ["Needs attention",summary.attention_count,"attention","Stale, unavailable or inconsistent"],
  ["All invoices",summary.total_count,"total","Organization-wide"]
 ]){
  const card=document.createElement("div"),dt=document.createElement("dt"),dd=document.createElement("dd"),note=document.createElement("small");
  card.dataset.metric=state;dt.textContent=label;dd.textContent=value;note.textContent=explanation;card.append(dt,dd,note);metrics.append(card);
 }
}
const controlPlane=document.querySelector("#control-plane"),allocationValues=document.querySelector("#allocation-values"),allocationBar=document.querySelector("#agency-allocation"),allocationNote=document.querySelector("#allocation-note"),infra=document.querySelector("#control-infrastructure");
function recordMetric(parent,label,value,detail){
 const div=document.createElement("div"),dt=document.createElement("dt"),dd=document.createElement("dd");
 dt.textContent=label;dd.textContent=value;div.append(dt,dd);
 if(detail){const small=document.createElement("small");small.textContent=detail;div.append(small);}
 parent.append(div);
}
function clearControlPlane(){
 controlPlane.hidden=true;allocationValues.replaceChildren();infra.replaceChildren();allocationBar.value=0;allocationNote.textContent="";
}
function renderControlPlane(data){
 const s=data.summary,w=data.wallets,d=data.deliveries;
 // An older server or incomplete response must not produce fictitious zero values.
 if(!w||!d||typeof s.agency_verified_lovelace!=="string"){clearControlPlane();return;}
 const agency=BigInt(s.agency_verified_lovelace),collaborator=BigInt(s.collaborator_verified_lovelace),total=agency+collaborator;
 allocationValues.replaceChildren();infra.replaceChildren();
 recordMetric(allocationValues,"Agency · verified",formatADA(agency),"Registered invoice share");
 recordMetric(allocationValues,"Collaborator · verified",formatADA(collaborator),"Registered distributed share");
 recordMetric(allocationValues,"Agency · awaiting settlement",formatADA(s.agency_pending_lovelace),"Issued or confirming only");
 recordMetric(allocationValues,"Collaborator · awaiting settlement",formatADA(s.collaborator_pending_lovelace),"Issued or confirming only");
 allocationBar.hidden=total===0n;
 allocationBar.value=total?Number(agency*10000n/total):0;
 allocationNote.textContent=total?"Allocation of historically verified invoice terms. Excludes deposits, fees and wallet balances.":"No historically verified invoice payouts yet.";
 recordMetric(infra,"Active wallet bindings",w.active,w.revoked+" revoked");
 recordMetric(infra,"Issuance pending",s.issuing_count,"Prepared or submitted, not observed");
 recordMetric(infra,"Webhook deliveries",d.delivered,"Recorded HTTP 2xx");
 recordMetric(infra,"Webhook queue",(BigInt(d.pending)+BigInt(d.sending)).toString(),d.dead+" exhausted");
 controlPlane.hidden=false;
}
document.querySelector("#review-queue").addEventListener("click",()=>{leaveInvoiceFocus();exceptionReason=null;filter.value="attention";resetPage();void showPayments();});
function resetPage(){cursors=[null];nextCursor=null;}
document.querySelector("#refresh-payments").addEventListener("click",()=>void showPayments());
filter.addEventListener("change",()=>{leaveInvoiceFocus();exceptionReason=null;resetPage();void showPayments();});
previous.addEventListener("click",()=>{if(cursors.length>1){cursors.pop();void showPayments();}});
next.addEventListener("click",()=>{if(nextCursor){cursors.push(nextCursor);void showPayments();}});
function actionButton(label,handler){
 const button=document.createElement("button");button.type="button";button.className="button button-outline";button.textContent=label;button.addEventListener("click",handler);return button;
}
// Historical event categories describe the recorded event, not current finality.
const eventLabels = new Map([
 ["issuance_prepared",["Invoice transaction prepared","issuance"]],
 ["issuance_submitted",["Issuance submitted","issuance"]],
 ["issuance_observed",["Invoice observed on Preprod","observation"]],
 ["settlement_observed",["Payment observed on Preprod","observation"]],
 ["confirmation_reached",["Settlement verified","confirmation"]],
 ["rollback_observed",["Chain rollback recorded","exception"]],
 ["cancellation_observed",["Cancellation observed","exception"]],
 ["mismatch_observed",["Invoice mismatch recorded","exception"]],
]);

function addInvoiceTime(parent, value, prefix = "") {
 if (!value || !Number.isFinite(Date.parse(value))) return;
 const stamp = document.createElement("time");
 stamp.dateTime = value;
 stamp.textContent = prefix + new Date(value).toLocaleString();
 parent.append(stamp);
}

function invoiceNextStep(row) {
 if (row.posting_status === "review") return "Compare the current chain evidence with the accounting entry before making an adjustment.";
 if (row.attention) return canWrite() && recheckableStates.includes(row.state)
  ? "Reconcile on Preprod and inspect the latest evidence." : "Review the evidence and ask an operator to investigate.";
 if (row.state === "draft") return canWrite()
  ? "Issue with a Preprod wallet or attach a matching invoice output." : "An operator needs to issue this invoice.";
 if (row.state === "issuing") return row.prepared_issuance && canWrite()
  ? "Resume the prepared wallet transaction or reconcile its existing output." : "Wait for the issued output to be observed.";
 if (row.state === "issued") return "Share the checkout link with the customer.";
 if (row.state === "confirming") return "Wait for the settlement to reach the confirmation policy.";
 if (row.posting_status === "posted") return "Open the audit evidence to review or export the completed record.";
 if (row.state === "verified") {
  if (row.delivery_state === "dead") return identityState?.role === "owner"
   ? "Review the failed webhook delivery below and requeue it if recovery is available."
   : "Ask an owner to review the failed webhook delivery.";
  if (row.delivery_state === "delivered") return "The webhook was delivered. Wait for the accounting system to confirm its entry.";
  return "Check webhook delivery and wait for accounting confirmation.";
 }
 return "Review the audit evidence before taking further action.";
}

function invoiceSummary(row) {
 const grid = document.createElement("div");
 grid.className = "invoice-summary";
 const groups = [
  ["Commercial record", [
   ["Customer reference",row.customer_reference ?? "Not recorded"],
   ["Order or contract",row.order_reference ?? "Not recorded"],
   ["Invoice reference or purpose",row.reference],
  ]],
  ["Expected payouts", [
   ["Total",formatADA(BigInt(row.agency_lovelace)+BigInt(row.collaborator_lovelace))],
   ["Agency",formatADA(row.agency_lovelace)],
   ["Collaborator",formatADA(row.collaborator_lovelace)],
  ]],
  ["Accounting handoff", [
   ["Webhook delivery",row.delivery_state ?? "No delivery recorded"],
   ["Accounting reference",row.posting_reference ?? "No posting recorded"],
   ["Recorded at",row.posted_at ? new Date(row.posted_at).toLocaleString() : null],
  ]],
 ];
 for (const [title, fields] of groups) {
  const section = document.createElement("div");
  const heading = document.createElement("h3");
  const values = document.createElement("dl");
  heading.textContent = title;
  for (const [name, value] of fields) {
   if (value === null) continue;
   const term = document.createElement("dt"), detail = document.createElement("dd");
   term.textContent = name;
   detail.textContent = value;
   values.append(term, detail);
  }
  section.append(heading, values);
  grid.append(section);
 }
 return grid;
}

function auditControls(row,run){
 const panel=document.createElement("details"),summary=document.createElement("summary"),content=document.createElement("div");
 summary.textContent="Timeline & audit evidence";panel.className="invoice-timeline";panel.append(summary,content);
 content.setAttribute("aria-live","polite");
 let loading=false,loaded=false;
 panel.addEventListener("toggle",async()=>{
  if(!panel.open||loaded||loading||run!==generation)return;
  loading=true;content.textContent="Loading stored events…";
  try{
   const audit=await call("/api/organization/audit?"+new URLSearchParams({id:row.id}));
   if(run!==generation||!panel.isConnected)return;
   content.removeAttribute("aria-live");
   loaded=true;content.replaceChildren();
   const note=document.createElement("p");note.textContent=audit.truncated?"Latest 100 of "+audit.eventCount+" events. Export is partial.":audit.eventCount+" stored events. Not a fresh chain verification.";content.append(note);
   const timeline = document.createElement("ol");
   timeline.className = "invoice-events";
   const addEvent = (label, date, category, sequence) => {
    const item = document.createElement("li"), title = document.createElement("strong"), header=document.createElement("div");
    item.dataset.eventCategory=category;
    header.className="audit-event-heading";
    title.textContent = label;
    header.append(title);
    if(sequence!==undefined){
     const reference=document.createElement("small");reference.textContent="Event #"+sequence;header.append(reference);
    }
    item.append(header);
    addInvoiceTime(item, date);
    timeline.append(item);
    return item;
   };
   if (audit.invoice?.createdAt && !audit.truncated) addEvent("Invoice registered", audit.invoice.createdAt, "registration");
   for (const event of audit.events) {
    const [label,category]=eventLabels.get(event.kind) ?? [event.kind.replaceAll("_"," "),"record"];
    const item=addEvent(label,event.created_at,category,event.sequence);
    if (event.kind === "settlement_observed") addInvoiceTime(item, event.evidence?.recordedAt, "Block time · ");
    if (Number.isSafeInteger(event.evidence?.confirmations)&&event.evidence.confirmations>=0){
     const detail=document.createElement("small");detail.textContent=event.evidence.confirmations+" confirmations recorded at this event";item.append(detail);
    }
    if (event.evidence?.evidenceDigest) {
     const proof=document.createElement("details"),summary=document.createElement("summary"),code=document.createElement("code");
     proof.className="audit-fingerprint";summary.textContent="Evidence fingerprint (SHA-256)";
     code.textContent=event.evidence.evidenceDigest;proof.append(summary,code);item.append(proof);
    }
   }
   content.append(timeline);
   if (audit.posting) {
    const posting=document.createElement("p");
    posting.className="invoice-posting";posting.dataset.review=String(Boolean(audit.posting.needsReview));
    posting.textContent="Accounting posting · "+audit.posting.externalReference+" · "+new Date(audit.posting.recordedAt).toLocaleString()+
     " · confirmation #"+audit.posting.sequence+(audit.posting.needsReview?" · Review required":"");
    content.append(posting);
   }
   if(Array.isArray(audit.deliveries)&&audit.deliveries.length){
    const heading=document.createElement("strong");heading.textContent="Recorded webhook deliveries";content.append(heading);
    for(const delivery of audit.deliveries){
     const item=document.createElement("p");item.textContent="#"+delivery.sequence+" · "+delivery.state+" · "+delivery.attempts+" attempts"+(delivery.delivered_at?" · "+new Date(delivery.delivered_at).toLocaleString():"")+(delivery.recoveries?" · "+delivery.recoveries+" recovery cycles":"");content.append(item);
     if(identityState?.role==="owner"&&delivery.state==="dead"&&Number(delivery.recoveries)<2){
      const button=actionButton("Requeue exhausted delivery",async()=>{
       if(run!==generation||identityState?.role!=="owner")return;
       if(!window.confirm("Requeue this existing confirmation notification? The receiver may receive a duplicate. No funds will move."))return;
       button.disabled=true;
       try{await post("/api/organization/requeue-webhook",{invoiceId:row.id,sequence:delivery.sequence,confirm:true});if(run===generation){const refreshed=await showPayments(run);if(run===generation)orgStatus.textContent="Existing notification requeued. No payment was created."+(refreshed?"":" Refresh the ledger to see its current state.");}}
       catch(error){if(run===generation)orgStatus.textContent=error.message;button.disabled=false;}
      });content.append(button);
     }
    }
    if(Array.isArray(audit.recoveries))for(const entry of audit.recoveries){const item=document.createElement("p");item.textContent="Recovery "+entry.recovery+" · event "+entry.sequence+" · "+entry.subject+" · "+new Date(entry.created_at).toLocaleString();content.append(item);}
   }
   content.append(actionButton("Export audit JSON",()=>{
    if(run!==generation)return;
    const url=URL.createObjectURL(new Blob([JSON.stringify(audit,null,2)+"\n"],{type:"application/json"}));
    const anchor=document.createElement("a");anchor.href=url;anchor.download="splitledger-audit-"+row.id+".json";anchor.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
   }));
  }catch(error){if(run===generation)content.textContent=error.message;}
  finally{loading=false;}
 });
 return panel;
}
async function showPayments(run=generation){
 if(run!==generation||!identityState)return false;
 const request=++paymentRequest;
 orgPanel.dataset.snapshot="loading";orgList.inert=true;orgList.setAttribute("aria-busy","true");
 asOf.textContent="Refreshing ledger. Previous figures are not a current snapshot.";
 orgStatus.textContent="Updating payment records…";
 next.disabled=previous.disabled=true;nextCursor=null;
 try{
  const params=new URLSearchParams({filter:filter.value,limit:"25"});
  if(focusedInvoice)params.set("invoice",focusedInvoice);
  if(cursors.at(-1))params.set("cursor",cursors.at(-1));
  if(filter.value==="attention"&&exceptionReason)params.set("reason",exceptionReason);
  const data=await call("/api/organization/operations?"+params);
  if(run!==generation||request!==paymentRequest)return;
  renderMetrics(data.summary);renderControlPlane(data);renderExceptionQueue(data);asOf.textContent="Ledger snapshot · "+new Date(data.asOf).toLocaleString()+". Indicators may overlap; recent observation is not absolute finality.";
  const openInvoices = new Set([...orgList.querySelectorAll("details[data-invoice][open]")].map(el=>el.dataset.invoice));
  const openTrails = new Set([...orgList.querySelectorAll(".invoice-timeline[open]")].map(el=>el.closest("[data-invoice]").dataset.invoice));
  orgList.replaceChildren();nextCursor=data.nextCursor;next.disabled=!nextCursor;previous.disabled=cursors.length===1;
  orgStatus.textContent=focusedInvoice?(data.rows.length?"Invoice selected · organization totals remain organization-wide.":"This invoice is not available in the current organization."):data.rows.length?"Page "+cursors.length+" · "+data.rows.length+" invoices.":"No invoices match this filter.";
  for(const row of data.rows){
   const li=document.createElement("li"),heading=document.createElement("div"),title=document.createElement("strong"),state=document.createElement("span"),details=document.createElement("p"),expand=document.createElement("details"),summary=document.createElement("summary");
   li.dataset.invoiceState=row.state;li.dataset.attention=String(Boolean(row.attention));
   heading.className="operation-row-heading";title.textContent=row.reference;state.className="operation-state";state.dataset.state=row.state;state.textContent=row.state.replaceAll("_"," ");heading.append(title,state);
   details.textContent=formatADA(row.agency_lovelace)+" agency · "+formatADA(row.collaborator_lovelace)+" collaborator";
   li.append(heading,details);
   if (row.posting_status) {
    const handoff=document.createElement("p");
    handoff.className="accounting-handoff";
    handoff.dataset.state=row.posting_status;
    handoff.textContent={
     posted:"Posted to accounting",
     awaiting_posting:"Awaiting accounting confirmation",
     review:"Accounting review required",
    }[row.posting_status];
    li.append(handoff);
   }
   const audit = auditControls(row, run);
   if (row.attention) li.append(exceptionCard(row, expand, audit));
   summary.textContent="Payment details & actions";expand.append(summary);
   expand.dataset.invoice=row.id;
   expand.open=openInvoices.has(row.id)||focusedInvoice===row.id;
   const body=document.createElement("div");body.className="operation-detail";
   const nextStep = document.createElement("p"), nextLabel = document.createElement("strong");
   nextStep.className = "invoice-next-step";
   nextLabel.textContent = "Next step";
   nextStep.append(nextLabel, invoiceNextStep(row));
   body.append(nextStep, invoiceSummary(row));
   const identifiers = document.createElement("details"), identifierLabel = document.createElement("summary");
   identifierLabel.textContent = "Chain identifiers & observation";
   identifiers.append(identifierLabel);
   for(const [label,value] of [["Agency address",row.agency_address],["Collaborator address",row.collaborator_address],["Invoice output",row.invoice_output],["Payment hash",row.payment_hash],["Latest observation",row.observation],["Confirmations",row.confirmations],["Last checked",row.checked_at?new Date(row.checked_at).toLocaleString():null]]){
    if(value===null||value===undefined)continue;
    const detail=document.createElement("code");detail.textContent=label+": "+value;identifiers.append(detail);
   }
   if (identifiers.childElementCount > 1) body.append(identifiers);
   if (row.invoice_output && row.payment_hash && row.state === "verified") {
    const link = document.createElement("a");
    link.className = "text-link";
    link.href = "/verify?" + new URLSearchParams({invoiceOutput:row.invoice_output,paymentHash:row.payment_hash});
    link.textContent = "Verify the settlement on Preprod →";
    body.append(link);
   }
   if(row.invoice_output&&row.state==="issued"&&row.observation!=="review_required"&&row.observation!=="not_found"){const link=document.createElement("a");link.className="button button-outline";link.href="/pay?"+new URLSearchParams({invoiceOutput:row.invoice_output});link.textContent="Open payment link →";body.append(link);}
   if(canWrite()&&row.state==="draft"){
    body.append(issueControl(row,run));
    const form=document.createElement("form");form.className="verifier-form";
    const label=document.createElement("label");label.textContent="Observed invoice output";
    const field=document.createElement("input");field.required=true;field.maxLength=70;field.placeholder="transaction hash#index";label.append(field);
    const button=document.createElement("button");button.className="button button-outline";button.textContent="Verify and attach output";
    form.append(label,button);body.append(form);
    form.addEventListener("submit",async event=>{event.preventDefault();button.disabled=true;try{await post("/api/organization/attach",{id:row.id,invoiceOutput:field.value.trim()});await showPayments(run);}catch(error){if(run===generation)orgStatus.textContent=error.message;}finally{button.disabled=false;}});
   }else if(canWrite()&&recheckableStates.includes(row.state)){
    if(row.state==="issuing"&&row.prepared_issuance)body.append(issueControl(row,run));
    const button=actionButton("Reconcile on Preprod",async()=>{button.disabled=true;try{await post("/api/organization/reconcile",{id:row.id});await showPayments(run);}catch(error){if(run===generation)orgStatus.textContent=error.message;}finally{button.disabled=false;}});
    body.append(button);
   }
   expand.append(body,audit);li.append(expand);orgList.append(li);
   if (openTrails.has(row.id)) audit.open=true;
  }
  orgPanel.dataset.snapshot="ready";
  return true;
 }catch(error){
  if(run===generation&&request===paymentRequest){orgPanel.dataset.snapshot="unavailable";orgStatus.textContent=error.message;metrics.replaceChildren();clearControlPlane();exceptionQueue.hidden=true;asOf.textContent="Current ledger snapshot unavailable.";orgList.replaceChildren();previous.disabled=cursors.length===1;}
  return false;
 }finally{
  if(run===generation&&request===paymentRequest){orgList.inert=false;orgList.removeAttribute("aria-busy");}
 }
}
orgForm.addEventListener("submit",async event=>{
 event.preventDefault();if(!canWrite()||orgSubmit.disabled)return;
 const run=generation;orgSubmit.disabled=true;
 draftRequestId??=crypto.randomUUID();
 const payload={...Object.fromEntries(new FormData(orgForm)),id:draftRequestId};
 try{await post("/api/organization/draft",payload);if(run!==generation)return;draftRequestId=null;orgForm.reset();draftDetails.open=false;filter.value="all";exceptionReason=null;resetPage();await showPayments(run);}
 catch(error){if(run===generation)orgStatus.textContent=error.message;}
 finally{if(run===generation)orgSubmit.disabled=!agencySelect.options.length||!canWrite();}
});

const treasury = document.querySelector("#wallet-treasury");
const treasuryWallet = document.querySelector("#treasury-wallet");
const treasuryToolbar = treasury.querySelector(".treasury-toolbar");
const treasuryResult = document.querySelector("#treasury-result");
const treasuryStatus = document.querySelector("#treasury-status");
const treasuryHistory = document.querySelector("#treasury-history");
const treasuryReceipts = document.querySelector("#treasury-receipts");
const treasuryRefresh = document.querySelector("#refresh-treasury");
let treasuryRequest;

function setTreasuryWallets(rows) {
  const selected = treasuryWallet.value;
  treasuryRequest?.abort();
  treasuryResult.hidden = true;
  treasuryHistory.open = false;
  treasuryReceipts.replaceChildren();
  treasuryWallet.replaceChildren();
  for (const wallet of rows) {
    if (wallet.revoked_at || !wallet.address) continue;
    const shortAddress = wallet.address.slice(0, 20) + "…" + wallet.address.slice(-12);
    treasuryWallet.add(new Option(shortAddress, wallet.id));
  }
  if (rows.some(wallet => wallet.id === selected && !wallet.revoked_at && wallet.address)) {
    treasuryWallet.value = selected;
  }
  treasuryToolbar.hidden = !treasuryWallet.value;
  treasuryStatus.textContent = treasuryWallet.value ? "" : "Verify a payment address below to open its treasury.";
  if (treasuryWallet.value) void loadTreasury();
}

async function loadTreasury() {
  treasuryRequest?.abort();
  const request = new AbortController();
  treasuryRequest = request;
  treasuryResult.hidden = true;
  treasuryRefresh.disabled = true;
  treasuryStatus.textContent = "Updating address and ledger figures…";
  try {
    const data = await call("/api/wallets/treasury?" + new URLSearchParams({id: treasuryWallet.value}), {signal: request.signal});
    if (request.signal.aborted) return;
    const {balance} = data;
    document.querySelector("#treasury-balance").textContent = balance.state === "observed" ? formatADA(balance.lovelace) : "—";
    document.querySelector("#treasury-balance-note").textContent = {
      observed: balance.asOf ? "Address only · " + new Date(balance.asOf).toLocaleString() : "",
      unseen: "Address has no record on Preprod.",
      unavailable: "Preprod balance temporarily unavailable.",
    }[balance.state];
    document.querySelector("#treasury-verified").textContent = formatADA(data.verifiedLovelace);
    document.querySelector("#treasury-pending").textContent = formatADA(data.pendingLovelace);
    document.querySelector("#treasury-receipt-count").textContent = data.receipts.length + " shown · " + data.verifiedCount + " total";
    treasuryReceipts.replaceChildren();
    for (const receipt of data.receipts) {
      const item = document.createElement("li");
      const title = document.createElement("div");
      const reference = document.createElement("strong");
      const amount = document.createElement("span");
      title.className = "operation-row-heading";
      reference.textContent = receipt.reference;
      amount.textContent = formatADA(receipt.lovelace);
      title.append(reference, amount);
      const date = document.createElement("time");
      date.dateTime = receipt.verifiedAt;
      date.textContent = "Verified " + new Date(receipt.verifiedAt).toLocaleString();
      item.append(title, date);
      if (receipt.paymentHash) {
        const hash = document.createElement("code");
        hash.textContent = receipt.paymentHash;
        item.append(hash);
      }
      if (receipt.invoiceOutput && receipt.paymentHash) {
        const link = document.createElement("a");
        link.className = "text-link";
        link.href = "/verify?" + new URLSearchParams({invoiceOutput: receipt.invoiceOutput, paymentHash: receipt.paymentHash});
        link.textContent = "Inspect settlement evidence →";
        item.append(link);
      }
      treasuryReceipts.append(item);
    }
    treasuryHistory.hidden = !data.receipts.length;
    treasuryStatus.textContent = "Ledger snapshot · " + new Date(data.ledgerAsOf).toLocaleString();
    treasuryResult.hidden = false;
  } catch (error) {
    if (!request.signal.aborted) treasuryStatus.textContent = error.message || "Could not load address treasury.";
  } finally {
    if (!request.signal.aborted) treasuryRefresh.disabled = false;
  }
}

treasuryWallet.addEventListener("change", () => {
  treasuryHistory.open = false;
  void loadTreasury();
});
treasuryRefresh.addEventListener("click", loadTreasury);

const bindings=document.querySelector("#wallet-bindings"),bindingForm=document.querySelector("#bind-wallet"),providers=document.querySelector("#binding-provider"),bindingStatus=document.querySelector("#binding-status"),walletList=document.querySelector("#bound-wallets");
const bindButton=bindingForm.querySelector('button[type="submit"]');
const detectionStatus=document.querySelector("#binding-detection");
const refreshProviders=document.querySelector("#refresh-binding-providers");
let identityState=null, generation=0;
const wallets=new Map();
function detectProviders(){
 for(const [key,provider] of Object.entries(window.cardano??{})){
  if(!wallets.has(key)&&typeof provider?.enable==="function"){wallets.set(key,provider);providers.add(new Option(provider.name||key,key));}
 }
 providers.disabled=!wallets.size;
 bindButton.disabled=!wallets.size||identityState?.role!=="owner";
 detectionStatus.textContent=wallets.size?"Select a wallet to prove ownership.":"No Cardano wallet detected. Open this page in the browser profile with your wallet extension enabled, then select Detect wallets.";
 refreshProviders.hidden=wallets.size>0;
}
refreshProviders.addEventListener("click",detectProviders);
const post=(path,body)=>call(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
async function showWallets(run=generation){
 try{
  const rows=await call("/api/wallets");
  if(run!==generation)return;
  walletList.replaceChildren();updateAgencyOptions(rows);setTreasuryWallets(rows);
  if(!rows.length){bindingStatus.textContent="No verified payment wallets.";return;}
  bindingStatus.textContent="";
  for(const wallet of rows){
   const li=document.createElement("li"),label=document.createElement("strong"),address=document.createElement("code"),detail=document.createElement("p");
   label.textContent=wallet.revoked_at?"Revoked":"Verified address";address.textContent=wallet.address_hex;
   detail.textContent="Payment key: "+wallet.payment_key_hash+" · "+new Date(wallet.verified_at).toLocaleString();
   li.append(label,address,detail);
   if(!wallet.revoked_at&&identityState?.role==="owner"){
    const button=document.createElement("button");button.type="button";button.className="button button-outline";button.textContent="Revoke binding";
    button.addEventListener("click",async()=>{button.disabled=true;try{await post("/api/wallets/revoke",{id:wallet.id});await showWallets(run);}catch(error){if(run===generation)bindingStatus.textContent=error.message;}finally{button.disabled=false;}});
    li.append(button);
   }
   walletList.append(li);
  }
 }catch(error){if(run===generation){bindingStatus.textContent=error.message;treasuryStatus.textContent="Could not load verified addresses.";}}
}
bindingForm.addEventListener("submit",async event=>{
 event.preventDefault();if(bindButton.disabled||identityState?.role!=="owner")return;
 const run=generation;bindButton.disabled=true;providers.disabled=true;
 try{
  const wallet=await wallets.get(providers.value).enable();
  if(run!==generation)return;
  if(await wallet.getNetworkId()!==0)throw Error("Switch the wallet to testnet.");
  const addressHex=(await wallet.getChangeAddress()).toLowerCase();
  const challenge=await post("/api/wallets/challenge",{addressHex});
  if(run!==generation)return;
  bindingStatus.textContent="Review the ownership message in your wallet.";
  const proof=await wallet.signData(addressHex,challenge.payloadHex);
  if(run!==generation)return;
  await post("/api/wallets/confirm",{challengeId:challenge.challengeId,key:proof.key.toLowerCase(),signature:proof.signature.toLowerCase()});
  await showWallets(run);
 }catch(error){if(run===generation)bindingStatus.textContent=error.message||"Wallet verification failed.";}
 finally{providers.disabled=false;detectProviders();}
});
window.addEventListener("load",detectProviders,{once:true});
async function call(path,options={}){
  const response=await fetch(path,{cache:"no-store",...options});
  const body=await response.json();
  if(!response.ok){const error=new Error(body.error||"Request failed.");error.status=response.status;throw error;}
  return body;
}
function render(identity){
  const run=++generation;identityState=identity;document.querySelector("#account-sections").hidden=!identity;delete orgPanel.dataset.snapshot;orgList.inert=false;orgList.removeAttribute("aria-busy");document.body.classList.toggle("authenticated",Boolean(identity));issueProgress.hidden=true;issueMessage.textContent="";orgPanel.hidden=!identity;orgForm.hidden=!canWrite();draftDetails.hidden=!canWrite();draftDetails.open=false;metrics.replaceChildren();clearControlPlane();asOf.textContent="";filter.value="all";resetPage();orgList.replaceChildren();orgStatus.textContent="";exceptionQueue.hidden=true;exceptionReason=null;draftRequestId=null;updateAgencyOptions([]);if(identity)void showPayments(run);bindings.hidden=!identity;bindingForm.hidden=identity?.role!=="owner";walletList.replaceChildren();bindingStatus.textContent="";detectProviders();if(identity)void showWallets(run);
  treasury.hidden = !identity;
  setTreasuryWallets([]);
  if (identity) treasuryStatus.textContent = "Loading verified payment addresses…";
  // An authenticated deep link may have been hidden when the browser first resolved it.
  if(identity&&["#organization-payments","#wallet-treasury","#wallet-bindings"].includes(location.hash)){
   const target=document.getElementById(location.hash.slice(1));
   requestAnimationFrame(()=>{if(run===generation&&!target.hidden)target.scrollIntoView({block:"start",behavior:"instant"});});
  }
  document.querySelector("#account-intro").textContent=identity?"Monitor the financial ledger for "+identity.organization+".":"Create an organization or sign in to manage invoices, payouts and reconciliation.";fields.hidden=!identity;empty.hidden=Boolean(identity);logout.hidden=!identity;accessPanel.hidden=Boolean(identity);
  fields.replaceChildren();
  if(identity)for(const [name,value] of [["Organization",identity.organization],["Tenant ID",identity.tenantId],["Member",identity.subject],["Role",identity.role]]){
    const div=document.createElement("div"),dt=document.createElement("dt"),dd=document.createElement("dd");
    dt.textContent=name;dd.textContent=value;div.append(dt,dd);fields.append(div);
  }
}
async function refresh(){
  try{
    const data=await call("/api/session");
    available=true;render(data);
  }catch(error){
    render(null);available=error.status===401;
    status.textContent=available?(accessMode==="register"?"Use at least 12 characters for your password.":""):error.message;
  }finally{submit.disabled=!available;}
}
form.addEventListener("submit",async event=>{
  event.preventDefault();
  if(!available||submitting)return;
  const mode=accessMode;
  const payload=Object.fromEntries(new FormData(form));
  submitting=true;
  submit.disabled=true;
  for(const button of accessButtons)button.disabled=true;
  form.elements.password.value="";
  form.elements.accessKey.value="";
  status.textContent=mode==="register"?"Creating your organization…":"Signing in…";
  try{
    await call(mode==="register"?"/api/session/register":"/api/session/login",{
      method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)
    });
    form.reset();
    await refresh();
  }catch(error){status.textContent=error.message;}
  finally{
    submitting=false;
    submit.disabled=!available;
    for(const button of accessButtons)button.disabled=false;
  }
});
logout.addEventListener("click",async()=>{
  logout.disabled=true;
  try{await call("/api/session/logout",{method:"POST"});await refresh();}
  catch(error){empty.hidden=false;empty.textContent=error.message;}
  finally{logout.disabled=false;}
});
refresh();
