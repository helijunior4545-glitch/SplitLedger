const form=document.querySelector("#account-form");
const submit=form.querySelector("button");
const status=document.querySelector("#account-status");
const fields=document.querySelector("#identity-fields");
const empty=document.querySelector("#identity-empty");
const logout=document.querySelector("#sign-out");
let available=false;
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
  walletList.replaceChildren();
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
  const run=++generation;identityState=identity;bindings.hidden=!identity;bindingForm.hidden=identity?.role!=="owner";walletList.replaceChildren();bindingStatus.textContent="";detectProviders();if(identity)void showWallets(run);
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
