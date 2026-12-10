const form=document.querySelector("#account-form");
const submit=form.querySelector("button");
const status=document.querySelector("#account-status");
const fields=document.querySelector("#identity-fields");
const empty=document.querySelector("#identity-empty");
const logout=document.querySelector("#sign-out");
let available=false;
const orgPanel=document.querySelector("#organization-payments"),orgForm=document.querySelector("#org-draft"),orgStatus=document.querySelector("#org-payment-status"),orgList=document.querySelector("#org-payment-list");
const agencySelect=orgForm.elements.agencyAddress,orgSubmit=orgForm.querySelector("button");
let draftRequestId=null;
function canWrite(){return ["owner","operator"].includes(identityState?.role);}
function updateAgencyOptions(rows){
 const previous=agencySelect.value;agencySelect.replaceChildren();
 for(const wallet of rows.filter(w=>!w.revoked_at&&w.address))agencySelect.add(new Option(wallet.address,wallet.address));
 if([...agencySelect.options].some(o=>o.value===previous))agencySelect.value=previous;
 orgSubmit.disabled=!canWrite()||!agencySelect.options.length;
}
document.querySelector("#refresh-payments").addEventListener("click",()=>void showPayments());
async function showPayments(run=generation){
 try{
  const rows=await call("/api/organization/payments");
  if(run!==generation)return;
  orgList.replaceChildren();
  orgStatus.textContent=rows.length?"Latest "+rows.length+" invoices.":"No organization invoices.";
  for(const row of rows){
   const li=document.createElement("li"),title=document.createElement("strong"),details=document.createElement("p");
   title.textContent=row.reference+" · "+row.state;
   details.textContent="Agency "+row.agency_lovelace+" / collaborator "+row.collaborator_lovelace+" lovelace";
   li.append(title,details);
   if(row.state==="verified"&&(row.observation!=="verified"||!row.checked_at||Date.now()-Date.parse(row.checked_at)>300000)){const note=document.createElement("p");note.textContent="Historical verification; current chain visibility is stale or uncertain.";li.append(note);}
   for(const [label,value] of [["Agency",row.agency_address],["Collaborator",row.collaborator_address],["Output",row.invoice_output],["Payment",row.payment_hash],["Latest observation",row.observation],["Confirmations",row.confirmations],["Last checked",row.checked_at?new Date(row.checked_at).toLocaleString():null]]){
    if(value===null||value===undefined)continue;
    const detail=document.createElement("code");detail.textContent=label+": "+value;li.append(detail);
   }
   if(canWrite()&&row.state==="draft"){
    const form=document.createElement("form");form.className="verifier-form";
    const label=document.createElement("label");label.textContent="Observed invoice output";
    const field=document.createElement("input");field.required=true;field.maxLength=70;field.placeholder="transaction hash#index";label.append(field);
    const button=document.createElement("button");button.className="button button-outline";button.textContent="Verify and attach output";
    form.append(label,button);li.append(form);
    form.addEventListener("submit",async event=>{event.preventDefault();button.disabled=true;try{await post("/api/organization/attach",{id:row.id,invoiceOutput:field.value.trim()});await showPayments(run);}catch(error){if(run===generation)orgStatus.textContent=error.message;}finally{button.disabled=false;}});
   }else if(canWrite()&&["issuing","issued","confirming","verified","rolled_back"].includes(row.state)){
    const button=document.createElement("button");button.type="button";button.className="button button-outline";button.textContent="Reconcile on Preprod";
    button.addEventListener("click",async()=>{button.disabled=true;try{await post("/api/organization/reconcile",{id:row.id});await showPayments(run);}catch(error){if(run===generation)orgStatus.textContent=error.message;}finally{button.disabled=false;}});
    li.append(button);
   }
   orgList.append(li);
  }
 }catch(error){if(run===generation)orgStatus.textContent=error.message;}
}
orgForm.addEventListener("submit",async event=>{
 event.preventDefault();if(!canWrite()||orgSubmit.disabled)return;
 const run=generation;orgSubmit.disabled=true;
 draftRequestId??=crypto.randomUUID();
 const payload={...Object.fromEntries(new FormData(orgForm)),id:draftRequestId};
 try{await post("/api/organization/draft",payload);if(run!==generation)return;draftRequestId=null;orgForm.reset();await showPayments(run);}
 catch(error){if(run===generation)orgStatus.textContent=error.message;}
 finally{if(run===generation)orgSubmit.disabled=!agencySelect.options.length||!canWrite();}
});

const bindings=document.querySelector("#wallet-bindings"),bindingForm=document.querySelector("#bind-wallet"),providers=document.querySelector("#binding-provider"),bindingStatus=document.querySelector("#binding-status"),walletList=document.querySelector("#bound-wallets");
const bindButton=bindingForm.querySelector("button");
let identityState=null, generation=0;
const wallets=new Map();
function detectProviders(){
 for(const [key,provider] of Object.entries(window.cardano??{})){
  if(!wallets.has(key)&&typeof provider?.enable==="function"){wallets.set(key,provider);providers.add(new Option(provider.name||key,key));}
 }
 bindButton.disabled=!wallets.size||identityState?.role!=="owner";
}
const post=(path,body)=>call(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
async function showWallets(run=generation){
 try{
  const rows=await call("/api/wallets");
  if(run!==generation)return;
  walletList.replaceChildren();updateAgencyOptions(rows);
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
 }catch(error){if(run===generation)bindingStatus.textContent=error.message;}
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
  const run=++generation;identityState=identity;orgPanel.hidden=!identity;orgForm.hidden=!canWrite();orgList.replaceChildren();orgStatus.textContent="";draftRequestId=null;updateAgencyOptions([]);if(identity)void showPayments(run);bindings.hidden=!identity;bindingForm.hidden=identity?.role!=="owner";walletList.replaceChildren();bindingStatus.textContent="";detectProviders();if(identity)void showWallets(run);
  fields.hidden=!identity;empty.hidden=Boolean(identity);logout.hidden=!identity;form.hidden=Boolean(identity);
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
    status.textContent=available?"Enter your organization access key.":error.message;
  }finally{submit.disabled=!available;}
}
form.addEventListener("submit",async event=>{
  event.preventDefault();if(!available||submit.disabled)return;
  submit.disabled=true;const accessKey=form.elements.accessKey.value;form.reset();
  status.textContent="Checking access…";
  try{
    await call("/api/session/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({accessKey})});
    await refresh();
  }catch(error){status.textContent=error.message;}
  finally{submit.disabled=!available;}
});
logout.addEventListener("click",async()=>{
  logout.disabled=true;
  try{await call("/api/session/logout",{method:"POST"});await refresh();}
  catch(error){empty.hidden=false;empty.textContent=error.message;}
  finally{logout.disabled=false;}
});
refresh();
