import { batchColumns, parseBatchCsv, spreadsheetCsv, validateBatchRows } from "./batch-csv.js";

const byId = id => document.getElementById(id);
const workspace = byId("batch-workspace");
const access = byId("batch-access");
const select = byId("batch-select");
const form = byId("batch-upload");
const sidebarStatus = byId("batch-control-status");
const preview = byId("batch-preview");
const confirm = byId("batch-confirm");
const result = byId("batch-result");
const exportButton = byId("batch-export");
const filter = byId("batch-filter");
const status = byId("batch-status");
const refresh = byId("batch-select-form").querySelector("button");
let snapshot, pending, readRequest, previewRevision=0, registeredBatchId=null;
const ledger=byId("batch-title").closest("section");
const linkedBatch=new URLSearchParams(location.search).get("batch");
const initialBatch=typeof linkedBatch==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(linkedBatch)?linkedBatch.toLowerCase():null;

async function request(path, options) {
  const response = await fetch("/api/organization/batches"+path,{cache:"no-store",...options});
  return readResponse(response);
}

async function readResponse(response) {
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
}

function ada(lovelace) {
  const whole = lovelace / 1000000n;
  const fraction = (lovelace % 1000000n).toString().padStart(6,"0").replace(/0+$/,"");
  return whole.toLocaleString("en-US")+(fraction ? "."+fraction : "")+" ADA";
}
const total = row => BigInt(row.agency_lovelace)+BigInt(row.collaborator_lovelace);
const openStates = ["draft","issuing","issued","confirming"];
function needsAttention(row) {
  return Boolean(row.exception_reason) || ["mismatch","rolled_back"].includes(row.state) || row.accounting_state === "review" ||
    row.webhook_state === "dead" || ["review_required","provider_unavailable","not_found"].includes(row.observation);
}

function renderRows() {
  if (!snapshot) return;
  const list = byId("batch-invoices");
  list.replaceChildren();
  const predicates = {
    all: () => true, attention: needsAttention,
    open: row => openStates.includes(row.state),
    posted: row => row.accounting_state === "posted",
  };
  for (const row of snapshot.rows.filter(predicates[filter.value])) {
    const item = document.createElement("li");
    const heading = document.createElement("div");
    const link = document.createElement("a");
    const context = document.createElement("small");
    const amount = document.createElement("strong");
    const state = document.createElement("span");
    link.className = "text-link";
    link.href = "/account?" + new URLSearchParams({invoice:row.id,batch:snapshot.id}) + "#organization-payments";
    link.textContent = row.order_reference;
    context.textContent = row.reference + (row.customer_reference ? " · "+row.customer_reference : "");
    amount.textContent = ada(total(row));
    state.className = "batch-row-state";
    state.dataset.attention = String(needsAttention(row));
    if(row.exception_reason)state.title=row.exception_reason.replaceAll("_"," ");
    state.textContent = needsAttention(row) ? "Needs attention" : row.accounting_state === "posted" ? "Posted to accounting" : row.state.replaceAll("_"," ");
    heading.append(link,context);
    item.append(heading,amount,state);
    list.append(item);
  }
  if (!list.childElementCount) {
    const empty = document.createElement("li");
    empty.textContent = "No invoices match this view.";
    list.append(empty);
  }
}

function renderSnapshot(data) {
  snapshot = data;
  history.replaceState(null,"","/batches?"+new URLSearchParams({batch:data.id}));
  byId("batch-title").textContent = data.label;
  const totals = byId("batch-totals");
  totals.replaceChildren();
  const sum = rows => ada(rows.reduce((value,row)=>value+total(row),0n));
  for (const [name,value,note] of [
    ["Expected",sum(data.rows),data.rows.length+" invoices in this batch"],
    ["Verified",sum(data.rows.filter(row=>row.state==="verified")),"Current verified invoice state"],
    ["Posted",sum(data.rows.filter(row=>row.accounting_state==="posted")),"Accounting acknowledgement recorded"],
    ["Needs attention",data.rows.filter(needsAttention).length,"Chain, delivery or accounting exceptions"],
  ]) {
    const card=document.createElement("div"), label=document.createElement("dt"),
      figure=document.createElement("dd"), detail=document.createElement("small");
    label.textContent=name;
    figure.textContent=value;
    detail.textContent=note;
    card.append(label,figure,detail);
    totals.append(card);
  }
  renderRows();
  result.hidden = false;
  exportButton.disabled = false;
  status.textContent = "Snapshot · "+new Date(data.asOf).toLocaleString();
}

async function loadBatch() {
  readRequest?.abort();
  result.hidden = true;
  exportButton.disabled = true;
  snapshot = undefined;
  byId("batch-title").textContent = "Batch overview";
  if (!select.value) {
    ledger.dataset.snapshot="empty";result.removeAttribute("aria-busy");refresh.disabled=false;
    status.textContent = "No saved batches yet.";
    return false;
  }
  const controller = new AbortController();
  readRequest = controller;
  ledger.dataset.snapshot="loading";result.setAttribute("aria-busy","true");
  status.textContent = "Loading reconciliation snapshot…";
  refresh.disabled = true;
  try {
    const data = await request("?"+new URLSearchParams({id:select.value}),{signal:controller.signal});
    if (controller.signal.aborted) return false;
    renderSnapshot(data);ledger.dataset.snapshot="ready";return true;
  } catch (error) {
    if (!controller.signal.aborted) {ledger.dataset.snapshot="unavailable";status.textContent = error.message;}
    return false;
  } finally {
    if (!controller.signal.aborted) {refresh.disabled = false;result.removeAttribute("aria-busy");}
  }
}

async function loadBatches(selected) {
  readRequest?.abort();
  snapshot=undefined;result.hidden=true;exportButton.disabled=true;
  select.disabled=true;refresh.disabled=true;
  ledger.dataset.snapshot="loading";status.textContent="Loading saved batches…";
  try{
    const batches = await request("");
    select.replaceChildren(...batches.map(batch=>new Option(batch.label+" · "+batch.invoice_count+" invoices",batch.id)));
    if(selected&&!batches.some(batch=>batch.id===selected)){
      // An idempotent retry may return an older batch outside the latest 50.
      const data=await request("?"+new URLSearchParams({id:selected}));
      select.add(new Option(data.label+" · "+data.rows.length+" invoices",selected));
    }
    if(selected)select.value=selected;
    return await loadBatch();
  }catch(error){
    ledger.dataset.snapshot="unavailable";status.textContent=error.message;throw error;
  }finally{
    select.disabled=!select.options.length;refresh.disabled=false;
  }
}

function clearPreview() {
  previewRevision++;
  pending = undefined;
  preview.hidden = true;
}
form.addEventListener("input",clearPreview);
form.addEventListener("submit",async event=>{
  event.preventDefault();
  clearPreview();
  const revision=previewRevision;
  const {file,agencyAddress,label} = Object.fromEntries(new FormData(form));
  try {
    if (file.size > 128*1024) throw new Error("Choose a CSV file below 128 KB.");
    const rows = parseBatchCsv(await file.text());
    const amount=validateBatchRows(rows);
    if (revision!==previewRevision) return;
    pending = {label,agencyAddress,rows};
    sidebarStatus.textContent = "";
    byId("batch-preview-count").textContent = rows.length+(rows.length===1?" draft":" drafts")+" ready to register · "+ada(amount)+" total";
    preview.hidden = false;
  } catch (error) {
    if (revision!==previewRevision) return;
    clearPreview();
    sidebarStatus.textContent = error.message;
  }
});
confirm.addEventListener("click",async()=>{
  if (!pending || confirm.disabled) return;
  confirm.disabled = true;
  for (const field of form.elements) field.disabled = true;
  sidebarStatus.textContent = "Registering drafts…";
  try {
    const data = await request("/import",{
      method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(pending),
    });
    registeredBatchId=data.id;filter.value="all";
    clearPreview();
    form.reset();
    const registered=data.count+(data.count===1?" registered draft.":" registered drafts.");
    let loaded=false;
    try{loaded=await loadBatches(data.id);}catch{ledger.dataset.snapshot="unavailable";status.textContent="Batch snapshot unavailable.";}
    if(loaded){registeredBatchId=null;sidebarStatus.textContent="Batch ready · "+registered;}
    else{refresh.disabled=false;sidebarStatus.textContent="Batch registered · "+registered+" Refresh snapshot to view it; do not import again.";}
  } catch (error) {
    sidebarStatus.textContent = error.message+" If registration is uncertain, retry the same unchanged batch; do not create a different import.";
  } finally {
    confirm.disabled = false;
    for (const field of form.elements) field.disabled = false;
  }
});
select.addEventListener("change",()=>{registeredBatchId=null;filter.value="all";void loadBatch();});
filter.addEventListener("change",renderRows);
byId("batch-select-form").addEventListener("submit",async event=>{
 event.preventDefault();
 if(refresh.disabled)return;
 if(!registeredBatchId){
  if(select.value){await loadBatch();return;}
  try{await loadBatches();}catch{status.textContent="Saved batches unavailable. Refresh to retry.";}
  return;
 }
 refresh.disabled=true;
 try{
  if(await loadBatches(registeredBatchId)){registeredBatchId=null;sidebarStatus.textContent="Registered batch snapshot recovered.";}
 }catch{ledger.dataset.snapshot="unavailable";status.textContent="Batch snapshot unavailable. Refresh to retry.";}
 finally{refresh.disabled=false;}
});

exportButton.addEventListener("click",()=>{
  if (!snapshot) return;
  const columns = ["id","order_reference","customer_reference","reference","agency_lovelace","collaborator_lovelace",
    "state","accounting_state","accounting_reference","posted_at","webhook_state","observation","checked_at","exception_reason","invoice_output","payment_hash"];
  const csv=spreadsheetCsv([["batch_id","snapshot_at",...columns],
    ...snapshot.rows.map(row=>[snapshot.id,snapshot.asOf,...columns.map(column=>row[column])])]);
  const url=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));
  const link=document.createElement("a");
  link.href=url;
  link.download="splitledger-closing-"+snapshot.id+".csv";
  link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
});

byId("batch-template").href="data:text/csv;charset=utf-8,"+encodeURIComponent(
  spreadsheetCsv([batchColumns,["ORDER-001","CUSTOMER-001","Partner services","",2000000,1000000]]),
);

try {
  const session=await fetch("/api/session",{cache:"no-store"});
  if (session.status === 401) {
    access.textContent = "Sign in from the organization account to view reconciliation batches.";
  } else {
    const member = await readResponse(session);
    access.hidden = true;
    workspace.hidden = false;
    if(initialBatch){
      try{await loadBatches(initialBatch);}
      catch{ledger.dataset.snapshot="unavailable";status.textContent="The requested batch is not available. Select a saved batch to continue.";select.disabled=!select.options.length;refresh.disabled=false;}
    }else await loadBatches();
    if (["owner","operator"].includes(member.role)) {
      byId("batch-import").hidden = false;
      const wallets = await fetch("/api/wallets",{cache:"no-store"}).then(readResponse);
      for (const wallet of wallets.filter(wallet=>!wallet.revoked_at&&wallet.address)) {
        form.elements.agencyAddress.add(new Option(wallet.address,wallet.address));
      }
      form.querySelector("button").disabled = !form.elements.agencyAddress.options.length;
      if (form.querySelector("button").disabled) sidebarStatus.textContent = "Verify an agency address in the organization account before importing.";
    }
  }
} catch (error) {
  (workspace.hidden ? access : status).textContent = error.message;
}
