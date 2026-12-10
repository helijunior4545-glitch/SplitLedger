const form=document.querySelector("#account-form");
const submit=form.querySelector("button");
const status=document.querySelector("#account-status");
const fields=document.querySelector("#identity-fields");
const empty=document.querySelector("#identity-empty");
const logout=document.querySelector("#sign-out");
let available=false;
async function call(path,options={}){
  const response=await fetch(path,{cache:"no-store",...options});
  const body=await response.json();
  if(!response.ok){const error=new Error(body.error||"Request failed.");error.status=response.status;throw error;}
  return body;
}
function render(identity){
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
